import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import zlib from "node:zlib";
import {
  isBlockedIp,
  isTestOverrideAllowed,
  vetTargetUrl,
  createSafeFetchSession,
  sanitizeOutboundHeaders,
  setDnsLookupForTests,
  SsrfError,
  type PinnedTransportFn,
} from "../lib/validate-ssrf";
import {
  MemoryCounterBackend,
  ValidateRateLimiter,
  extractClientIp,
  normalizeClientIpKey,
} from "../lib/validate-rate-limit";
import {
  isValidateProbeEnabled,
  parseAndSanitizeJson,
  runProbeValidation,
  runTraceValidation,
  TraceInputError,
} from "../lib/validate-engine";
import { POST as validatePost, GET as validateGet } from "../app/api/validate/route";

const SAMPLE_DISCOVERY = {
  protocol: "x403-HARBINGER/1.0",
  document: "X403-HP-2",
  designation: "x403-HARBINGER",
  network: "eip155:8453",
  asset: "USDC",
  payTo: "0xc22f9CAEBAc37fE72D5142f35f21f6696Ea9Ef69",
  grant: {
    preferred: "hp2.1",
    usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    hp21: { scheme: "hp2.1" },
  },
};

const SAMPLE_CHALLENGE = {
  payTo: "0xc22f9CAEBAc37fE72D5142f35f21f6696Ea9Ef69",
  delivery: ["stream", "webhook"],
  grant: { preferred: "hp2.1", hp21: { scheme: "hp2.1" } },
};

