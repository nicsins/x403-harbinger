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
import { resetSharedMonitorStore, sharedMonitorStore, selfTestMonitorStoreFromEnv, UpstashMonitorStore, type Monitor } from "../lib/monitor-store";
import { POST as patrolPOST } from "../app/api/v1/patrol/route";
import { POST as agentmailPOST } from "../app/api/v1/agentmail/route";
import { GET as hooksGET, OPTIONS as hooksOPTIONS } from "../app/api/v1/hooks/route";
import { handlePump } from "../lib/notify-run";
import { testAuth, testTokenState } from "../lib/test-auth";
import { PAID_NOTIFY } from "../lib/paid-notify";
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



const auth = (token = TOKEN) => ({ authorization: "Bearer " + token });
const stream = (headers: Record<string, string> = auth(), accept = "application/json") =>
  streamGET(new Request(BASE + "/v1/stream", { headers: { accept, "x-harbinger-watch": "w_btc_10_1h", ...headers } }));
const pump = () => handlePump(new Request(BASE + "/api/cron/notify-pump", { method: "POST", headers: { authorization: "Bearer cron-review" } }));

type Mode = "ok" | "http" | "throw" | "error" | "bad-json" | "non-number";
let mode: Mode = "ok";
let commands: unknown[][] = [];
let marketCalls = 0;

function useMock(db: Map<string, any> = new Map()) {
  commands = [];
  marketCalls = 0;
  const sets = new Map<string, Set<string>>();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "https://shared-upstash.example.invalid") {
      const cmd = JSON.parse(String(init?.body)) as string[];
      commands.push(cmd);
      if (mode === "throw") throw new Error("connection failed");
      if (mode === "http") return new Response("unavailable", { status: 503 });
      if (mode === "error") return Response.json({ error: "database error" });
      if (mode === "bad-json") return new Response("not json", { status: 200 });
      if (mode === "non-number") return Response.json({ result: "1" });
      if (cmd[0] === "EVAL" && cmd[1]!.includes("PEXPIRE")) return Response.json({ result: 1 });
      if (cmd[0] === "EVAL" && cmd.includes("harbinger:fired:v1:production")) return Response.json({ result: JSON.parse(cmd[4]!).length });
      if (cmd[0] === "GET") return Response.json({ result: db.has(cmd[1]!) ? db.get(cmd[1]!) : null });
      if (cmd[0] === "SMEMBERS") return Response.json({ result: [...(sets.get(cmd[1]!) ?? [])] });
      if (cmd[0] === "EVAL") {
        const lua = cmd[1]!;
        if (lua.startsWith("\nlocal cur = redis.call('GET', KEYS[1])")) {
          const [open, mon, pending] = [cmd[3]!, cmd[4]!, cmd[5]!];
          const [id, raw] = [cmd[7]!, cmd[8]!];
          db.set(open, id);
          db.set(mon, raw);
          if (!sets.has(pending)) sets.set(pending, new Set());
          sets.get(pending)!.add(id);
          return Response.json({ result: JSON.stringify({ ok: true, created: true, id }) });
        }
        if (lua.includes("m.status = 'fired'")) {
          const mon = cmd[3]!;
          const m = JSON.parse(db.get(mon));
          m.status = "fired";
          m.firedAt = Number(cmd[9]);
          m.result = JSON.parse(cmd[10]!);
          db.set(mon, JSON.stringify(m));
          sets.get(cmd[5]!)?.delete(m.id);
          return Response.json({ result: JSON.stringify({ ok: true, idempotent: false, monitor: m }) });
        }
      }
      return Response.json({ error: "unexpected mock command" });
    }
    marketCalls++;
    return new Response("unavailable", { status: 503 });
  }) as typeof fetch;
  return { db, sets };
}

function production(mockDb = true) {
  process.env.VERCEL_ENV = "production";
  delete process.env.ALLOW_DEMO_GRANT;
  process.env.CRON_SECRET = "cron-review";
  process.env.HARBINGER_TEST_TOKEN_PROD_ENABLED = "true";
  process.env.HARBINGER_TEST_TOKEN_EXPIRES_AT = new Date(Math.max(Date.now(), T0) + 3_600_000).toISOString();
  if (mockDb) {
    delete process.env.GRANT_STORE;
    process.env.KV_REST_API_URL = "https://shared-upstash.example.invalid";
    process.env.KV_REST_API_TOKEN = "fake-shared-token";
  }
}

