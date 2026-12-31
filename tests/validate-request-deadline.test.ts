import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import https from "node:https";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { NextRequest } from "next/server";
import { setDnsLookupForTests, REQUEST_DEADLINE_MS, RUN_DEADLINE_MS } from "../lib/validate-ssrf";
import { UpstashCounterBackend } from "../lib/validate-rate-limit";
import { POST } from "../app/api/validate/route";

const ENV_KEYS = [
  "NODE_ENV", "VERCEL", "VERCEL_ENV", "VALIDATE_PROBE_ENABLED", "VALIDATE_TEST_ALLOW_HOSTS",
  "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "KV_REST_API_URL", "KV_REST_API_TOKEN",
];

async function withEnv(fn: () => Promise<void>) {
  const env = process.env as Record<string, string | undefined>;
  const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, env[k]]));
  try {
    env.NODE_ENV = "development";
    delete env.VERCEL;
    delete env.VERCEL_ENV;
    env.VALIDATE_PROBE_ENABLED = "1";
    env.VALIDATE_TEST_ALLOW_HOSTS = "*.t.local";
    delete env.KV_REST_API_URL;
    delete env.KV_REST_API_TOKEN;
    env.UPSTASH_REDIS_REST_URL = "http://upstash.invalid";
    env.UPSTASH_REDIS_REST_TOKEN = "dummy";
    await fn();
  } finally {
    setDnsLookupForTests(null);
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete env[k];
      else env[k] = saved[k];
    }
  }
}

function probeRequest() {
  return new NextRequest("http://localhost:3000/api/validate", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ mode: "probe", url: "https://h0.t.local/" }),
  });
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const okCounter = () => new Response(JSON.stringify({ result: [1, 60000] }), { status: 200 });

function assertHeaders(res: Response) {
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
}