describe("validate SSRF IP & host vetting", () => {
  it("blocks private, loopback, link-local, CGNAT, 0/8, multicast, reserved, metadata, ULA, NAT64, 6to4, Teredo", () => {
    const blocked = [
      "0.0.0.0",
      "0.1.2.3",
      "10.0.0.1",
      "100.64.0.1",
      "100.127.255.254",
      "127.0.0.1",
      "127.255.255.254",
      "169.254.169.254",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "224.0.0.1",
      "240.0.0.1",
      "255.255.255.255",
      // Decimal, octal, hex, shorthand encodings of 127.0.0.1 & 169.254.169.254
      "2130706433",
      "0177.0.0.1",
      "0x7f000001",
      "0x7f.0.0.1",
      "127.1",
      "2852039166", // 169.254.169.254 decimal
      "0xa9fea9fe", // 169.254.169.254 hex
      // IPv6 forms
      "::",
      "::1",
      "fc00::1",
      "fd00:ec2::254",
      "fe80::1",
      "ff02::1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::ffff:169.254.169.254",
      "0:0:0:0:0:ffff:169.254.169.254",
      "64:ff9b::1.1.1.1", // NAT64 blocked outright
      "2002:0101:0101::1", // 6to4 blocked outright
      "2001:0000:4136:e378::1", // Teredo blocked outright
    ];
    for (const ip of blocked) {
      assert.equal(isBlockedIp(ip), true, "expected blocked: " + ip);
    }
  });

  it("allows public IPv4 and Global Unicast IPv6", () => {
    const allowed = ["1.1.1.1", "8.8.8.8", "93.184.216.34", "2606:4700:4700::1111"];
    for (const ip of allowed) {
      assert.equal(isBlockedIp(ip), false, "expected allowed: " + ip);
    }
  });

  it("rejects non-https, non-443, userinfo, control chars, obfuscated IPs, local names, and owned/vercel hosts", async () => {
    const publicDns = async () => [{ address: "93.184.216.34", family: 4 as const }];
    const badUrls = [
      "http://example.com/",
      "ftp://example.com/",
      "file:///etc/passwd",
      "https://example.com:8443/",
      "https://example.com:80/",
      "https://user:pass@example.com/",
      "https://example.com/%0d%0aX-Injected:1",
      "https://2130706433/",
      "https://0x7f000001/",
      "https://0177.0.0.1/",
      "https://[::1]/",
      "https://[::ffff:169.254.169.254]/",
      "https://[fd00:ec2::254]/",
      "https://localhost/",
      "https://metadata.google.internal/",
      "https://x403-harbinger.com/",
      "https://www.x403-harbinger.com/",
      "https://my-preview.vercel.app/",
      "https://grokzilla.shop/",
      "https://x402-micro-pay.com/",
    ];
    for (const u of badUrls) {
      await assert.rejects(() => vetTargetUrl(u, { resolver: publicDns }), SsrfError, "should reject: " + u);
    }
    // https on explicit :443 with public DNS succeeds
    const ok = await vetTargetUrl("https://example.com:443/", { resolver: publicDns });
    assert.equal(ok.hostname, "example.com");
    assert.equal(ok.ip, "93.184.216.34");
  });

  it("rejects DNS names resolving to 127.0.0.1, 169.254.169.254, or mixed public+private records", async () => {
    await assert.rejects(
      () => vetTargetUrl("https://rebind.example/", { resolver: async () => [{ address: "127.0.0.1", family: 4 }] }),
      (e: unknown) => e instanceof SsrfError && e.code === "blocked_ip",
    );
    await assert.rejects(
      () => vetTargetUrl("https://meta.example/", { resolver: async () => [{ address: "169.254.169.254", family: 4 }] }),
      (e: unknown) => e instanceof SsrfError && e.code === "blocked_ip",
    );
    await assert.rejects(
      () =>
        vetTargetUrl("https://mixed.example/", {
          resolver: async () => [
            { address: "93.184.216.34", family: 4 },
            { address: "127.0.0.1", family: 4 },
          ],
        }),
      (e: unknown) => e instanceof SsrfError && e.code === "blocked_ip",
    );
    await assert.rejects(
      () =>
        vetTargetUrl("https://mixed-v6.example/", {
          resolver: async () => [
            { address: "93.184.216.34", family: 4 },
            { address: "::1", family: 6 },
          ],
        }),
      (e: unknown) => e instanceof SsrfError && e.code === "blocked_ip",
    );
  });

  it("ignores test overrides in production and on Vercel (prod or preview)", async () => {
    assert.equal(isTestOverrideAllowed({ NODE_ENV: "production" }), false);
    assert.equal(isTestOverrideAllowed({ NODE_ENV: "development", VERCEL: "1" }), false);
    assert.equal(isTestOverrideAllowed({ NODE_ENV: "development", VERCEL_ENV: "production" }), false);
    assert.equal(isTestOverrideAllowed({ NODE_ENV: "development", VERCEL_ENV: "preview" }), false);
    assert.equal(isTestOverrideAllowed({ NODE_ENV: "test" }), true);

    // Prove VALIDATE_TEST_ALLOW_HOSTS is ignored when NODE_ENV=production or VERCEL_ENV=preview
    const prodEnv = { NODE_ENV: "production", VALIDATE_TEST_ALLOW_HOSTS: "mock.t.local,x403-harbinger.com" };
    await assert.rejects(
      () => vetTargetUrl("https://mock.t.local/", { env: prodEnv, resolver: async () => [{ address: "127.0.0.1", family: 4 }] }),
      SsrfError,
    );
    const previewEnv = { NODE_ENV: "development", VERCEL_ENV: "preview", VALIDATE_TEST_ALLOW_HOSTS: "x403-harbinger.com" };
    await assert.rejects(
      () => vetTargetUrl("https://x403-harbinger.com/", { env: previewEnv, resolver: async () => [{ address: "93.184.216.34", family: 4 }] }),
      (e: unknown) => e instanceof SsrfError && e.code === "self_host_blocked",
    );
    setDnsLookupForTests(null);
  });
});