const originalCron = process.env.CRON_SECRET;
beforeEach(() => {
  mode = "ok";
  process.env.CRON_SECRET = "cron-review";
  resetFiredLogForTests();
  useMock();
});
afterEach(() => {
  if (originalCron === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = originalCron;
  PAID_NOTIFY.agentmail = false;
});

test("revocation accepts only empty, false or zero after trimming and lowercasing", () => {
  for (const value of ["", "   ", "false", "FALSE", " False ", "0", " 0 "]) {
    assert.equal(testTokenState({ HARBINGER_TEST_TOKEN: TOKEN, VERCEL_ENV: "preview", HARBINGER_TEST_TOKEN_REVOKED: value }, T0).active, true, value);
  }
  for (const value of ["true", "TRUE", "1", " true", "yes", "on", "revoked", "no", "flase", "2"]) {
    assert.deepEqual(
      testTokenState({ HARBINGER_TEST_TOKEN: TOKEN, VERCEL_ENV: "preview", HARBINGER_TEST_TOKEN_REVOKED: value }, T0),
      { active: false, reason: "revoked" },
      value,
    );
  }
});

test("production enable and expiry values fail closed unless exact and valid", () => {
  const base = { HARBINGER_TEST_TOKEN: TOKEN, VERCEL_ENV: "production", HARBINGER_TEST_TOKEN_EXPIRES_AT: new Date(T0 + 1000).toISOString() };
  assert.equal(testTokenState({ ...base, HARBINGER_TEST_TOKEN_PROD_ENABLED: "true" }, T0).active, true);
  for (const value of ["", "TRUE", "True", "1", " true", "true ", "yes", "false"]) {
    assert.deepEqual(testTokenState({ ...base, HARBINGER_TEST_TOKEN_PROD_ENABLED: value }, T0), { active: false, reason: "prod-off" }, value);
  }
  const enabled = { HARBINGER_TEST_TOKEN: TOKEN, VERCEL_ENV: "production", HARBINGER_TEST_TOKEN_PROD_ENABLED: "true" };
  for (const value of [undefined, ""]) {
    const env: Record<string, string> = { ...enabled };
    if (value !== undefined) env.HARBINGER_TEST_TOKEN_EXPIRES_AT = value;
    assert.deepEqual(testTokenState(env, T0), { active: false, reason: "prod-expiry-required" });
  }
  for (const value of [" ", "garbage", "2026-13-45", "0", "infinity", new Date(T0).toISOString(), new Date(T0 - 1).toISOString()]) {
    assert.deepEqual(testTokenState({ ...enabled, HARBINGER_TEST_TOKEN_EXPIRES_AT: value }, T0), { active: false, reason: "expired" }, value);
  }
});

test("production fails closed when the durable rate-limit store is missing or errors", async () => {
  production();
  for (const m of ["http", "throw", "error", "bad-json", "non-number"] as Mode[]) {
    mode = m;
    const r = await stream();
    assert.equal(r.status, 429, m);
    assert.equal((await r.json()).error, "test-token-rate-limited");
  }
  mode = "ok";
  delete process.env.KV_REST_API_TOKEN;
  assert.equal((await stream()).status, 429);
  delete process.env.KV_REST_API_URL;
  process.env.GRANT_STORE = "memory";
  assert.equal((await stream()).status, 429);
  assert.deepEqual(await sharedMonitorStore().listPending(50), []);
  assert.equal(await getFiredLog()!.length(), 0);
});

test("enabled production self-test uses its own identity without enabling demo grants", async () => {
  production();
  const opened = await stream({ ...auth(), "x-harbinger-test-user": "alice", "x-harbinger-grant": "hp1.caller-supplied" });
  assert.equal(opened.status, 202, await opened.clone().text());
  const o = await opened.json();
  assert.equal(o.test, true);
  assert.equal(o.settlement, "self-test");

  const hooked = await hooksPOST(
    new Request(BASE + "/v1/hooks", {
      method: "POST",
      headers: { ...auth(), "x-harbinger-test-user": "alice", "content-type": "application/json" },
      body: JSON.stringify({ watchId: "w_btc_5_1h", callbackUrl: "https://example.com/h" }),
    }),
  );
  assert.equal(hooked.status, 202, await hooked.clone().text());
  const hookRead = await hooksGET(new Request(BASE + "/v1/hooks", { headers: { ...auth(), "x-harbinger-test-user": "alice", "x-harbinger-watch": "w_btc_5_1h" } }));
  assert.equal(hookRead.status, 202, await hookRead.clone().text());

  const patrol = await patrolPOST(new Request(BASE + "/v1/patrol", { method: "POST", headers: auth() }));
  assert.equal(patrol.status, 200, await patrol.clone().text());
  assert.equal((await patrol.json()).test, true);

  PAID_NOTIFY.agentmail = true;
  const mail = await agentmailPOST(new Request(BASE + "/v1/agentmail", { method: "POST", headers: auth(), body: JSON.stringify({ action: "send", watchId: "w_btc_10_1h" }) }));
  assert.equal(mail.status, 200, await mail.clone().text());
  assert.equal((await mail.json()).settlement, "self-test");

  assert.equal((await stream({}, "application/json")).status, 403);
  assert.equal((await stream({ "x-harbinger-grant": "hp1.demo" })).status, 403);
  assert.equal((await patrolPOST(new Request(BASE + "/v1/patrol", { method: "POST", headers: { "x-harbinger-grant": "hp1.demo" } }))).status, 403);
  assert.equal((await agentmailPOST(new Request(BASE + "/v1/agentmail", { method: "POST", headers: { "x-harbinger-grant": "selftest:alice" }, body: JSON.stringify({ action: "send", watchId: "w_btc_10_1h" }) }))).status, 403);
  assert.equal((await stream({ ...auth(), "x-harbinger-watch": "unknown-watch" })).status, 400);

  // The stored monitor belongs to the self-test identity.
  const created = commands.filter((c) => c[0] === "EVAL" && String(c[1]).startsWith("\nlocal cur =")).map((c) => JSON.parse(String(c[8])));
  assert.equal(created.length, 2);
  for (const m of created) {
    assert.equal(m.grantKey, "selftest:alice");
    assert.equal(m.test, true);
    assert.equal(m.settlement, "self-test");
  }

  setClockForTests(() => T0 + 120_000);
  setInstrumentQuoteFetcherForTests(async (ids) =>
    ids.map((id) => ({ instrumentId: id, symbol: id, price: 115, asOf: T0 + 110_000, ok: true, stale: false, source: "yahoo-chart" as const, interval: "1m" as const })),
  );
  const fired = await stream({ ...auth(), "x-harbinger-test-user": "alice", "x-harbinger-monitor": o.monitorId });
  assert.equal(fired.status, 200, await fired.clone().text());
  await flushFiredLogForTests();

  const firedWrites = commands.filter((c) => c[0] === "EVAL" && c.includes("harbinger:fired:v1:production"));
  assert.equal(firedWrites.length, 1, JSON.stringify(commands.map((c) => c[0])));
  const records = JSON.parse(String(firedWrites[0]![4]));
  assert.equal(records.length, 1);
  const record = JSON.parse(records[0]);
  assert.equal(record.test, true);
  assert.equal(record.settlement, "self-test");
});

test("preview self-test stream, hooks and polling never touch shared Upstash", async () => {
  process.env.KV_REST_API_URL = "https://shared-upstash.example.invalid";
  process.env.KV_REST_API_TOKEN = "fake-shared-token";
  const opened = await stream();
  assert.equal(opened.status, 202, await opened.clone().text());
  const o = await opened.json();
  const hooked = await hooksPOST(
    new Request(BASE + "/v1/hooks", {
      method: "POST",
      headers: { ...auth(), "x-harbinger-watch": "w_btc_10_1h", "content-type": "application/json" },
      body: JSON.stringify({ watchId: "w_btc_5_1h", callbackUrl: "https://example.com/h" }),
    }),
  );
  assert.equal(hooked.status, 202, await hooked.clone().text());
  const local = selfTestMonitorStoreFromEnv()!;
  assert.equal(local.kind, "memory");
  assert.equal((await local.listPending(50)).length, 2);

  setClockForTests(() => T0 + 120_000);
  setInstrumentQuoteFetcherForTests(async (ids) =>
    ids.map((id) => ({ instrumentId: id, symbol: id, price: 115, asOf: T0 + 110_000, ok: true, stale: false, source: "yahoo-chart" as const, interval: "1m" as const })),
  );
  const fired = await stream({ ...auth(), "x-harbinger-monitor": o.monitorId });
  assert.equal(fired.status, 200);
  assert.equal((await hooksGET(new Request(BASE + "/v1/hooks", { headers: { ...auth(), "x-harbinger-watch": "w_btc_5_1h" } }))).status, 200);
  await flushFiredLogForTests();
  const log = getFiredLog()!;
  const rows = await log.range(0, (await log.length()) - 1);
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal(row.test, true);
    assert.equal(row.settlement, "self-test");
  }
  assert.deepEqual(commands, []);

  const monitor = (await local.get(o.monitorId))!;
  await assert.rejects(
    new UpstashMonitorStore("https://shared-upstash.example.invalid", "fake").create({ ...monitor, id: "mon_direct", status: "pending" }, false),
    /shared Upstash/,
  );
  assert.deepEqual(commands, []);

  delete process.env.KV_REST_API_URL;
  delete process.env.KV_REST_API_TOKEN;
  process.env.UPSTASH_REDIS_REST_URL = "https://shared-upstash.example.invalid";
  process.env.UPSTASH_REDIS_REST_TOKEN = "fake-shared-token";
  assert.equal(selfTestMonitorStoreFromEnv()!.kind, "memory");
});