describe("R2-1 request-wide deadline", () => {
  it("keeps the full route under 22 s with slow Upstash, 2.4 s DNS and a 3-hop chain at 4.5 s per hop", async (t) => {
    await withEnv(async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "validate-deadline-"));
      const keyFile = path.join(dir, "key.pem");
      const certFile = path.join(dir, "cert.pem");
      execFileSync("openssl", [
        "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyFile, "-out", certFile, "-days", "1",
        "-subj", "/CN=h0.t.local", "-addext", "subjectAltName=DNS:*.t.local",
      ], { stdio: "ignore" });
      const cert = fs.readFileSync(certFile);
      const timers = new Set<ReturnType<typeof setTimeout>>();
      const hits: string[] = [];
      const srv = https.createServer({ key: fs.readFileSync(keyFile), cert }, (req, res) => {
        const host = String(req.headers.host).split(":")[0]!;
        hits.push(host);
        const timer = setTimeout(() => {
          timers.delete(timer);
          const next = host === "h0.t.local" ? "h1.t.local" : host === "h1.t.local" ? "h2.t.local" : null;
          if (next) {
            res.writeHead(302, { Location: "https://" + next + req.url });
            res.end();
          } else {
            res.writeHead(200, { "content-type": "application/json" });
            res.end("{}");
          }
        }, 4500);
        timers.add(timer);
      });
      await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
      const port = (srv.address() as net.AddressInfo).port;
      const origRequest = https.request;
      const origFetch = globalThis.fetch;
      let upstashCalls = 0;
      let dnsCalls = 0;
      const httpsPatch = https as unknown as { request: typeof https.request };

      httpsPatch.request = function patched(options: https.RequestOptions, cb?: (res: import("node:http").IncomingMessage) => void) {
        assert.match(String(options.hostname), /^h[012]\.t\.local$/);
        const lookup = (_h: string, o: { all?: boolean }, done: (e: null, a: unknown, f?: number) => void) => {
          if (o && o.all) done(null, [{ address: "127.0.0.1", family: 4 }]);
          else done(null, "127.0.0.1", 4);
        };
        return origRequest.call(https, {
          ...options,
          port,
          ca: cert,
          lookup: lookup as unknown as https.RequestOptions["lookup"],
        } as https.RequestOptions, cb as never);
      } as typeof https.request;

      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        assert.equal(String(input), "http://upstash.invalid");
        upstashCalls++;
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 1800);
          timers.add(timer);
          init?.signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            timers.delete(timer);
            reject(init.signal!.reason);
          }, { once: true });
        });
        return okCounter();
      }) as typeof fetch;
      setDnsLookupForTests(async () => {
        dnsCalls++;
        await sleep(2400);
        return [{ address: "93.184.216.34", family: 4 }];
      });

      try {
        const start = Date.now();
        const res = await POST(probeRequest());
        const j = await res.json();
        const ms = Date.now() - start;
        t.diagnostic("R2-1 worst case: " + JSON.stringify({ ms, status: res.status, upstashCalls, dnsCalls, hits }));
        assert.ok(ms < 22_000, "total response took " + ms + " ms");
        assert.ok(res.status === 200 || res.status === 504, "unexpected status " + res.status + ": " + JSON.stringify(j));
        if (res.status === 504) assert.equal(j.error, "deadline_exceeded");
        else assert.equal(j.ok, true);
        assertHeaders(res);
        assert.ok(upstashCalls >= 4);
        assert.ok(dnsCalls >= 1);
        assert.deepEqual(hits.slice(0, 1), ["h0.t.local"]);
      } finally {
        httpsPatch.request = origRequest;
        globalThis.fetch = origFetch;
        for (const timer of timers) clearTimeout(timer);
        srv.closeAllConnections();
        await new Promise<void>((r) => srv.close(() => r()));
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  it("returns 504 and sends nothing when the body finishes after the request deadline", async () => {
    await withEnv(async () => {
      const origFetch = globalThis.fetch;
      const realNow = Date.now;
      let offset = 0;
      let calls = 0;
      try {
        assert.equal(REQUEST_DEADLINE_MS, 20_000);
        assert.equal(RUN_DEADLINE_MS, 12_000);
        Date.now = () => realNow() + offset;
        globalThis.fetch = (async () => {
          calls++;
          return okCounter();
        }) as typeof fetch;
        setDnsLookupForTests(async () => {
          calls++;
          return [{ address: "93.184.216.34", family: 4 }];
        });
        let controller!: ReadableStreamDefaultController<Uint8Array>;
        const stream = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
        const req = new NextRequest("http://localhost:3000/api/validate", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: stream,
          duplex: "half",
        } as ConstructorParameters<typeof NextRequest>[1]);
        const pending = POST(req);
        await sleep(20);
        offset = 20_000;
        controller.enqueue(new TextEncoder().encode(JSON.stringify({ mode: "probe", url: "https://h0.t.local/" })));
        controller.close();
        const res = await pending;
        assert.equal(res.status, 504);
        assert.equal((await res.json()).error, "deadline_exceeded");
        assertHeaders(res);
        assert.equal(calls, 0);
      } finally {
        Date.now = realNow;
        globalThis.fetch = origFetch;
      }
    });
  });

  it("returns 504 when the request deadline fires during a hanging rate-limit call or body upload", async () => {
    await withEnv(async () => {
      const origFetch = globalThis.fetch;
      const origSetTimeout = globalThis.setTimeout;
      let upstashCalls = 0;
      try {
        globalThis.fetch = (async () => {
          upstashCalls++;
          return new Promise<Response>(() => {});
        }) as typeof fetch;
        // Shorten only the outer request timer; keep all other timers unchanged.
        globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) =>
          origSetTimeout(fn, ms !== undefined && ms >= 19_000 && ms <= REQUEST_DEADLINE_MS ? 100 : ms, ...args)) as unknown as typeof setTimeout;
        const hangingLimit = await POST(probeRequest());
        const hangingBody = await POST(new NextRequest("http://localhost:3000/api/validate", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: new ReadableStream<Uint8Array>(),
          duplex: "half",
        } as ConstructorParameters<typeof NextRequest>[1]));
        assert.equal(upstashCalls, 1);
        for (const res of [hangingLimit, hangingBody]) {
          assert.equal(res.status, 504);
          assert.equal((await res.json()).error, "deadline_exceeded");
          assertHeaders(res);
        }
      } finally {
        globalThis.setTimeout = origSetTimeout;
        globalThis.fetch = origFetch;
      }
    });
  });

  it("clamps each Upstash call to the remaining request time", async () => {
    const origFetch = globalThis.fetch;
    const timeouts: number[] = [];
    const origTimeout = AbortSignal.timeout;
    try {
      mock.method(AbortSignal, "timeout", (ms: number) => {
        timeouts.push(ms);
        return origTimeout.call(AbortSignal, ms);
      });
      let calls = 0;
      globalThis.fetch = (async () => {
        calls++;
        return okCounter();
      }) as typeof fetch;
      await new UpstashCounterBackend("http://upstash.invalid", "t", Date.now() + 10_000).increment("k", 1000, Date.now());
      await new UpstashCounterBackend("http://upstash.invalid", "t", Date.now() + 300).increment("k", 1000, Date.now());
      assert.equal(timeouts[0], 2000);
      assert.ok(timeouts[1]! > 0 && timeouts[1]! <= 300, "timeout " + timeouts[1]);
      await assert.rejects(
        new UpstashCounterBackend("http://upstash.invalid", "t", Date.now() - 1).increment("k", 1000, Date.now()),
        (e: unknown) => (e as { code?: string }).code === "deadline_exceeded",
      );
      assert.equal(calls, 2);
    } finally {
      mock.restoreAll();
      globalThis.fetch = origFetch;
    }
  });
});
