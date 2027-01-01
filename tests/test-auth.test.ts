import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { GET as streamGET } from "../app/api/v1/stream/route";
import { POST as hooksPOST } from "../app/api/v1/hooks/route";
import { POST as pumpPOST } from "../app/api/cron/notify-pump/route";
import { testAuth, testTokenState, resetTestRateForTests, TEST_RATE_LIMIT_PER_MIN } from "../lib/test-auth";
import { setClockForTests } from "../lib/clock";
import { setInstrumentQuoteFetcherForTests } from "../lib/live-quote";
import { setDnsLookupForTests } from "../lib/hook-delivery";
import { resetSharedMonitorStore } from "../lib/monitor-store";
import { MemoryFiredLogStore, flushFiredLogForTests, resetFiredLogForTests, setFiredLogForTests } from "../lib/fired-log";
import { withEnv, resetSharedStore } from "./helpers";

const BASE = "https://www.x403-harbinger.com";
const TOKEN = "unit-test-only-harbinger-test-token-000001";
const T0 = Date.parse("2026-10-10T15:00:00Z");
let now = T0;
let price = 100;
let asOf = T0 - 30_000;
let restore: () => void;
const saved: Record<string, string | undefined> = {};
const KEYS = ["HARBINGER_TEST_TOKEN", "HARBINGER_TEST_TOKEN_PROD_ENABLED", "HARBINGER_TEST_TOKEN_EXPIRES_AT", "HARBINGER_TEST_TOKEN_REVOKED", "FIRED_LOG_READ_TOKEN", "CRON_SECRET"];
let fired: MemoryFiredLogStore;

