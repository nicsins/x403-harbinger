import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as selftest from "../app/api/v1/fired/selftest/route";
import { GET as firedGET } from "../app/api/v1/fired/route";
import { POST as hooksPOST } from "../app/api/v1/hooks/route";
import { GET as streamGET } from "../app/api/v1/stream/route";
import { HOOK_BODY_MAX_BYTES } from "../lib/notify-run";
import { resetTestRateForTests } from "../lib/test-auth";
import { nowMs, setClockForTests } from "../lib/clock";
import { fetchInstrumentQuotes, setInstrumentQuoteFetcherForTests } from "../lib/live-quote";
import { setDnsLookupForTests } from "../lib/hook-delivery";
import { resetSharedMonitorStore, sharedMonitorStore } from "../lib/monitor-store";
import { flushFiredLogForTests, getFiredLog, resetFiredLogForTests, validateFiredInput } from "../lib/fired-log";
import { withEnv, resetSharedStore } from "./helpers";

const BASE = "https://preview.example.com";
const TOKEN = "unit-test-only-harbinger-test-token-000001";
const READ = "unit-test-only-fired-read-token-0000002";
const T0 = Date.parse("2026-10-10T15:00:00Z");
const KEYS = [
  "HARBINGER_TEST_TOKEN",
  "HARBINGER_TEST_TOKEN_PROD_ENABLED",
  "HARBINGER_TEST_TOKEN_EXPIRES_AT",
  "HARBINGER_TEST_TOKEN_REVOKED",
  "FIRED_LOG_READ_TOKEN",
  "FIRED_LOG_ENABLED",
  "FIRED_LOG_PREVIEW_KV_REST_API_URL",
  "FIRED_LOG_PREVIEW_KV_REST_API_TOKEN",
];
const saved: Record<string, string | undefined> = {};
let restore: () => void;
let originalFetch: typeof fetch;
let network: string[];

beforeEach(() => {
  for (const k of KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  restore = withEnv({ VERCEL_ENV: "preview", GRANT_STORE: "memory" });
  process.env.HARBINGER_TEST_TOKEN = TOKEN;
  process.env.FIRED_LOG_READ_TOKEN = READ;
  setClockForTests(() => T0);
  setInstrumentQuoteFetcherForTests(async (ids) =>
    ids.map((id) => ({ instrumentId: id, symbol: id, price: 100, asOf: T0 - 30_000, ok: true, stale: false, source: "yahoo-chart" as const, interval: "1m" as const })),
  );
  setDnsLookupForTests(async () => ["93.184.216.34"]);
  resetSharedStore();
  resetSharedMonitorStore();
  resetTestRateForTests();
  resetFiredLogForTests();
  network = [];
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    network.push(String(input));
    throw new Error("unexpected network request");
  }) as typeof fetch;
});

afterEach(async () => {
  await flushFiredLogForTests();
  globalThis.fetch = originalFetch;
  restore();
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  setClockForTests(null);
  setInstrumentQuoteFetcherForTests(null);
  setDnsLookupForTests(null);
  resetFiredLogForTests();
  resetSharedStore();
  resetSharedMonitorStore();
});

const call = (token: string | null = TOKEN, method = "POST") =>
  new Request(BASE + "/v1/fired/selftest", {
    method,
    headers: token ? { authorization: "Bearer " + token } : {},
    ...(method === "POST" ? { body: JSON.stringify({ callbackUrl: "https://example.com/never-send" }) } : {}),
  });