function fixtureMonitor(id: string, grantKey: string, extra: Partial<Monitor> = {}): Monitor {
  return {
    id,
    kind: "stream",
    watchId: "w_btc_10_1h",
    grantKey,
    startedAt: T0,
    deadlineAt: T0 + 3_600_000,
    baseline: { btc: { price: 100, asOf: T0 } },
    samples: [],
    status: "pending",
    firedAt: null,
    consumed: false,
    result: null,
    ...extra,
  };
}

test("production pump skips legacy and labeled test monitors without consuming batch slots", async () => {
  production(false);
  const store = sharedMonitorStore();
  for (let i = 0; i < 50; i++) await store.create(fixtureMonitor("mon_legacy_" + i, "selftest:legacy" + i), false);
  await store.create(fixtureMonitor("mon_label", "0x" + "1".repeat(64), { test: true, settlement: "self-test" }), false);
  await store.create(fixtureMonitor("mon_testprefix", "test:legacy"), false);
  await store.create(fixtureMonitor("mon_real", "demo"), false);
  await store.create(fixtureMonitor("mon_hook", "selftest:hook", { kind: "hook", callbackUrl: "https://example.com/h", hookSecret: "fixture" }), false);
  await store.fire("mon_hook", T0 + 1000, T0 + 1000, { status: "fired" }, null);

  setClockForTests(() => T0 + 120_000);
  setInstrumentQuoteFetcherForTests(async (ids) =>
    ids.map((id) => ({ instrumentId: id, symbol: id, price: 115, asOf: T0 + 110_000, ok: true, stale: false, source: "yahoo-chart" as const, interval: "1m" as const })),
  );
  const hookBefore = await store.get("mon_hook");
  const r = await pump();
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.fired, 1);
  assert.equal(body.errors, 0);
  assert.equal((await store.get("mon_real"))!.status, "fired");
  assert.equal((await store.get("mon_legacy_0"))!.status, "pending");
  assert.equal((await store.get("mon_label"))!.status, "pending");
  assert.equal((await store.get("mon_testprefix"))!.status, "pending");
  assert.deepEqual(await store.get("mon_hook"), hookBefore);
  await flushFiredLogForTests();
  const rows = await getFiredLog()!.range(0, 10);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.test, undefined);
  assert.equal(marketCalls, 0);
  assert.deepEqual(commands, []);
});