beforeEach(() => {
  for (const k of KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  restore = withEnv({ VERCEL_ENV: "preview", GRANT_STORE: "memory", CRON_SECRET: "cron-secret-for-unit-tests" });
  process.env.HARBINGER_TEST_TOKEN = TOKEN;
  now = T0;
  price = 100;
  asOf = T0 - 30_000;
  setClockForTests(() => now);
  setInstrumentQuoteFetcherForTests(async (ids) =>
    ids.map((id) => ({ instrumentId: id, symbol: id, price, asOf, ok: true, stale: false, source: "yahoo-chart" as const, interval: "1m" as const })),
  );
  setDnsLookupForTests(async () => ["93.184.216.34"]);
  resetSharedStore();
  resetSharedMonitorStore();
  resetTestRateForTests();
  resetFiredLogForTests();
  fired = new MemoryFiredLogStore();
  setFiredLogForTests(fired);
});

afterEach(() => {
  restore();
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  setClockForTests(null);
  setInstrumentQuoteFetcherForTests(null);
  setDnsLookupForTests(null);
  resetFiredLogForTests();
});

const stream = (headers: Record<string, string>) =>
  streamGET(new Request(BASE + "/v1/stream", { headers: { accept: "application/json", "x-harbinger-watch": "w_btc_10_1h", ...headers } }));
const bearer = (t = TOKEN) => ({ authorization: "Bearer " + t });

describe("crew test token", () => {
  test("preview token opens a self-test monitor labeled self-test", async () => {
    const r = await stream(bearer());
    assert.equal(r.status, 202);
    const b = (await r.json()) as Record<string, unknown>;
    assert.equal(b.test, true);
    assert.equal(b.settlement, "self-test");
    assert.equal(r.headers.get("x-harbinger-test"), "self-test");
    assert.equal(JSON.stringify(b).includes(TOKEN), false);
  });

  test("without the token configured, the bearer is ignored and the grant gate answers", async () => {
    delete process.env.HARBINGER_TEST_TOKEN;
    const r = await stream(bearer());
    assert.equal(r.status, 403);
  });

  test("production is off unless explicitly enabled with an expiry", async () => {
    assert.deepEqual(testTokenState({ HARBINGER_TEST_TOKEN: TOKEN, VERCEL_ENV: "production" }, T0), { active: false, reason: "prod-off" });
    assert.equal(testTokenState({ HARBINGER_TEST_TOKEN: TOKEN, VERCEL_ENV: "production", HARBINGER_TEST_TOKEN_PROD_ENABLED: "true" }, T0).reason, "prod-expiry-required");
    assert.equal(
      testTokenState({ HARBINGER_TEST_TOKEN: TOKEN, VERCEL_ENV: "production", HARBINGER_TEST_TOKEN_PROD_ENABLED: "true", HARBINGER_TEST_TOKEN_EXPIRES_AT: new Date(T0 + 1000).toISOString() }, T0).active,
      true,
    );
    restore();
    restore = withEnv({ VERCEL_ENV: "production", GRANT_STORE: "memory" });
    process.env.HARBINGER_TEST_TOKEN = TOKEN;
    const r = await stream(bearer());
    assert.equal(r.status, 403);
    assert.equal(((await r.json()) as { forbidden: string }).forbidden, "grant-required");
  });

  test("revoked, expired, short and reused tokens are refused", async () => {
    assert.equal(testTokenState({ HARBINGER_TEST_TOKEN: TOKEN, HARBINGER_TEST_TOKEN_REVOKED: "true" }, T0).reason, "revoked");
    assert.equal(testTokenState({ HARBINGER_TEST_TOKEN: TOKEN, HARBINGER_TEST_TOKEN_EXPIRES_AT: new Date(T0).toISOString() }, T0).reason, "expired");
    assert.equal(testTokenState({ HARBINGER_TEST_TOKEN: "short" }, T0).reason, "too-short");
    assert.equal(testTokenState({ HARBINGER_TEST_TOKEN: TOKEN, FIRED_LOG_READ_TOKEN: TOKEN }, T0).reason, "not-separate");
    assert.equal(testTokenState({ HARBINGER_TEST_TOKEN: TOKEN, CRON_SECRET: TOKEN }, T0).reason, "not-separate");
    process.env.HARBINGER_TEST_TOKEN_REVOKED = "true";
    const r = await stream(bearer());
    assert.equal(r.status, 403);
  });

  test("a wrong bearer does not become a grant", async () => {
    const r = await stream(bearer("not-the-token-not-the-token-not-the-token"));
    assert.equal(r.status, 403);
    const a = await testAuth(new Request(BASE, { headers: bearer("x") }));
    assert.equal(a.kind, "none");
  });

  test("mock users are isolated and cannot read each other's monitors", async () => {
    const a = await stream({ ...bearer(), "x-harbinger-test-user": "alice" });
    const b = await stream({ ...bearer(), "x-harbinger-test-user": "bob" });
    const ma = ((await a.json()) as { monitorId: string }).monitorId;
    const mb = ((await b.json()) as { monitorId: string }).monitorId;
    assert.notEqual(ma, mb);
    const cross = await stream({ ...bearer(), "x-harbinger-test-user": "bob", "x-harbinger-monitor": ma });
    assert.equal(cross.status, 404);
  });

  test("rate limit returns 429 after the per-minute cap", async () => {
    let limited = 0;
    for (let i = 0; i < TEST_RATE_LIMIT_PER_MIN + 3; i++) {
      const r = await stream(bearer());
      if (r.status === 429) limited++;
    }
    assert.equal(limited, 3);
  });

  test("self-test fire is logged and consumes no grant", async () => {
    const opened = (await (await stream(bearer())).json()) as { monitorId: string };
    now = T0 + 120_000;
    price = 115;
    asOf = T0 + 110_000;
    const firedRes = await stream({ ...bearer(), "x-harbinger-monitor": opened.monitorId });
    assert.equal(firedRes.status, 200);
    const body = (await firedRes.json()) as Record<string, unknown>;
    assert.equal(body.status, "fired");
    assert.equal(body.settlement, "self-test");
    assert.equal("settleTx" in body, false);
    await flushFiredLogForTests();
    assert.equal(await fired.length(), 1);
  });

  test("self-test hook fires without any outbound delivery", async () => {
    const opened = await hooksPOST(
      new Request(BASE + "/v1/hooks", {
        method: "POST",
        headers: { ...bearer(), "content-type": "application/json", "x-harbinger-watch": "w_btc_10_1h" },
        body: JSON.stringify({ callbackUrl: "https://example.com/hook" }),
      }),
    );
    assert.ok(opened.status < 300, String(opened.status));
    now = T0 + 120_000;
    price = 120;
    asOf = T0 + 110_000;
    let outbound = 0;
    const inner = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith("https://example.com/")) {
        outbound++;
        return new Response("ok");
      }
      return inner(input, init);
    }) as typeof fetch;
    try {
      const pump = await pumpPOST(new Request(BASE + "/api/cron/notify-pump", { method: "POST", headers: { authorization: "Bearer cron-secret-for-unit-tests" } }));
      assert.equal(pump.status, 200);
    } finally {
      globalThis.fetch = inner;
    }
    assert.equal(outbound, 0);
    await flushFiredLogForTests();
    assert.equal(await fired.length(), 1);
  });
});
