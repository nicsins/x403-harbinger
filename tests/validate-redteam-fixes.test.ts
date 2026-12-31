import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import https from "node:https";
import net from "node:net";
import { NextRequest } from "next/server";
import {
  isBlockedIp,
  vetTargetUrl,
  createSafeFetchSession,
  RUN_DEADLINE_MS,
  type PinnedTransportFn,
} from "../lib/validate-ssrf";
import { UpstashCounterBackend } from "../lib/validate-rate-limit";
import { runProbeValidation } from "../lib/validate-engine";
import { POST as validatePost } from "../app/api/validate/route";

const publicDns = async () => [{ address: "93.184.216.34", family: 4 as const }];
const devEnv = { NODE_ENV: "development", VALIDATE_TEST_ALLOW_HOSTS: "mock.t.local" };

// Redirect port 443 to a local stalled TCP listener (accepts, never completes the TLS handshake).
const origRequest = https.request;
let interceptPort: number | null = null;
(https as unknown as { request: typeof https.request }).request = function patched(
  options: https.RequestOptions,
  cb?: (res: import("node:http").IncomingMessage) => void,
) {
  if (interceptPort !== null && options && typeof options === "object") {
    return origRequest.call(https, { ...options, port: interceptPort } as https.RequestOptions, cb);
  }
  return origRequest.call(https, options, cb);
} as typeof https.request;

let stalled: net.Server;
let stalledConns = 0;
before(async () => {
  stalled = net.createServer((s) => {
    stalledConns++;
    s.on("error", () => {});
  });
  await new Promise<void>((r) => stalled.listen(0, "127.0.0.1", () => r()));
  interceptPort = (stalled.address() as net.AddressInfo).port;
});
after(async () => {
  interceptPort = null;
  (https as unknown as { request: typeof https.request }).request = origRequest;
  await new Promise<void>((r) => stalled.close(() => r()));
});