test("preview pump labels every test fire, including legacy and labeled monitors", async () => {
  const store = sharedMonitorStore();
  await store.create(fixtureMonitor("mon_legacy", "selftest:legacy"), false);
  await store.create(fixtureMonitor("mon_label", "0x" + "2".repeat(64), { test: true, settlement: "self-test" }), false);
  await store.create(fixtureMonitor("mon_real", "demo"), false);
  setClockForTests(() => T0 + 120_000);
  setInstrumentQuoteFetcherForTests(async (ids) =>
    ids.map((id) => ({ instrumentId: id, symbol: id, price: 115, asOf: T0 + 110_000, ok: true, stale: false, source: "yahoo-chart" as const, interval: "1m" as const })),
  );
  const r = await pump();
  assert.equal(r.status, 200);
  await flushFiredLogForTests();
  const rows = await getFiredLog()!.range(0, 10);
  for (const id of ["mon_legacy", "mon_label", "mon_real"]) assert.equal((await store.get(id))!.status, "fired");
  assert.equal(rows.length, 3);
  assert.equal(rows.filter((x) => x.test === true && x.settlement === "self-test").length, 2);
  assert.equal(rows.filter((x) => x.test === undefined).length, 1);
});

async function snapshot(r: Response) {
  return { status: r.status, body: await r.text(), headers: [...r.headers.entries()].sort() };
}