describe("validate SSRF redirects, caps, timeouts, and header allowlist", () => {
  const publicDns = async () => [{ address: "93.184.216.34", family: 4 as const }];

  it("re-vets every redirect hop and enforces max 2 redirects", async () => {
    // Redirect to private IP rejected
    const redirPriv: PinnedTransportFn = async () => ({
      status: 302,
      headers: { location: "https://169.254.169.254/latest/meta-data/" },
      body: Buffer.alloc(0),
    });
    const s1 = createSafeFetchSession({ resolver: publicDns, transport: redirPriv });
    await assert.rejects(() => s1.safeFetch("https://example.com/start"), (e: unknown) => e instanceof SsrfError && e.code === "blocked_ip");

    // Redirect to *.vercel.app rejected
    const redirVercel: PinnedTransportFn = async () => ({
      status: 302,
      headers: { location: "https://evil-preview.vercel.app/secret" },
      body: Buffer.alloc(0),
    });
    const s2 = createSafeFetchSession({ resolver: publicDns, transport: redirVercel });
    await assert.rejects(() => s2.safeFetch("https://example.com/start"), (e: unknown) => e instanceof SsrfError && e.code === "self_host_blocked");

    // 3rd redirect rejected
    let hop = 0;
    const redirChain: PinnedTransportFn = async () => {
      hop++;
      return { status: 302, headers: { location: "https://example.com/hop-" + hop }, body: Buffer.alloc(0) };
    };
    const s3 = createSafeFetchSession({ resolver: publicDns, transport: redirChain, maxRedirects: 2 });
    await assert.rejects(() => s3.safeFetch("https://example.com/hop-0"), (e: unknown) => e instanceof SsrfError && e.code === "too_many_redirects");
    assert.equal(s3.getRequestCount(), 3);
  });

  it("enforces outbound request cap, DNS timeout, and header allowlist", async () => {
    const okTransport: PinnedTransportFn = async () => ({ status: 200, headers: {}, body: Buffer.from("{}") });
    const s = createSafeFetchSession({ resolver: publicDns, transport: okTransport, maxRequests: 2 });
    await s.safeFetch("https://example.com/a");
    await s.safeFetch("https://example.com/b");
    await assert.rejects(() => s.safeFetch("https://example.com/c"), (e: unknown) => e instanceof SsrfError && e.code === "request_cap_exceeded");

    // DNS timeout
    const slowDns = () => new Promise<Array<{ address: string; family: 4 | 6 }>>((r) => setTimeout(() => r([{ address: "93.184.216.34", family: 4 }]), 200));
    await assert.rejects(() => vetTargetUrl("https://slow.example/", { resolver: slowDns, dnsTimeoutMs: 20 }), (e: unknown) => e instanceof SsrfError && e.code === "dns_timeout");

    // Header allowlist strips cookies, auth, grants, and caller headers
    const clean = sanitizeOutboundHeaders({
      accept: "application/json",
      cookie: "session=secret",
      authorization: "Bearer topsecret",
      "x-harbinger-grant": "hp2.1.0xdeadbeef",
      "x-harbinger-watch": "w_btc_10_1h",
      "x-forwarded-for": "1.2.3.4",
    });
    assert.equal(clean["accept"], "application/json");
    assert.equal(clean["x-harbinger-watch"], "w_btc_10_1h");
    assert.equal(clean["cookie"], undefined);
    assert.equal(clean["authorization"], undefined);
    assert.equal(clean["x-harbinger-grant"], undefined);
    assert.equal(clean["x-forwarded-for"], undefined);
  });
});

describe("validate rate limiter", () => {
  it("enforces 5/min, 50/day, per-host cap, IPv6 /64 bucketing, and trusts only x-vercel-forwarded-for", async () => {
    const mem = new MemoryCounterBackend();
    const rl = new ValidateRateLimiter(mem, { ipPerMinute: 5, ipPerDay: 50, hostPerMinute: 3, hostPerDay: 100 });
    const t0 = 1_700_000_000_000;

    // 5/min per IP (rotating IPv6 within same /64 shares bucket)
    for (let i = 1; i <= 5; i++) {
      const r = await rl.check({ clientIp: "2001:4860:4860:1::" + i.toString(16), nowMs: t0 });
      assert.equal(r.allowed, true);
    }
    const r6 = await rl.check({ clientIp: "2001:4860:4860:1::abcd", nowMs: t0 + 1000 });
    assert.equal(r6.allowed, false);
    if (!r6.allowed) {
      assert.equal(r6.scope, "ip_minute");
      assert.ok(r6.retryAfterSeconds > 0);
    }

    // 50/day per IP across 10 minutes
    mem.clear();
    for (let i = 0; i < 50; i++) {
      const minuteOffset = Math.floor(i / 5) * 65_000;
      const r = await rl.check({ clientIp: "198.51.100.7", nowMs: t0 + minuteOffset });
      assert.equal(r.allowed, true);
    }
    const r51 = await rl.check({ clientIp: "198.51.100.7", nowMs: t0 + 11 * 65_000 });
    assert.equal(r51.allowed, false);
    if (!r51.allowed) assert.equal(r51.scope, "ip_day");

    // Per-target-host cap across different IPs
    mem.clear();
    for (let i = 1; i <= 3; i++) {
      const r = await rl.check({ clientIp: "1.1.1." + i, targetHost: "Example.COM.", nowMs: t0 });
      assert.equal(r.allowed, true);
    }
    const hostBlocked = await rl.check({ clientIp: "1.1.1.99", targetHost: "example.com", nowMs: t0 });
    assert.equal(hostBlocked.allowed, false);
    if (!hostBlocked.allowed) assert.equal(hostBlocked.scope, "target_host_minute");

    // extractClientIp ignores spoofed X-Forwarded-For and X-Real-IP, trusts only x-vercel-forwarded-for
    const spoofed = new Headers({ "x-forwarded-for": "9.9.9.9", "x-real-ip": "8.8.8.8" });
    assert.equal(extractClientIp(spoofed), "local");
    const vercel = new Headers({ "x-forwarded-for": "9.9.9.9", "x-vercel-forwarded-for": "2606:4700:4700:42::99" });
    assert.equal(extractClientIp(vercel), "2606:4700:4700:42::/64");
    assert.equal(normalizeClientIpKey("::ffff:1.2.3.4"), "1.2.3.4");
  });
});

