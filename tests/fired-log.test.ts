import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as route from "../app/api/v1/fired/route";
import { GET as streamGET } from "../app/api/v1/stream/route";
import { POST as hooksPOST } from "../app/api/v1/hooks/route";
import { POST as pumpPOST } from "../app/api/cron/notify-pump/route";
import {
  FIRED_APPEND_LUA,
  FIRED_INPUT_FIELDS,
  FIRED_LOG_MAX_RECORDS,
  FIRED_RECORD_FIELDS,
  MemoryFiredLogStore,
  UpstashFiredLogStore,
  firedLogFromEnv,
  flushFiredLogForTests,
  getFiredLog,
  makeFiredInput,
  recordFired,
  resetFiredLogForTests,
  setFiredLogForTests,
  type FiredInput,
  type FiredLogStore,
  type FiredRecord,
} from "../lib/fired-log";
import { runPatrol } from "../lib/patrol";
import { setClockForTests } from "../lib/clock";
import { setInstrumentQuoteFetcherForTests } from "../lib/live-quote";
import { setDnsLookupForTests } from "../lib/hook-delivery";
import { sharedMemoryStore } from "../lib/grant-store";
import { PAID_NOTIFY } from "../lib/paid-notify";
import { REAL_TX, mockRpc, receiptsForTestPayer, mintHp2Grant, withEnv, resetSharedStore, testGrantAccount } from "./helpers";

const BASE = "https://www.x403-harbinger.com";
const T0 = Date.parse("2026-10-10T15:00:00Z");
const TOKEN = "test-only-fired-log-read-token-0123456789";
const KV = "https://fired-log-test.invalid";

let now = T0;
let price = 100;
let asOf = T0 - 30_000;
let restoreEnv: () => void;
let rpc: ReturnType<typeof mockRpc>;
let saved: Record<string, string | undefined>;
const EXTRA_ENV = ["FIRED_LOG_READ_TOKEN", "FIRED_LOG_ENABLED", "FIRED_LOG_PREVIEW_KV_REST_API_URL", "FIRED_LOG_PREVIEW_KV_REST_API_TOKEN", "CRON_SECRET"];

const btc = (offset = 0): FiredInput => makeFiredInput("w_btc_10_1h", T0 + offset, ["btc"], "notify");
const tsla = (offset = 0): FiredInput => makeFiredInput("w_tsla_8_1d", T0 + offset, ["tsla"], "patrol");

/** Emulates the Upstash REST commands issued by the fired log. */
let lists: Map<string, string[]>;
let commands: string[][];
let releaseHanging: (() => void)[] = [];
let redisFail: "none" | "http" | "error" | "throw" | "hang";

function installRedis() {
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith("https://query1.finance.yahoo.com/")) {
      const symbol = decodeURIComponent(new URL(url).pathname.split("/").pop()!);
      const jump = symbol === "BTC-USD";
      return Response.json({
        chart: {
          result: [{
            timestamp: [Math.floor(T0 / 1000) - 7200, Math.floor(T0 / 1000) - 3600],
            indicators: { quote: [{ close: [100, jump ? 120 : 100] }] },
          }],
        },
      });
    }
    if (url !== KV) return inner(input, init);
    const args = JSON.parse(String(init?.body)) as string[];
    commands.push(args);
    if (redisFail === "http") return new Response("unavailable", { status: 500 });
    if (redisFail === "error") return Response.json({ error: "simulated error with private detail" });
    if (redisFail === "throw") throw new Error("simulated network failure");
    if (redisFail === "hang") return new Promise<Response>((resolve) => { releaseHanging.push(() => resolve(new Response("unavailable", { status: 500 }))); });
    const cmd = args[0];
    if (cmd === "EVAL") {
      assert.equal(args[1], FIRED_APPEND_LUA);
      assert.equal(args[2], "1");
      const key = args[3]!;
      const rows = lists.get(key) ?? [];
      const records = JSON.parse(args[4]!) as string[];
      if (rows.length + records.length > Number(args[5])) return Response.json({ result: -1 });
      for (const r of records) rows.push('{"seq":' + (rows.length + 1) + "," + r.slice(1));
      lists.set(key, rows);
      return Response.json({ result: records.length });
    }
    const rows = lists.get(args[1]!) ?? [];
    if (cmd === "LLEN") return Response.json({ result: rows.length });
    if (cmd === "LRANGE") return Response.json({ result: rows.slice(Number(args[2]), Number(args[3]) + 1) });
    throw new Error("unexpected command " + cmd);
  }) as typeof fetch;
}