test("preview self-test fires, writes a labeled record, and reads the same record back", async () => {
  process.env.KV_REST_API_URL = "https://shared-upstash.example.invalid";
  process.env.KV_REST_API_TOKEN = "fake-shared-token";
  process.env.FIRED_LOG_PREVIEW_KV_REST_API_URL = "https://separate-preview.example.invalid";
  process.env.FIRED_LOG_PREVIEW_KV_REST_API_TOKEN = "fake-preview-token";
  setInstrumentQuoteFetcherForTests(async () => {
    throw new Error("self-test must use synthetic quotes");
  });
  setDnsLookupForTests(async () => {
    throw new Error("self-test must not resolve a callback");
  });

  const r = await selftest.POST(call());
  const body = await r.json();
  assert.equal(r.status, 200, JSON.stringify(body));
  assert.equal(body.test, true);
  assert.equal(body.settlement, "self-test");
  assert.equal(r.headers.get("x-harbinger-test"), "self-test");
  assert.equal(body.seq, 1);
  assert.deepEqual(body.written, {
    seq: 1,
    watchId: "w_btc_10_1h",
    firedAt: new Date(T0).toISOString(),
    symbol: "BTC-USD",
    sourceUrl: "https://query1.finance.yahoo.com/v8/finance/chart/BTC-USD?interval=1m&range=1d",
    kind: "notify",
    symbols: ["BTC-USD"],
    test: true,
    settlement: "self-test",
  });
  assert.deepEqual(body.readBack.records, [body.written]);
  assert.equal(body.readBack.storage, "memory");
  assert.equal(body.matched, true);
  assert.equal(body.monitor.status, "fired");
  assert.equal(body.outboundHook, false);
  assert.deepEqual(network, []);
  assert.equal((globalThis as { __harbingerMonitorStore?: unknown }).__harbingerMonitorStore, undefined);
  assert.equal(nowMs(), T0);

  delete process.env.FIRED_LOG_PREVIEW_KV_REST_API_URL;
  delete process.env.FIRED_LOG_PREVIEW_KV_REST_API_TOKEN;
  const read = await firedGET(new Request(BASE + "/v1/fired", { headers: { authorization: "Bearer " + READ } }));
  assert.equal(read.status, 200);
  assert.deepEqual((await read.json()).records, [body.written]);
});