test("inactive tokens respond exactly like a wrong bearer on every route", async () => {
  const cases: Record<string, string | undefined>[] = [
    { HARBINGER_TEST_TOKEN_REVOKED: "TRUE" },
    { HARBINGER_TEST_TOKEN_EXPIRES_AT: new Date(T0 - 1).toISOString() },
    { VERCEL_ENV: "production" },
    { HARBINGER_TEST_TOKEN: "short" },
    { CRON_SECRET: TOKEN },
  ];
  const routes: [string, (headers: Record<string, string>) => Promise<Response> | Response][] = [
    ["stream", (h) => stream(h)],
    ["sse", (h) => stream(h, "text/event-stream")],
    ["hook post", (h) => hooksPOST(new Request(BASE + "/v1/hooks", { method: "POST", headers: { ...h, "x-harbinger-watch": "w_btc_10_1h" }, body: JSON.stringify({ callbackUrl: "https://example.com/h" }) }))],
    ["hook get", (h) => hooksGET(new Request(BASE + "/v1/hooks", { headers: { ...h, "x-harbinger-watch": "w_btc_10_1h" } }))],
    ["patrol", (h) => patrolPOST(new Request(BASE + "/v1/patrol", { method: "POST", headers: h }))],
    ["agentmail", (h) => agentmailPOST(new Request(BASE + "/v1/agentmail", { method: "POST", headers: h, body: JSON.stringify({ action: "unknown" }) }))],
  ];
  for (const change of cases) {
    const savedEnv = { ...process.env };
    try {
      for (const [k, v] of Object.entries(change)) process.env[k] = v!;
      const actualToken = process.env.HARBINGER_TEST_TOKEN!;
      for (const [name, route] of routes) {
        const actual = await snapshot(await route(auth(actualToken)));
        const wrong = await snapshot(await route(auth("wrong-token-wrong-token-wrong-token")));
        assert.deepEqual(actual, wrong, name + " " + JSON.stringify(Object.keys(change)));
        assert.equal(actual.body.includes("test-token-"), false);
      }
      process.env.VERCEL_ENV = "preview";
      // Production-off is only inactive in production; make the preview token inactive for this route.
      if (change.VERCEL_ENV === "production") process.env.HARBINGER_TEST_TOKEN_REVOKED = "1";
      const a = await snapshot(await selftest.POST(new Request(BASE + "/v1/fired/selftest", { method: "POST", headers: auth(actualToken) })));
      const w = await snapshot(await selftest.POST(new Request(BASE + "/v1/fired/selftest", { method: "POST", headers: auth("wrong") })));
      assert.equal(a.status, 401);
      assert.deepEqual(a, w);
      assert.deepEqual(await testAuth(new Request(BASE, { headers: auth(actualToken) })), { kind: "none" });
    } finally {
      for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k];
      Object.assign(process.env, savedEnv);
    }
  }
  assert.deepEqual(await sharedMonitorStore().listPending(50), []);
});

test("SSE self-test events contain test labels in their data", async () => {
  const pending = await stream(auth(), "text/event-stream");
  assert.equal(pending.status, 200);
  assert.match(pending.headers.get("content-type") ?? "", /text\/event-stream/);
  const p = await pending.text();
  assert.match(p, /^event: pending\ndata: /);
  const data = JSON.parse(p.split("\n").find((l) => l.startsWith("data: "))!.slice(6));
  assert.equal(data.test, true);
  assert.equal(data.settlement, "self-test");
  assert.equal(pending.headers.get("x-harbinger-test"), "self-test");

  setClockForTests(() => T0 + 120_000);
  setInstrumentQuoteFetcherForTests(async (ids) =>
    ids.map((id) => ({ instrumentId: id, symbol: id, price: 115, asOf: T0 + 110_000, ok: true, stale: false, source: "yahoo-chart" as const, interval: "1m" as const })),
  );
  const ping = await (await stream({ ...auth(), "x-harbinger-monitor": data.monitorId }, "text/event-stream")).text();
  assert.match(ping, /^event: ping\n/);
  const fired = JSON.parse(ping.split("\n").find((l) => l.startsWith("data: "))!.slice(6));
  assert.equal(fired.test, true);
  assert.equal(fired.settlement, "self-test");

  const normal = await (await stream({ "x-harbinger-grant": "hp1.demo" }, "text/event-stream")).text();
  assert.equal(normal.includes('"settlement":"self-test"'), false);
});

test("CORS preflight allows the test token headers", async () => {
  const r = await hooksOPTIONS();
  assert.equal(r.status, 204);
  const allowed = (r.headers.get("access-control-allow-headers") ?? "").toLowerCase().split(",").map((s) => s.trim());
  assert.ok(allowed.includes("authorization"));
  assert.ok(allowed.includes("x-harbinger-test-user"));
});