beforeEach(() => {
  now = T0;
  price = 100;
  asOf = T0 - 30_000;
  saved = {};
  for (const k of EXTRA_ENV) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  restoreEnv = withEnv({ VERCEL_ENV: "production", GRANT_STORE: "memory", CRON_SECRET: "cron-test-secret" });
  process.env.FIRED_LOG_READ_TOKEN = TOKEN;
  resetSharedStore();
  resetFiredLogForTests();
  setClockForTests(() => now);
  setInstrumentQuoteFetcherForTests(async (ids) =>
    ids.map((id) => ({ instrumentId: id, symbol: id, price, asOf, ok: true, stale: false, source: "yahoo-chart" as const, interval: "1m" as const })),
  );
  setDnsLookupForTests(async () => ["93.184.216.34"]);
  PAID_NOTIFY.stream = true;
  PAID_NOTIFY.hooks = true;
  lists = new Map();
  commands = [];
  redisFail = "none";
  rpc = mockRpc(receiptsForTestPayer());
  installRedis();
  setFiredLogForTests(new UpstashFiredLogStore(KV, "fake", "harbinger:fired:v1:test"));
});

const realWarn = console.warn;
afterEach(async () => {
  redisFail = "none";
  console.warn = realWarn;
  resetFiredLogForTests();
  rpc.restore();
  restoreEnv();
  for (const k of EXTRA_ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  resetSharedStore();
  setClockForTests(null);
  setInstrumentQuoteFetcherForTests(null);
  setDnsLookupForTests(null);
});

function get(query = "", auth: string | null = "Bearer " + TOKEN) {
  return route.GET(new Request(BASE + "/v1/fired" + (query ? "?" + query : ""), { headers: auth === null ? {} : { authorization: auth } }));
}
async function page(query = "") {
  const res = await get(query);
  assert.equal(res.status, 200, await res.clone().text());
  return (await res.json()) as { records: FiredRecord[]; nextCursor: string | null; storage: string };
}
async function all() {
  await flushFiredLogForTests();
  return page("limit=200");
}
let seq = 0;
async function headers(path = "/v1/stream") {
  return {
    "X-Harbinger-Grant": await mintHp2Grant(REAL_TX, path, Math.floor(now / 1000) + seq++),
    "X-Harbinger-Watch": "w_btc_10_1h",
    accept: "application/json",
    "user-agent": "private-test-agent",
    "x-forwarded-for": "203.0.113.77",
  };
}
const stream = async () => streamGET(new Request(BASE + "/v1/stream", { headers: await headers() }));
function cross() {
  now = T0 + 120_000;
  price = 115;
  asOf = T0 + 90_000;
}
const stored = () => [...lists.values()].flat().map((r) => JSON.parse(r) as FiredRecord);

describe("fired log storage and schema", () => {
  test("appends immutable records and exposes no update or delete path", async () => {
    const mem = new MemoryFiredLogStore();
    const input = btc();
    await mem.append([input]);
    input.symbols.push("TSLA");
    await mem.append([tsla(1000)]);
    const rows = await mem.range(0, 1);
    assert.deepEqual(rows.map((r) => r.seq), [1, 2]);
    assert.deepEqual(rows[0]!.symbols, ["BTC-USD"]);
    assert.ok(Object.isFrozen(rows[0]));
    assert.ok(Object.isFrozen(rows[0]!.symbols));
    assert.equal(Reflect.set(rows[0]!, "symbol", "TSLA"), false);
    assert.equal(rows[0]!.symbol, "BTC-USD");
    assert.equal((await mem.range(0, 0))[0]!.symbol, "BTC-USD");

    for (const store of [mem, getFiredLog()!]) {
      const methods = Object.getOwnPropertyNames(Object.getPrototypeOf(store)).sort();
      assert.deepEqual(methods, ["append", "constructor", "length", "range"]);
    }
    const redis = FIRED_APPEND_LUA.match(/redis\.call\('([A-Z]+)'/g);
    assert.deepEqual([...new Set(redis)].sort(), ["redis.call('LLEN'", "redis.call('RPUSH'"].sort());

    await getFiredLog()!.append([btc(), tsla()]);
    const before = stored();
    for (const method of ["POST", "PUT", "PATCH", "DELETE"] as const) {
      const res = await (route[method] as () => Promise<Response>)();
      assert.equal(res.status, 405);
      assert.equal(res.headers.get("allow"), "GET, HEAD");
    }
    await page();
    assert.deepEqual(stored(), before);
    assert.ok(commands.every((c) => ["EVAL", "LLEN", "LRANGE"].includes(c[0]!)));
    const source = readFileSync(new URL("../lib/fired-log.ts", import.meta.url), "utf8");
    assert.doesNotMatch(source, /redis\.call\('(DEL|UNLINK|SET|LSET|LTRIM|EXPIRE|PEXPIRE|LPOP|RPOP|LREM|FLUSHDB|FLUSHALL)'/);
  });

  test("capacity stops new writes without removing existing records", async () => {
    const rows = Array.from({ length: FIRED_LOG_MAX_RECORDS }, () => "{}");
    lists.set("harbinger:fired:v1:test", rows);
    await assert.rejects(getFiredLog()!.append([btc()]), /capacity/);
    assert.equal(rows.length, FIRED_LOG_MAX_RECORDS);
  });

  test("rejects user data, unknown fields and non-catalog values", async () => {
    const store = getFiredLog()!;
    const extras = [
      { wallet: testGrantAccount.address },
      { payer: testGrantAccount.address },
      { grant: "hp1.secret" },
      { ip: "203.0.113.77" },
      { headers: { authorization: "secret" } },
      { text: "user note" },
      { monitorId: "mon_private" },
    ];
    for (const extra of extras) await assert.rejects(store.append([{ ...btc(), ...extra } as FiredInput]));
    const invalid: Partial<Record<keyof FiredInput, unknown>>[] = [
      { watchId: "user-created-watch" },
      { firedAt: "2026-10-10T15:00:00+00:00" },
      { firedAt: "2026-10-10T15:00:00" },
      { firedAt: "2026-02-30T15:00:00.000Z" },
      { symbol: "user@example.com" },
      { sourceUrl: "https://example.com/?token=secret" },
      { sourceUrl: btc().sourceUrl + "&wallet=" + testGrantAccount.address },
      { symbols: ["BTC-USD", "TSLA"] },
      { kind: "custom" },
    ];
    for (const change of invalid) {
      await assert.rejects(store.append([{ ...btc(), ...change } as FiredInput]));
      await assert.rejects(new MemoryFiredLogStore().append([{ ...btc(), ...change } as FiredInput]));
    }
    assert.equal(stored().length, 0);

    await store.append([btc(), makeFiredInput("w_eth_btc_join", T0, ["btc", "eth"], "notify")]);
    const p = await page();
    for (const r of p.records) {
      assert.deepEqual(Object.keys(r).sort(), [...FIRED_RECORD_FIELDS].sort());
      assert.match(r.firedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    }
    assert.deepEqual([...FIRED_RECORD_FIELDS].sort(), ["firedAt", "kind", "seq", "sourceUrl", "symbol", "symbols", "watchId"]);
    assert.deepEqual([...FIRED_INPUT_FIELDS].sort(), ["firedAt", "kind", "sourceUrl", "symbol", "symbols", "watchId"]);
    assert.equal(p.records[1]!.symbol, "ETH-USD");
    assert.deepEqual(p.records[1]!.symbols, ["ETH-USD", "BTC-USD"]);
  });

  test("does not return stored records containing unexpected fields", async () => {
    await getFiredLog()!.append([btc()]);
    const key = "harbinger:fired:v1:test";
    lists.set(key, [JSON.stringify({ ...stored()[0], payer: "private-payer" })]);
    const res = await get();
    assert.equal(res.status, 503);
    assert.doesNotMatch(await res.text(), /private-payer/);
  });

  test("uses existing Upstash in production and isolates previews", () => {
    const prod = { VERCEL_ENV: "production", KV_REST_API_URL: KV, KV_REST_API_TOKEN: "fake" };
    assert.equal(firedLogFromEnv(prod)?.kind, "upstash");
    assert.equal(firedLogFromEnv({ VERCEL_ENV: "production", UPSTASH_REDIS_REST_URL: KV, UPSTASH_REDIS_REST_TOKEN: "fake" })?.kind, "upstash");
    assert.equal(firedLogFromEnv({ VERCEL_ENV: "production" }), null);
    assert.equal(firedLogFromEnv({ VERCEL_ENV: "production", GRANT_STORE: "memory" })?.kind, "memory");
    assert.equal(firedLogFromEnv({ ...prod, VERCEL_ENV: "preview" })?.kind, "memory");
    assert.equal(firedLogFromEnv({ ...prod, VERCEL_ENV: "preview", FIRED_LOG_PREVIEW_KV_REST_API_URL: KV + "/", FIRED_LOG_PREVIEW_KV_REST_API_TOKEN: "fake" }), null);
    assert.equal(firedLogFromEnv({ ...prod, VERCEL_ENV: "preview", FIRED_LOG_PREVIEW_KV_REST_API_URL: "https://preview-only.invalid" }), null);
    assert.equal(firedLogFromEnv({ ...prod, VERCEL_ENV: "preview", FIRED_LOG_PREVIEW_KV_REST_API_URL: "https://preview-only.invalid", FIRED_LOG_PREVIEW_KV_REST_API_TOKEN: "fake" })?.kind, "upstash");
  });
});

describe("fired log integration", () => {
  test("logs one record when a stream watch fires, with no user data", async () => {
    assert.equal((await stream()).status, 202);
    assert.equal((await all()).records.length, 0);
    cross();
    const res = await stream();
    assert.equal(res.status, 200);
    const body = (await res.json()) as { status: string; monitorId: string; firedAt: string };
    assert.equal(body.status, "fired");
    await stream();
    const p = await all();
    assert.deepEqual(p.records, [{
      seq: 1,
      watchId: "w_btc_10_1h",
      firedAt: new Date(T0 + 90_000).toISOString(),
      symbol: "BTC-USD",
      sourceUrl: "https://query1.finance.yahoo.com/v8/finance/chart/BTC-USD?interval=1m&range=1d",
      kind: "notify",
      symbols: ["BTC-USD"],
    }]);
    const raw = JSON.stringify([...lists.entries()]);
    for (const secret of [REAL_TX, testGrantAccount.address, body.monitorId, "203.0.113.77", "private-test-agent", "hp2", "grant", "receipt", KV]) {
      assert.equal(raw.toLowerCase().includes(secret.toLowerCase()), false, secret);
    }
  });

  test("concurrent polls log exactly once", async () => {
    assert.equal((await stream()).status, 202);
    cross();
    const responses = await Promise.all([stream(), stream()]);
    assert.ok(responses.some((r) => r.status === 200));
    assert.equal((await all()).records.length, 1);
  });

  test("logs hook monitors fired by the cron pump", async () => {
    const opened = await hooksPOST(new Request(BASE + "/v1/hooks", {
      method: "POST",
      headers: { ...(await headers("/v1/hooks")), "content-type": "application/json" },
      body: JSON.stringify({ callbackUrl: "https://example.com/private-callback" }),
    }));
    assert.ok(opened.status < 300, await opened.clone().text());
    cross();
    const inner = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith("https://example.com/")) return new Response("ok");
      return inner(input, init);
    }) as typeof fetch;
    const pump = await pumpPOST(new Request(BASE + "/api/cron/notify-pump", { method: "POST", headers: { authorization: "Bearer cron-test-secret" } }));
    assert.equal(pump.status, 200);
    const p = await all();
    assert.equal(p.records.length, 1);
    assert.equal(p.records[0]!.kind, "notify");
    assert.doesNotMatch(JSON.stringify(p), /private-callback|example\.com/);
  });

  test("logs fresh patrol results once per fired watch and respects cache", async () => {
    const first = await runPatrol(true);
    const fired = first.watches.filter((w) => w.fired);
    assert.ok(fired.length > 0);
    const p = await all();
    assert.equal(p.records.length, fired.length);
    assert.deepEqual(p.records.map((r) => r.watchId), fired.map((w) => w.id));
    for (const r of p.records) {
      assert.equal(r.kind, "patrol");
      assert.equal(r.firedAt, first.ranAt);
      assert.equal(r.symbol, "BTC-USD");
      assert.match(r.sourceUrl, /interval=60m&range=7d$/);
    }
    assert.equal(commands.filter((c) => c[0] === "EVAL").length, 1);
    assert.equal(await runPatrol(false), first);
    assert.equal((await all()).records.length, fired.length);
  });

  for (const failure of ["http", "error", "throw"] as const) {
    test("watch still fires and patrol still returns when log write fails: " + failure, async () => {
      const warnings: unknown[][] = [];
      console.warn = (...args: unknown[]) => { warnings.push(args); };
      assert.equal((await stream()).status, 202);
      redisFail = failure;
      cross();
      const res = await stream();
      assert.equal(res.status, 200);
      const body = (await res.json()) as { status: string; grant: { used: number } };
      assert.equal(body.status, "fired");
      assert.equal(body.grant.used, 1);
      assert.equal((await sharedMemoryStore().get(REAL_TX))?.used, 1);
      const patrol = await runPatrol(true);
      assert.ok(patrol.firedCount > 0);
      await flushFiredLogForTests();
      assert.equal(stored().length, 0);
      assert.deepEqual(warnings, [
        ["harbinger: fired-watch log write failed"],
        ["harbinger: fired-watch log write failed"],
      ]);
    });
  }

  test("synchronous and builder failures are contained", async () => {
    console.warn = () => {};
    const broken = {
      kind: "memory",
      append() { throw new Error("sync failure"); },
    } as unknown as FiredLogStore;
    setFiredLogForTests(broken);
    assert.doesNotThrow(() => recordFired(() => [btc()]));
    assert.doesNotThrow(() => recordFired(() => { throw new Error("build failure"); }));
    assert.equal((await stream()).status, 202);
    cross();
    assert.equal((await stream()).status, 200);
    await flushFiredLogForTests();
  });

  test("a hanging log write does not delay firing", async () => {
    assert.equal((await stream()).status, 202);
    redisFail = "hang";
    cross();
    const res = await stream();
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as { status: string }).status, "fired");
    await new Promise((r) => setImmediate(r));
    assert.equal(releaseHanging.length, 1);
    console.warn = () => {};
    releaseHanging.splice(0).forEach((release) => release());
    await flushFiredLogForTests();
  });

  test("FIRED_LOG_ENABLED=false disables writes", async () => {
    process.env.FIRED_LOG_ENABLED = "false";
    assert.equal((await stream()).status, 202);
    cross();
    assert.equal((await stream()).status, 200);
    await flushFiredLogForTests();
    assert.equal(commands.length, 0);
    assert.equal((await get()).status, 503);
  });
});