describe("validate engine & API route end-to-end (trace + probe + flag)", () => {
  it("sanitizes trace JSON (prototype pollution, depth cap, size cap)", () => {
    const polluted = parseAndSanitizeJson('{"__proto__":{"polluted":true},"ok":1}') as Record<string, unknown>;
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    assert.equal(polluted.ok, 1);

    // Depth > 20 rejected
    const deep = "[".repeat(25) + "1" + "]".repeat(25);
    assert.throws(() => parseAndSanitizeJson(deep), (e: unknown) => e instanceof TraceInputError && e.code === "trace_too_deep");

    // > 512 KB rejected
    const huge = JSON.stringify({ data: "a".repeat(600_000) });
    assert.throws(() => parseAndSanitizeJson(huge), (e: unknown) => e instanceof TraceInputError && e.code === "payload_too_large");
  });

  it("grades HAR/trace offline with 0 outbound calls and refuses probe when flag is OFF", async () => {
    assert.equal(isValidateProbeEnabled({}), false);
    assert.equal(isValidateProbeEnabled({ VALIDATE_PROBE_ENABLED: "false" }), false);
    assert.equal(isValidateProbeEnabled({ VALIDATE_PROBE_ENABLED: "1" }), true);

    // GET metadata
    const metaRes = await validateGet();
    assert.equal(metaRes.status, 200);
    assert.equal(metaRes.headers.get("x-content-type-options"), "nosniff");
    assert.equal(metaRes.headers.get("cache-control"), "no-store");

    // POST probe refused when flag is OFF (various spellings + duplicate params)
    for (const badBody of [
      { mode: "probe", url: "https://example.com" },
      { mode: "PROBE", url: "https://example.com" },
      { mode: "trace", url: "https://example.com" },
    ]) {
      const req = new NextRequest("http://localhost:3000/api/validate", {
        method: "POST",
        headers: { "content-type": "application/json", "x-vercel-forwarded-for": "198.51.100.10" },
        body: JSON.stringify(badBody),
      });
      const res = await validatePost(req);
      assert.equal(res.status, 503);
      const j = (await res.json()) as { error: string };
      assert.equal(j.error, "probe_disabled");
    }

    // Duplicate query param ?mode=trace&mode=probe refused
    const dupReq = new NextRequest("http://localhost:3000/api/validate?mode=trace&mode=probe", {
      method: "POST",
      headers: { "content-type": "application/json", "x-vercel-forwarded-for": "198.51.100.11" },
      body: JSON.stringify({ mode: "trace", trace: {} }),
    });
    const dupRes = await validatePost(dupReq);
    assert.equal(dupRes.status, 503);

    // Non-JSON content-type rejected with 415
    const textReq = new NextRequest("http://localhost:3000/api/validate", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "hello",
    });
    assert.equal((await validatePost(textReq)).status, 415);

    // Gzip bomb POST body rejected with 413
    const bombBuf = zlib.gzipSync(Buffer.alloc(700 * 1024, 0x41));
    const bombReq = new NextRequest("http://localhost:3000/api/validate", {
      method: "POST",
      headers: { "content-type": "application/json", "content-encoding": "gzip" },
      body: bombBuf,
    });
    assert.equal((await validatePost(bombReq)).status, 413);

    // Valid HAR 1.2 trace passes MUST checks with 0 outbound requests
    const har = {
      log: {
        version: "1.2",
        entries: [
          {
            request: { method: "GET", url: "https://mock.example/.well-known/harbinger", headers: [] },
            response: {
              status: 200,
              headers: [{ name: "content-type", value: "application/vnd.x403.harbinger+json" }],
              content: { text: JSON.stringify(SAMPLE_DISCOVERY) },
            },
          },
          {
            request: { method: "GET", url: "https://mock.example/.well-known/x403.json", headers: [] },
            response: {
              status: 200,
              headers: [{ name: "link", value: "<https://mock.example/.well-known/harbinger>; rel=\"canonical\"" }],
              content: { text: "{}" },
            },
          },
          {
            request: { method: "GET", url: "https://mock.example/v1/stream", headers: [{ name: "x-harbinger-watch", value: "w_btc_10_1h" }] },
            response: {
              status: 403,
              headers: [
                { name: "content-type", value: "application/vnd.x403.harbinger+json" },
                { name: "cache-control", value: "no-store" },
                { name: "x-harbinger-version", value: "x403-HARBINGER/1.0" },
                { name: "x-harbinger-forbidden", value: "grant-required" },
                { name: "x-harbinger-price", value: "0.02" },
                { name: "x-harbinger-delivery", value: "stream,webhook" },
              ],
              content: { text: JSON.stringify(SAMPLE_CHALLENGE) },
            },
          },
        ],
      },
    };
    const traceReq = new NextRequest("http://localhost:3000/api/validate", {
      method: "POST",
      headers: { "content-type": "application/json", "x-vercel-forwarded-for": "198.51.100.12" },
      body: JSON.stringify({ mode: "trace", trace: har }),
    });
    const traceRes = await validatePost(traceReq);
    assert.equal(traceRes.status, 200);
    const traceJson = (await traceRes.json()) as { ok: boolean; meta: { outboundRequests: number }; report: { counts: { MUST: { pass: number; fail: number } } } };
    assert.equal(traceJson.ok, true);
    assert.equal(traceJson.meta.outboundRequests, 0);
    assert.equal(traceJson.report.counts.MUST.fail, 0);
    assert.ok(traceJson.report.counts.MUST.pass >= 10);
  });

  it("runs probe mode end-to-end against a mock x403 server without signing or sending grants", async () => {
    const seenHeaders: Array<Record<string, string>> = [];
    const mockTransport: PinnedTransportFn = async ({ target, headers }) => {
      seenHeaders.push(headers);
      const p = target.url.pathname;
      if (p === "/.well-known/harbinger") {
        return {
          status: 200,
          headers: { "content-type": "application/vnd.x403.harbinger+json" },
          body: Buffer.from(JSON.stringify(SAMPLE_DISCOVERY)),
        };
      }
      if (p === "/.well-known/x403.json") {
        return {
          status: 200,
          headers: { "content-type": "application/json", link: "<https://mock-x403.example/.well-known/harbinger>; rel=\"canonical\"" },
          body: Buffer.from("{}"),
        };
      }
      if (p === "/v1/stream") {
        return {
          status: 403,
          headers: {
            "content-type": "application/vnd.x403.harbinger+json",
            "cache-control": "no-store",
            "x-harbinger-version": "x403-HARBINGER/1.0",
            "x-harbinger-forbidden": "grant-required",
            "x-harbinger-price": "0.02",
            "x-harbinger-delivery": "stream,webhook",
          },
          body: Buffer.from(JSON.stringify(SAMPLE_CHALLENGE)),
        };
      }
      return { status: 404, headers: {}, body: Buffer.from("not found") };
    };

    const { report, outboundRequests } = await runProbeValidation("https://mock-x403.example", {
      resolver: async () => [{ address: "93.184.216.34", family: 4 }],
      transport: mockTransport,
    });

    assert.equal(report.counts.MUST.fail, 0);
    assert.ok(report.counts.MUST.pass >= 10);
    assert.ok(outboundRequests <= 8, "outbound requests should be <= 8, got " + outboundRequests);
    assert.equal(outboundRequests, 3, "cached GETs should issue exactly 3 unique outbound requests");
    // Verify NO grant, cookie, or auth header was ever sent
    for (const h of seenHeaders) {
      assert.equal(h["x-harbinger-grant"], undefined);
      assert.equal(h["cookie"], undefined);
      assert.equal(h["authorization"], undefined);
    }
  });
});