test("concurrent self-tests append distinct records and preserve normal requests", async () => {
  const [a, b, normal] = await Promise.all([
    selftest.POST(call()),
    selftest.POST(call()),
    streamGET(new Request(BASE + "/v1/stream", { headers: { authorization: "Bearer " + TOKEN, "x-harbinger-watch": "w_btc_10_1h" } })),
  ]);
  const bodies = await Promise.all([a.json(), b.json()]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.deepEqual(bodies.map((x) => x.seq).sort(), [1, 2]);
  for (const x of bodies) assert.deepEqual(x.readBack.records, [x.written]);
  assert.equal(normal.status, 202);
  assert.deepEqual(await sharedMonitorStore().listPending(50).then((x) => x.length), 1);
  assert.equal((await fetchInstrumentQuotes(["btc"], T0))[0]!.price, 100);
  assert.deepEqual(network, []);
});

const isFramework404 = (e: unknown) => (e as { digest?: string }).digest === "NEXT_HTTP_ERROR_FALLBACK;404";

test("production and non-preview environments always return 404", async () => {
  process.env.HARBINGER_TEST_TOKEN_PROD_ENABLED = "true";
  process.env.HARBINGER_TEST_TOKEN_EXPIRES_AT = new Date(Date.now() + 86_400_000).toISOString();
  process.env.ALLOW_DEMO_GRANT = "1";
  for (const env of ["production", "development", ""]) {
    process.env.VERCEL_ENV = env;
    for (const method of ["POST", "GET", "HEAD", "PUT", "PATCH", "DELETE", "OPTIONS"] as const) {
      const request = method === "HEAD" ? new Request(BASE + "/v1/fired/selftest", { method: "HEAD" }) : call(TOKEN, method);
      await assert.rejects(selftest[method](request), isFramework404, env + " " + method);
    }
    await assert.rejects(selftest.POST(call(null)), isFramework404);
  }
  delete process.env.VERCEL_ENV;
  await assert.rejects(selftest.POST(call()), isFramework404);
  assert.equal(await getFiredLog()!.length(), 0);
  assert.deepEqual(network, []);
});

test("self-test requires the active test token and respects disabled logging", async () => {
  for (const token of [null, "wrong-token", READ]) {
    const r = await selftest.POST(call(token));
    assert.equal(r.status, 401);
    assert.equal((await r.json()).test, true);
  }
  process.env.HARBINGER_TEST_TOKEN_REVOKED = "true";
  assert.equal((await selftest.POST(call())).status, 401);
  delete process.env.HARBINGER_TEST_TOKEN_REVOKED;
  process.env.HARBINGER_TEST_TOKEN_EXPIRES_AT = "2020-01-01T00:00:00Z";
  assert.equal((await selftest.POST(call())).status, 401);
  delete process.env.HARBINGER_TEST_TOKEN_EXPIRES_AT;
  delete process.env.HARBINGER_TEST_TOKEN;
  assert.equal((await selftest.POST(call())).status, 401);
  process.env.HARBINGER_TEST_TOKEN = TOKEN;
  assert.equal((await selftest.GET(call(TOKEN, "GET"))).status, 405);
  process.env.FIRED_LOG_ENABLED = "false";
  assert.equal((await selftest.POST(call())).status, 503);
  assert.equal(await getFiredLog()!.length(), 0);
  assert.deepEqual(network, []);
});

test("fired records reject incomplete or invalid self-test labels", async () => {
  const r = await selftest.POST(call());
  const { seq, ...input } = (await r.json()).written;
  assert.equal(seq, 1);
  assert.deepEqual(validateFiredInput(input), input);
  assert.throws(() => validateFiredInput({ ...input, test: false }));
  const { settlement, ...partial } = input;
  assert.equal(settlement, "self-test");
  assert.throws(() => validateFiredInput(partial));
});

function hookBody(size: number, fill = "x"): string {
  const base = JSON.stringify({ watchId: "w_btc_10_1h", callbackUrl: "https://example.com/h", pad: "" });
  const pad = fill.repeat(Math.floor((size - Buffer.byteLength(base)) / Buffer.byteLength(fill)));
  const text = JSON.stringify({ watchId: "w_btc_10_1h", callbackUrl: "https://example.com/h", pad });
  return text + " ".repeat(size - Buffer.byteLength(text));
}

function hook(body: BodyInit, headers: Record<string, string> = {}, authenticated = true): Request {
  return new Request(BASE + "/v1/hooks", {
    method: "POST",
    headers: { "content-type": "application/json", "x-harbinger-watch": "w_btc_10_1h", ...(authenticated ? { authorization: "Bearer " + TOKEN } : {}), ...headers },
    body,
    duplex: "half",
  } as RequestInit);
}

test("hook accepts a body of exactly 16 KiB", async () => {
  const text = hookBody(HOOK_BODY_MAX_BYTES);
  assert.equal(Buffer.byteLength(text), 16_384);
  const r = await hooksPOST(hook(text));
  assert.equal(r.status, 202, await r.text());
  assert.equal((await sharedMonitorStore().listPending(50)).length, 1);
});

test("oversized hook bodies return 413 before JSON parsing or monitor creation", async () => {
  const oversized = hookBody(HOOK_BODY_MAX_BYTES + 1);
  let parsed = 0;
  const originalParse = JSON.parse;
  for (const [body, headers, auth] of [
    [oversized, {}, true],
    [oversized, { "content-length": String(Buffer.byteLength(oversized)) }, true],
    [oversized, { "content-length": "1" }, true],
    ["{" + "x".repeat(HOOK_BODY_MAX_BYTES), {}, false],
    [hookBody(HOOK_BODY_MAX_BYTES + 3, "é"), {}, true],
  ] as [string, Record<string, string>, boolean][]) {
    const request = hook(body, headers, auth);
    JSON.parse = ((text: string, ...rest: unknown[]) => {
      if (typeof text === "string" && Buffer.byteLength(text) > HOOK_BODY_MAX_BYTES) parsed++;
      return (originalParse as (...args: unknown[]) => unknown)(text, ...rest);
    }) as typeof JSON.parse;
    let r: Response;
    try {
      r = await hooksPOST(request);
    } finally {
      JSON.parse = originalParse;
    }
    assert.equal(r.status, 413);
    const result = await r.json();
    assert.equal(result.error, "payload-too-large");
    assert.equal(result.maxBytes, HOOK_BODY_MAX_BYTES);
    if (auth) assert.equal(result.test, true);
  }
  assert.equal(parsed, 0);
  assert.deepEqual(await sharedMonitorStore().listPending(50), []);
  assert.equal(await getFiredLog()!.length(), 0);
  assert.deepEqual(network, []);
});

test("declared oversized hook body is rejected without reading the stream", async () => {
  let cancelled = false;
  let pulls = 0;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        pulls++;
        controller.enqueue(new Uint8Array(1024));
      },
      cancel() {
        cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  const r = await hooksPOST(hook(stream, { "content-length": "2000000" }));
  assert.equal(r.status, 413);
  assert.equal(cancelled, true);
  assert.equal(pulls, 0);
});

test("chunked oversized hook stops reading and cancels the remaining stream", async () => {
  let cancelled = false;
  let pulls = 0;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        pulls++;
        controller.enqueue(new Uint8Array(4096));
      },
      cancel() {
        cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  const r = await hooksPOST(hook(stream));
  assert.equal(r.status, 413);
  assert.equal(cancelled, true);
  assert.equal(pulls, 5);
  assert.deepEqual(await sharedMonitorStore().listPending(50), []);
});

test("small malformed hook JSON keeps its previous header fallback", async () => {
  const r = await hooksPOST(hook("{not json"));
  assert.equal(r.status, 400);
});