describe("GET /v1/fired", () => {
  test("is crew-only and fails closed", async () => {
    await getFiredLog()!.append([btc()]);
    for (const auth of [null, "Bearer wrong", "Bearer cron-test-secret", TOKEN]) {
      const res = await get("", auth);
      assert.equal(res.status, 403);
      assert.doesNotMatch(await res.text(), /BTC-USD/);
    }
    assert.equal((await get("since=invalid", null)).status, 403);
    const ok = await get();
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get("cache-control") ?? "", /no-store/);
    delete process.env.FIRED_LOG_READ_TOKEN;
    assert.equal((await get()).status, 503);
    process.env.FIRED_LOG_READ_TOKEN = "short";
    assert.equal((await get("", "Bearer short")).status, 503);
    process.env.FIRED_LOG_READ_TOKEN = TOKEN;
    redisFail = "http";
    assert.equal((await get()).status, 503);
  });

  test("filters by time, any matched symbol, watch and kind", async () => {
    await getFiredLog()!.append([
      btc(0),
      tsla(1000),
      makeFiredInput("w_eth_btc_join", T0 + 2000, ["eth", "btc"], "notify"),
      btc(3000),
    ]);
    const ids = async (params: Record<string, string>) => (await page(new URLSearchParams(params).toString())).records.map((r) => r.seq);
    assert.deepEqual(await ids({ since: new Date(T0 + 1000).toISOString(), until: new Date(T0 + 3000).toISOString() }), [2, 3]);
    assert.deepEqual(await ids({ since: "2026-10-10T15:00:03Z" }), [4]);
    assert.deepEqual(await ids({ symbol: "btc-usd" }), [1, 3, 4]);
    assert.deepEqual(await ids({ symbol: "TSLA" }), [2]);
    assert.deepEqual(await ids({ watchId: "w_eth_btc_join" }), [3]);
    assert.deepEqual(await ids({ kind: "patrol" }), [2]);
    assert.deepEqual(await ids({ symbol: "BTC-USD", since: new Date(T0 + 2000).toISOString(), until: new Date(T0 + 3000).toISOString() }), [3]);
    assert.deepEqual(await ids({ symbol: "NVDA" }), []);
  });

  test("paginates a stable snapshot while new records are appended", async () => {
    const rows = Array.from({ length: 5 }, (_, i) => (i % 2 === 0 ? btc(i * 1000) : tsla(i * 1000)));
    await getFiredLog()!.append(rows);
    const first = await page("limit=2");
    assert.deepEqual(first.records.map((r) => r.seq), [1, 2]);
    assert.ok(first.nextCursor);
    await getFiredLog()!.append([btc(9000)]);
    const second = await page("limit=2&cursor=" + first.nextCursor);
    assert.deepEqual(second.records.map((r) => r.seq), [3, 4]);
    const third = await page("limit=2&cursor=" + second.nextCursor);
    assert.deepEqual(third.records.map((r) => r.seq), [5]);
    assert.equal(third.nextCursor, null);

    const f1 = await page("limit=2&symbol=BTC-USD");
    assert.deepEqual(f1.records.map((r) => r.seq), [1, 3]);
    const f2 = await page("limit=2&symbol=BTC-USD&cursor=" + f1.nextCursor);
    assert.deepEqual(f2.records.map((r) => r.seq), [5, 6]);
    assert.equal(f2.nextCursor, null);
    assert.deepEqual(f1.records.length, 2);
  });

  test("continues across scan windows when filters match few records", async () => {
    await getFiredLog()!.append([...Array.from({ length: 5001 }, () => btc()), tsla()]);
    const first = await page("symbol=TSLA&limit=1");
    assert.deepEqual(first.records, []);
    assert.ok(first.nextCursor);
    const second = await page("symbol=TSLA&limit=1&cursor=" + first.nextCursor);
    assert.deepEqual(second.records.map((r) => r.seq), [5002]);
    assert.equal(second.nextCursor, null);
  });

  test("rejects invalid queries", async () => {
    const bad = [
      "limit=0", "limit=201", "limit=1.5", "limit=-1", "limit=", "limit=1&limit=2",
      "since=yesterday", "since=2026-10-10", "since=2026-10-10T15:00:00-05:00",
      "since=2026-02-30T00:00:00Z", "until=2026-10-10T24:00:00Z",
      "since=2026-10-11T00:00:00Z&until=2026-10-10T00:00:00Z",
      "symbol=NOPE", "kind=other", "watchId=nope", "cursor=%%%", "cursor=abc",
      "cursor=" + Buffer.from("v1:0:99").toString("base64url"), "unknown=1",
    ];
    for (const q of bad) assert.equal((await get(q)).status, 400, q);
    assert.deepEqual(await page(), { records: [], nextCursor: null, storage: "upstash" });
  });
});