describe("red-team fixes F1-F10", () => {
  it("F1: stalled target finishes well under the whole-run deadline with a clean report", async () => {
    stalledConns = 0;
    const t0 = Date.now();
    const { report, outboundRequests } = await runProbeValidation("https://mock.t.local/", {
      env: devEnv,
      resolver: async () => [{ address: "127.0.0.1", family: 4 }],
    });
    const ms = Date.now() - t0;
    console.log("F1 stalled-target probe run: " + ms + " ms, outboundRequests=" + outboundRequests + ", connections=" + stalledConns);
    assert.ok(ms < RUN_DEADLINE_MS + 1500, "run took " + ms + " ms");
    assert.ok(ms < 25_000, "run must finish under maxDuration");
    assert.ok(outboundRequests <= 2, "stalled target should be contacted at most twice, got " + outboundRequests);
    assert.ok(report.checks.length > 0);
    assert.equal(report.counts.MUST.pass, 0);
    assert.ok(report.counts.MUST.fail > 0);
  });

  it("F1: whole-run deadline clamps slow requests and stops further outbound calls", async () => {
    let calls = 0;
    const slow: PinnedTransportFn = ({ timeoutMs, signal }) =>
      new Promise((_, reject) => {
        calls++;
        const t = setTimeout(() => reject(Object.assign(new Error("t"), { code: "timeout" })), timeoutMs);
        signal?.addEventListener("abort", () => {
          clearTimeout(t);
          reject(new Error("aborted"));
        });
      });
    const s = createSafeFetchSession({ resolver: publicDns, transport: slow, deadlineMs: 600, timeoutMs: 5000 });
    const t0 = Date.now();
    await assert.rejects(() => s.safeFetch("https://example.com/a"));
    await assert.rejects(() => s.safeFetch("https://example.com/b"));
    await assert.rejects(() => s.safeFetch("https://example.com/c"));
    const ms = Date.now() - t0;
    s.dispose();
    assert.ok(ms < 1500, "deadline not enforced: " + ms + " ms");
    assert.ok(calls <= 2, "calls " + calls);
  });

  it("F1: failures are cached per request so a failing path is not retried", async () => {
    let calls = 0;
    const failing: PinnedTransportFn = async () => {
      calls++;
      throw new Error("boom");
    };
    const s = createSafeFetchSession({ resolver: publicDns, transport: failing });
    await assert.rejects(() => s.safeFetch("https://example.com/x"));
    await assert.rejects(() => s.safeFetch("https://example.com/x"));
    s.dispose();
    assert.equal(calls, 1);
  });

  it("F1/F10: initial vetted target is reused, one DNS lookup per host", async () => {
    let lookups = 0;
    const resolver = async () => {
      lookups++;
      return [{ address: "93.184.216.34", family: 4 as const }];
    };
    const ok: PinnedTransportFn = async () => ({ status: 200, headers: {}, body: Buffer.from("{}") });
    await runProbeValidation("https://reuse.example/", { resolver, transport: ok });
    assert.equal(lookups, 1, "expected a single DNS lookup, got " + lookups);
  });

  it("F3: redirect hops that change host invoke onRedirectHost", async () => {
    const seen: string[] = [];
    let n = 0;
    const redir: PinnedTransportFn = async () => {
      n++;
      if (n === 1) return { status: 302, headers: { location: "https://other.example/ok" }, body: Buffer.alloc(0) };
      return { status: 200, headers: {}, body: Buffer.from("{}") };
    };
    const s = createSafeFetchSession({
      resolver: publicDns,
      transport: redir,
      onRedirectHost: async (h) => {
        seen.push(h);
      },
    });
    const r = await s.safeFetch("https://example.com/start");
    s.dispose();
    assert.equal(r.status, 200);
    assert.deepEqual(seen, ["other.example"]);
  });

  it("F3: redirect to a rate-limited host surfaces as rate_limited", async () => {
    const redir: PinnedTransportFn = async ({ target }) => {
      if (target.hostname === "example.com") return { status: 302, headers: { location: "https://victim.example/" }, body: Buffer.alloc(0) };
      return { status: 200, headers: {}, body: Buffer.from("{}") };
    };
    await assert.rejects(
      () =>
        runProbeValidation("https://example.com/", {
          resolver: publicDns,
          transport: redir,
          onRedirectHost: async () => {
            const { SsrfError } = await import("../lib/validate-ssrf");
            throw new SsrfError("rate_limited", "Target host rate limit exceeded.");
          },
        }),
      (e: unknown) => (e as { code?: string }).code === "rate_limited",
    );
  });

  it("F2: Upstash errors and timeouts fail closed with a clean 503 JSON", async () => {
    const saved = { u: process.env.UPSTASH_REDIS_REST_URL, t: process.env.UPSTASH_REDIS_REST_TOKEN, k: process.env.KV_REST_API_URL, kt: process.env.KV_REST_API_TOKEN };
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
    process.env.UPSTASH_REDIS_REST_URL = "http://127.0.0.1:1";
    process.env.UPSTASH_REDIS_REST_TOKEN = "dummy";
    try {
      const req = new NextRequest("http://localhost:3000/api/validate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "trace", trace: { discovery: { protocol: "x403-HARBINGER/1.0" } } }),
      });
      const res = await validatePost(req);
      assert.equal(res.status, 503);
      assert.equal(res.headers.get("cache-control"), "no-store");
      assert.equal(res.headers.get("x-content-type-options"), "nosniff");
      const j = (await res.json()) as { error: string };
      assert.equal(j.error, "rate_limit_unavailable");
    } finally {
      if (saved.u === undefined) delete process.env.UPSTASH_REDIS_REST_URL; else process.env.UPSTASH_REDIS_REST_URL = saved.u;
      if (saved.t === undefined) delete process.env.UPSTASH_REDIS_REST_TOKEN; else process.env.UPSTASH_REDIS_REST_TOKEN = saved.t;
      if (saved.k !== undefined) process.env.KV_REST_API_URL = saved.k;
      if (saved.kt !== undefined) process.env.KV_REST_API_TOKEN = saved.kt;
    }
  });

  it("F1/F2: Upstash fetch carries an abort signal and times out", async () => {
    const origFetch = globalThis.fetch;
    let sawSignal = false;
    globalThis.fetch = (async (_u: unknown, init?: RequestInit) => {
      sawSignal = init?.signal instanceof AbortSignal;
      return new Response(JSON.stringify({ result: [1, 60000] }), { status: 200 });
    }) as typeof fetch;
    try {
      const b = new UpstashCounterBackend("http://upstash.invalid", "t");
      await b.increment("k", 1000, Date.now());
    } finally {
      globalThis.fetch = origFetch;
    }
    assert.equal(sawSignal, true);
  });

  it("F4: workers.dev and pages.dev hosts are blocked", async () => {
    for (const u of [
      "https://x402-gov-macro-rates.nicsins.workers.dev/mcp",
      "https://nicsins.workers.dev/",
      "https://anything.pages.dev/",
    ]) {
      await assert.rejects(() => vetTargetUrl(u, { resolver: publicDns, env: { NODE_ENV: "production" } }), (e: unknown) => (e as { code?: string }).code === "self_host_blocked", u);
    }
  });

  it("F5: public IPv6 literal targets produce a valid origin and send probes", async () => {
    let calls = 0;
    const ok: PinnedTransportFn = async () => {
      calls++;
      return { status: 404, headers: {}, body: Buffer.from("{}") };
    };
    const { outboundRequests } = await runProbeValidation("https://[2606:4700:4700::1111]/", { transport: ok, env: { NODE_ENV: "production" } });
    assert.ok(outboundRequests > 0 && calls > 0, "ipv6 literal probe made no requests");
  });

  it("F6: invalid UTF-8 request bodies return 400 invalid_utf8", async () => {
    const prefix = Buffer.from('{"mode":"trace","trace":{"target":"', "utf8");
    const bad = Buffer.from([0xff, 0xfe, 0xc3, 0x28]);
    const suffix = Buffer.from('","discovery":{"protocol":"x403-HARBINGER/1.0"}}}', "utf8");
    const req = new NextRequest("http://localhost:3000/api/validate", {
      method: "POST",
      headers: { "content-type": "application/json", "x-vercel-forwarded-for": "198.51.100.77" },
      body: Buffer.concat([prefix, bad, suffix]),
    });
    const res = await validatePost(req);
    assert.equal(res.status, 400);
    const j = (await res.json()) as { error: string };
    assert.equal(j.error, "invalid_utf8");
  });

  it("F7: trace grading has no politeFetch pacing (well under 1 s)", async () => {
    const t0 = Date.now();
    const req = new NextRequest("http://localhost:3000/api/validate", {
      method: "POST",
      headers: { "content-type": "application/json", "x-vercel-forwarded-for": "198.51.100.78" },
      body: '{"mode":"trace","trace":{"discovery":{"protocol":"x403-HARBINGER/1.0"}}}',
    });
    const res = await validatePost(req);
    const ms = Date.now() - t0;
    assert.equal(res.status, 200);
    assert.ok(ms < 1000, "trace took " + ms + " ms");
  });

  it("F8: IPv4-mapped and IPv4-translated IPv6 are blocked even for public IPv4", async () => {
    for (const ip of ["::ffff:8.8.8.8", "::ffff:808:808", "::ffff:0:8.8.8.8", "::ffff:0:808:808"]) {
      assert.equal(isBlockedIp(ip), true, ip);
    }
    for (const u of ["https://[::ffff:8.8.8.8]/", "https://[::ffff:0:8.8.8.8]/"]) {
      await assert.rejects(() => vetTargetUrl(u, { env: { NODE_ENV: "production" } }), (e: unknown) => (e as { code?: string }).code === "blocked_ip", u);
    }
  });

  it("F9: HAR header names __proto__/constructor/prototype are ignored without pollution", async () => {
    const trace = {
      entries: [
        {
          request: { method: "GET", url: "https://x.example/.well-known/harbinger", headers: [{ name: "__proto__", value: "x" }, { name: "constructor", value: "y" }] },
          response: { status: 200, headers: [{ name: "prototype", value: "z" }, { name: "content-type", value: "application/json" }], body: { protocol: "x403-HARBINGER/1.0" } },
        },
      ],
    };
    const req = new NextRequest("http://localhost:3000/api/validate", {
      method: "POST",
      headers: { "content-type": "application/json", "x-vercel-forwarded-for": "198.51.100.79" },
      body: JSON.stringify({ mode: "trace", trace }),
    });
    const res = await validatePost(req);
    assert.equal(res.status, 200);
    assert.equal(({} as Record<string, unknown>).x, undefined);
    assert.equal(Object.getPrototypeOf({}), Object.prototype);
  });
});
