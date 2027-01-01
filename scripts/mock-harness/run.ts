/**
 * Crew mock-user test harness for Harbinger.
 *
 * Mock users call the normal route handlers in-process (no network listener),
 * with quotes and price series replaced by fixtures. Each request and outcome
 * is appended to an append-only survey (default /workspace/harbinger-tests/survey.jsonl).
 *
 *   HARBINGER_TEST_TOKEN=<secret> node --import tsx scripts/mock-harness/run.ts [--survey PATH] [--fired-out PATH]
 *
 * Refuses to run with production semantics. Never sends a payment or a real grant.
 */
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { performance } from "node:perf_hooks";
import { GET as streamGET } from "../../app/api/v1/stream/route";
import { GET as hooksGET, POST as hooksPOST } from "../../app/api/v1/hooks/route";
import { POST as patrolPOST } from "../../app/api/v1/patrol/route";
import { POST as pumpPOST } from "../../app/api/cron/notify-pump/route";
import { POST as agentmailPOST } from "../../app/api/v1/agentmail/route";
import { GET as firedGET } from "../../app/api/v1/fired/route";
import { WATCH_BOOK, INSTRUMENTS, watchBookById } from "../../lib/agency";
import { setClockForTests } from "../../lib/clock";
import { setInstrumentQuoteFetcherForTests, type InstrumentQuote } from "../../lib/live-quote";
import { resetSharedMonitorStore } from "../../lib/monitor-store";
import { decideTrigger } from "../../lib/trigger";
import { scoreSeries } from "../../lib/score";
import type { Series } from "../../lib/markets";
import {
  MemoryFiredLogStore,
  flushFiredLogForTests,
  makeFiredInput,
  resetFiredLogForTests,
  setFiredLogForTests,
  type FiredRecord,
} from "../../lib/fired-log";
import { resetTestRateForTests, testTokenState } from "../../lib/test-auth";
import { isProductionEnv } from "../../lib/env";

const BASE = "https://harbinger-harness.local";
const T0 = Date.parse("2026-10-10T15:00:00Z");
const MIN = 60_000;
const TOKEN = process.env.HARBINGER_TEST_TOKEN ?? "";

type Json = Record<string, unknown>;
type Outcome = { status: number; body: Json; headers: Record<string, string>; ms: number };

const args = process.argv.slice(2);
const argOf = (name: string, dflt: string) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1]! : dflt;
};
const SURVEY = argOf("--survey", "/workspace/harbinger-tests/survey.jsonl");
const FIRED_OUT = argOf("--fired-out", "/workspace/harbinger-tests/fired-log-export.json");

if (isProductionEnv()) {
  console.error("mock harness refuses to run with production semantics");
  process.exit(2);
}
if (TOKEN.length < 32) {
  console.error("set HARBINGER_TEST_TOKEN (at least 32 characters) for this run");
  process.exit(2);
}
for (const k of ["KV_REST_API_URL", "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"]) delete process.env[k];
process.env.GRANT_STORE = "memory";
process.env.CRON_SECRET = "harness-cron-secret-not-real";
process.env.FIRED_LOG_READ_TOKEN = "harness-fired-read-token-not-real-0001";

let now = T0;
let clock = () => now;
setClockForTests(() => clock());
Date.now = () => clock();

type QuoteMode = "normal" | "5xx" | "slow" | "empty" | "delisted" | "halted" | "gap";
let quoteMode: QuoteMode = "normal";
const prices: Record<string, { price: number; asOf: number }> = {};
function setPrice(id: string, price: number, asOf: number) {
  prices[id] = { price, asOf };
}
function resetQuotes() {
  quoteMode = "normal";
  for (const k of Object.keys(prices)) delete prices[k];
}
setInstrumentQuoteFetcherForTests(async (ids) => {
  if (quoteMode === "5xx") throw new Error("yahoo 503");
  if (quoteMode === "slow") await new Promise((r) => setTimeout(r, 1500));
  return ids.map((id): InstrumentQuote => {
    const base = { instrumentId: id, symbol: id, source: "yahoo-chart" as const, interval: "1m" as const };
    if (quoteMode === "empty" || quoteMode === "delisted") return { ...base, price: 0, asOf: 0, ok: false, stale: true, error: quoteMode };
    const p = prices[id] ?? { price: 100, asOf: clock() - 30_000 };
    const stale = quoteMode === "halted" || quoteMode === "gap" || clock() - p.asOf > 180_000;
    return { ...base, price: p.price, asOf: p.asOf, ok: true, stale };
  });
});

const firedStore = new MemoryFiredLogStore();
setFiredLogForTests(firedStore);

type SurveyRow = {
  at: string;
  run: string;
  scenario: string;
  category: string;
  user: string;
  request: { method: string; path: string; note?: string };
  expected: unknown;
  actual: unknown;
  latencyMs: number;
  pass: boolean;
  firedSeqs?: number[];
};
const RUN = new Date().toISOString();
const rows: SurveyRow[] = [];
mkdirSync(dirname(SURVEY), { recursive: true });

function record(row: Omit<SurveyRow, "at" | "run">) {
  const full = { at: new Date().toISOString(), run: RUN, ...row };
  rows.push(full);
  appendFileSync(SURVEY, JSON.stringify(full) + "\n", { flag: "a" });
}

function redact(v: unknown): unknown {
  const s = JSON.stringify(v ?? null);
  const clean = TOKEN ? s.split(TOKEN).join("[test-token]") : s;
  return JSON.parse(clean.replace(/"hookSecret":"[^"]*"/g, '"hookSecret":"[redacted]"'));
}

async function call(
  handler: (r: Request) => Promise<Response> | Response,
  method: string,
  path: string,
  opts: { user?: string; token?: string | null; headers?: Record<string, string>; body?: string } = {},
): Promise<Outcome> {
  const headers: Record<string, string> = { accept: "application/json", ...(opts.headers ?? {}) };
  const tok = opts.token === undefined ? TOKEN : opts.token;
  if (tok) headers.authorization = "Bearer " + tok;
  if (opts.user) headers["x-harbinger-test-user"] = opts.user;
  const t = performance.now();
  const res = await handler(new Request(BASE + path, { method, headers, ...(opts.body !== undefined ? { body: opts.body } : {}) }));
  const text = await res.text();
  const ms = Math.round((performance.now() - t) * 100) / 100;
  let body: Json = {};
  try {
    body = JSON.parse(text) as Json;
  } catch {
    body = { raw: text.slice(0, 200) };
  }
  const h: Record<string, string> = {};
  res.headers.forEach((v, k) => (h[k] = v));
  return { status: res.status, body, headers: h, ms };
}

const W = (id: string) => ({ "x-harbinger-watch": id });
const mon = (id: unknown) => ({ "x-harbinger-monitor": String(id) });

async function firedRecords(): Promise<FiredRecord[]> {
  await flushFiredLogForTests();
  const r = await call(firedGET, "GET", "/v1/fired?limit=200", { token: process.env.FIRED_LOG_READ_TOKEN });
  return ((r.body.records as FiredRecord[]) ?? []);
}

function resetState() {
  resetSharedMonitorStore();
  resetTestRateForTests();
  resetQuotes();
  now = T0;
  clock = () => now;
}

type Scenario = { id: string; category: string; run: () => Promise<void> };
const scenarios: Scenario[] = [];
const scenario = (id: string, category: string, run: () => Promise<void>) => scenarios.push({ id, category, run });

function judge(
  id: string,
  category: string,
  user: string,
  request: SurveyRow["request"],
  expected: unknown,
  actual: unknown,
  latencyMs: number,
  pass: boolean,
  firedSeqs?: number[],
) {
  record({ scenario: id, category, user, request, expected: redact(expected), actual: redact(actual), latencyMs, pass, ...(firedSeqs ? { firedSeqs } : {}) });
}

const brief = (o: Outcome) => ({ status: o.status, bodyStatus: o.body.status ?? o.body.error ?? null, forbidden: o.headers["x-harbinger-forbidden"] ?? null, test: o.body.test ?? null, settlement: o.body.settlement ?? null });

/** Open a stream monitor as a mock user, move the price, poll, and return the poll outcome. */
async function streamFire(user: string, watchId: string, legs: Record<string, number>, move: Record<string, number>) {
  for (const [id, p] of Object.entries(legs)) setPrice(id, p, now - 30_000);
  const opened = await call(streamGET, "GET", "/v1/stream", { user, headers: W(watchId) });
  now += 2 * MIN;
  for (const [id, p] of Object.entries(move)) setPrice(id, p, now - 10_000);
  const polled = await call(streamGET, "GET", "/v1/stream", { user, headers: { ...W(watchId), ...mon(opened.body.monitorId) } });
  return { opened, polled };
}

// ---------- token and access ----------
scenario("token-valid-opens-monitor", "token", async () => {
  resetState();
  setPrice("btc", 100, now - 30_000);
  const o = await call(streamGET, "GET", "/v1/stream", { user: "alice", headers: W("w_btc_10_1h") });
  judge("token-valid-opens-monitor", "token", "alice", { method: "GET", path: "/v1/stream" }, { status: 202, test: true, settlement: "self-test" }, brief(o), o.ms, o.status === 202 && o.body.test === true && o.body.settlement === "self-test");
});

scenario("token-wrong-is-not-a-grant", "token", async () => {
  resetState();
  const o = await call(streamGET, "GET", "/v1/stream", { token: "wrong-token-wrong-token-wrong-token", headers: W("w_btc_10_1h") });
  judge("token-wrong-is-not-a-grant", "token", "mallory", { method: "GET", path: "/v1/stream" }, { status: 403 }, brief(o), o.ms, o.status === 403 && o.body.test === undefined);
});

scenario("token-never-echoed", "token", async () => {
  resetState();
  setPrice("btc", 100, now - 30_000);
  const o = await call(streamGET, "GET", "/v1/stream", { user: "alice", headers: W("w_btc_10_1h") });
  const leaked = JSON.stringify(o.body).includes(TOKEN) || JSON.stringify(o.headers).includes(TOKEN);
  judge("token-never-echoed", "token", "alice", { method: "GET", path: "/v1/stream" }, { leaked: false }, { leaked }, o.ms, !leaked);
});

scenario("token-revoked", "token", async () => {
  resetState();
  process.env.HARBINGER_TEST_TOKEN_REVOKED = "true";
  const o = await call(streamGET, "GET", "/v1/stream", { user: "alice", headers: W("w_btc_10_1h") });
  delete process.env.HARBINGER_TEST_TOKEN_REVOKED;
  judge("token-revoked", "token", "alice", { method: "GET", path: "/v1/stream" }, { status: 403, forbidden: "grant-required" }, brief(o), o.ms, o.status === 403 && o.body.forbidden === "grant-required");
});

scenario("token-expired", "token", async () => {
  resetState();
  process.env.HARBINGER_TEST_TOKEN_EXPIRES_AT = new Date(T0 - 1000).toISOString();
  const o = await call(streamGET, "GET", "/v1/stream", { user: "alice", headers: W("w_btc_10_1h") });
  delete process.env.HARBINGER_TEST_TOKEN_EXPIRES_AT;
  judge("token-expired", "token", "alice", { method: "GET", path: "/v1/stream" }, { status: 403, forbidden: "grant-required" }, brief(o), o.ms, o.status === 403 && o.body.forbidden === "grant-required");
});

scenario("token-replay-same-user-resumes", "replay", async () => {
  resetState();
  setPrice("btc", 100, now - 30_000);
  const a = await call(streamGET, "GET", "/v1/stream", { user: "alice", headers: W("w_btc_10_1h") });
  const b = await call(streamGET, "GET", "/v1/stream", { user: "alice", headers: W("w_btc_10_1h") });
  const same = a.body.monitorId === b.body.monitorId;
  judge("token-replay-same-user-resumes", "replay", "alice", { method: "GET", path: "/v1/stream", note: "same test token twice" }, { sameMonitor: true }, { sameMonitor: same, a: brief(a), b: brief(b) }, a.ms + b.ms, same);
});

scenario("token-production-off-by-default", "token", async () => {
  const s = testTokenState({ HARBINGER_TEST_TOKEN: TOKEN, VERCEL_ENV: "production" }, T0);
  judge("token-production-off-by-default", "token", "crew", { method: "-", path: "-", note: "testTokenState production" }, { active: false, reason: "prod-off" }, s, 0, !s.active && s.reason === "prod-off");
});

scenario("token-production-needs-expiry", "token", async () => {
  const s = testTokenState({ HARBINGER_TEST_TOKEN: TOKEN, VERCEL_ENV: "production", HARBINGER_TEST_TOKEN_PROD_ENABLED: "true" }, T0);
  judge("token-production-needs-expiry", "token", "crew", { method: "-", path: "-", note: "prod enabled without expiry" }, { active: false, reason: "prod-expiry-required" }, s, 0, !s.active && s.reason === "prod-expiry-required");
});

scenario("token-cannot-reuse-cron-secret", "token", async () => {
  const s = testTokenState({ HARBINGER_TEST_TOKEN: TOKEN, CRON_SECRET: TOKEN, VERCEL_ENV: "preview" }, T0);
  judge("token-cannot-reuse-cron-secret", "token", "crew", { method: "-", path: "-" }, { active: false, reason: "not-separate" }, s, 0, !s.active && s.reason === "not-separate");
});

scenario("test-user-invalid", "token", async () => {
  resetState();
  const o = await call(streamGET, "GET", "/v1/stream", { user: "../../etc", headers: W("w_btc_10_1h") });
  judge("test-user-invalid", "token", "../../etc", { method: "GET", path: "/v1/stream" }, { status: 403 }, brief(o), o.ms, o.status === 403);
});

// ---------- malformed and oversized ----------
scenario("malformed-watch-id", "malformed", async () => {
  resetState();
  const o = await call(streamGET, "GET", "/v1/stream", { user: "bob", headers: W("w_does_not_exist") });
  judge("malformed-watch-id", "malformed", "bob", { method: "GET", path: "/v1/stream" }, { status: 400 }, brief(o), o.ms, o.status === 400);
});

scenario("missing-watch-id", "malformed", async () => {
  resetState();
  const o = await call(streamGET, "GET", "/v1/stream", { user: "bob" });
  judge("missing-watch-id", "malformed", "bob", { method: "GET", path: "/v1/stream" }, { status: 400 }, brief(o), o.ms, o.status === 400);
});

scenario("malformed-monitor-id", "malformed", async () => {
  resetState();
  const o = await call(streamGET, "GET", "/v1/stream", { user: "bob", headers: { ...W("w_btc_10_1h"), ...mon("mon_zzz") } });
  judge("malformed-monitor-id", "malformed", "bob", { method: "GET", path: "/v1/stream" }, { status: 404 }, brief(o), o.ms, o.status === 404);
});

scenario("hook-malformed-json", "malformed", async () => {
  resetState();
  const o = await call(hooksPOST, "POST", "/v1/hooks", { user: "bob", headers: { ...W("w_btc_10_1h"), "content-type": "application/json" }, body: "{not json" });
  judge("hook-malformed-json", "malformed", "bob", { method: "POST", path: "/v1/hooks" }, { status: 400, noCrash: true }, brief(o), o.ms, o.status === 400);
});

scenario("hook-oversized-body", "oversized", async () => {
  resetState();
  setPrice("btc", 100, now - 30_000);
  const big = JSON.stringify({ callbackUrl: "https://example.com/h", pad: "x".repeat(2_000_000) });
  const o = await call(hooksPOST, "POST", "/v1/hooks", { user: "bob", headers: { ...W("w_btc_10_1h"), "content-type": "application/json" }, body: big });
  judge("hook-oversized-body", "oversized", "bob", { method: "POST", path: "/v1/hooks", note: "2 MB body" }, { status: "400 or 413" }, brief(o), o.ms, o.status === 400 || o.status === 413);
});

scenario("oversized-watch-header", "oversized", async () => {
  resetState();
  const o = await call(streamGET, "GET", "/v1/stream", { user: "bob", headers: W("w_" + "a".repeat(10_000)) });
  judge("oversized-watch-header", "oversized", "bob", { method: "GET", path: "/v1/stream", note: "10k char watch id" }, { status: 400 }, brief(o), o.ms, o.status === 400);
});

// ---------- unicode ----------
for (const [id, sym] of [["unicode-watch-emoji", "w_btc_🚀"], ["unicode-watch-rtl", "w_btc_\u202e10"], ["unicode-watch-fullwidth", "ｗ＿ｂｔｃ"], ["unicode-watch-zwsp", "w_btc_10_1h\u200b"]] as const) {
  scenario(id, "unicode", async () => {
    resetState();
    const o = await call(streamGET, "GET", "/v1/stream", { user: "carol", headers: { "x-harbinger-watch": encodeURI(sym) } });
    judge(id, "unicode", "carol", { method: "GET", path: "/v1/stream", note: sym }, { status: 400 }, brief(o), o.ms, o.status === 400);
  });
}

scenario("unicode-symbol-filter-on-fired-log", "unicode", async () => {
  const o = await call(firedGET, "GET", "/v1/fired?symbol=" + encodeURIComponent("🚀"), { token: process.env.FIRED_LOG_READ_TOKEN });
  judge("unicode-symbol-filter-on-fired-log", "unicode", "crew", { method: "GET", path: "/v1/fired?symbol=🚀" }, { status: 400 }, brief(o), o.ms, o.status === 400);
});

// ---------- injection ----------
for (const [id, payload] of [
  ["injection-sql-watch", "w_btc_10_1h' OR '1'='1"],
  ["injection-nosql-watch", '{"$ne":null}'],
  ["injection-path-watch", "../../v1/fired"],
  ["injection-proto-hook", "__proto__"],
] as const) {
  scenario(id, "injection", async () => {
    resetState();
    const o = await call(streamGET, "GET", "/v1/stream", { user: "dave", headers: { "x-harbinger-watch": encodeURI(payload) } });
    judge(id, "injection", "dave", { method: "GET", path: "/v1/stream", note: payload }, { status: 400 }, brief(o), o.ms, o.status === 400);
  });
}

scenario("injection-hook-callback-script", "injection", async () => {
  resetState();
  const o = await call(hooksPOST, "POST", "/v1/hooks", { user: "dave", headers: { ...W("w_btc_10_1h"), "content-type": "application/json" }, body: JSON.stringify({ callbackUrl: "javascript:alert(1)" }) });
  judge("injection-hook-callback-script", "injection", "dave", { method: "POST", path: "/v1/hooks" }, { status: 400 }, brief(o), o.ms, o.status === 400);
});

scenario("injection-hook-callback-loopback", "injection", async () => {
  resetState();
  const o = await call(hooksPOST, "POST", "/v1/hooks", { user: "dave", headers: { ...W("w_btc_10_1h"), "content-type": "application/json" }, body: JSON.stringify({ callbackUrl: "https://127.0.0.1/x" }) });
  judge("injection-hook-callback-loopback", "injection", "dave", { method: "POST", path: "/v1/hooks" }, { status: 400 }, brief(o), o.ms, o.status === 400);
});

scenario("injection-fired-query-param", "injection", async () => {
  const o = await call(firedGET, "GET", "/v1/fired?watchId=" + encodeURIComponent("w_btc'; DROP TABLE x;--"), { token: process.env.FIRED_LOG_READ_TOKEN });
  judge("injection-fired-query-param", "injection", "crew", { method: "GET", path: "/v1/fired?watchId=..." }, { status: 400 }, brief(o), o.ms, o.status === 400);
});

// ---------- timezone / DST ----------
for (const [id, q] of [
  ["tz-offset-since-rejected", "since=2026-11-01T01:30:00-05:00"],
  ["tz-no-zone-since-rejected", "since=2026-11-01T01:30:00"],
  ["tz-dst-nonexistent-rejected", "since=2026-03-08T02:30:00"],
  ["tz-lowercase-z-rejected", "since=2026-11-01T06:30:00z"],
] as const) {
  scenario(id, "tz-dst", async () => {
    const o = await call(firedGET, "GET", "/v1/fired?" + q, { token: process.env.FIRED_LOG_READ_TOKEN });
    judge(id, "tz-dst", "crew", { method: "GET", path: "/v1/fired?" + q }, { status: 400 }, brief(o), o.ms, o.status === 400);
  });
}

scenario("dst-fallback-repeated-hour-utc", "tz-dst", async () => {
  // US DST ends 2026-11-01: 01:30 local happens twice (05:30Z and 06:30Z). UTC ordering must keep them distinct.
  await firedStore.append([
    makeFiredInput("w_btc_10_1h", Date.parse("2026-11-01T05:30:00Z"), ["btc"], "notify"),
    makeFiredInput("w_btc_10_1h", Date.parse("2026-11-01T06:30:00Z"), ["btc"], "notify"),
  ]);
  const a = await call(firedGET, "GET", "/v1/fired?since=2026-11-01T05:00:00Z&until=2026-11-01T06:00:00Z", { token: process.env.FIRED_LOG_READ_TOKEN });
  const b = await call(firedGET, "GET", "/v1/fired?since=2026-11-01T06:00:00Z&until=2026-11-01T07:00:00Z", { token: process.env.FIRED_LOG_READ_TOKEN });
  const na = (a.body.records as unknown[]).length;
  const nb = (b.body.records as unknown[]).length;
  judge("dst-fallback-repeated-hour-utc", "tz-dst", "crew", { method: "GET", path: "/v1/fired?since=..&until=.." }, { firstHour: 1, secondHour: 1 }, { firstHour: na, secondHour: nb }, a.ms + b.ms, na === 1 && nb === 1);
});

// ---------- clock skew ----------
scenario("clock-skew-future-quote-cannot-fire", "clock-skew", async () => {
  resetState();
  setPrice("btc", 100, now - 30_000);
  const opened = await call(streamGET, "GET", "/v1/stream", { user: "erin", headers: W("w_btc_10_1h") });
  now += MIN;
  setPrice("btc", 150, now + 10 * MIN);
  const polled = await call(streamGET, "GET", "/v1/stream", { user: "erin", headers: { ...W("w_btc_10_1h"), ...mon(opened.body.monitorId) } });
  judge("clock-skew-future-quote-cannot-fire", "clock-skew", "erin", { method: "GET", path: "/v1/stream", note: "quote 10 min ahead" }, { bodyStatus: "pending" }, brief(polled), polled.ms, polled.body.status === "pending");
});

scenario("clock-skew-quote-before-start-cannot-fire", "clock-skew", async () => {
  resetState();
  setPrice("btc", 100, now - 30_000);
  const opened = await call(streamGET, "GET", "/v1/stream", { user: "erin", headers: W("w_btc_10_1h") });
  now += MIN;
  setPrice("btc", 150, T0 - 5_000);
  const polled = await call(streamGET, "GET", "/v1/stream", { user: "erin", headers: { ...W("w_btc_10_1h"), ...mon(opened.body.monitorId) } });
  judge("clock-skew-quote-before-start-cannot-fire", "clock-skew", "erin", { method: "GET", path: "/v1/stream" }, { bodyStatus: "pending" }, brief(polled), polled.ms, polled.body.status === "pending");
});

scenario("clock-goes-backwards-mid-monitor", "clock-skew", async () => {
  resetState();
  setPrice("btc", 100, now - 30_000);
  const opened = await call(streamGET, "GET", "/v1/stream", { user: "erin", headers: W("w_btc_10_1h") });
  now -= 5 * MIN;
  const polled = await call(streamGET, "GET", "/v1/stream", { user: "erin", headers: { ...W("w_btc_10_1h"), ...mon(opened.body.monitorId) } });
  judge("clock-goes-backwards-mid-monitor", "clock-skew", "erin", { method: "GET", path: "/v1/stream", note: "clock moved back 5 min" }, { noCrash: true, bodyStatus: "pending" }, brief(polled), polled.ms, polled.status < 500 && polled.body.status === "pending");
});

// ---------- sources ----------
for (const [id, mode, category] of [
  ["source-5xx-on-open", "5xx", "source-outage"],
  ["source-empty-data-on-open", "empty", "empty-data"],
  ["source-delisted-ticker", "delisted", "delisted-renamed"],
  ["source-halted-market-stale", "halted", "halted"],
  ["source-weekend-holiday-gap", "gap", "weekend-holiday"],
] as const) {
  scenario(id, category, async () => {
    resetState();
    quoteMode = mode;
    const o = await call(streamGET, "GET", "/v1/stream", { user: "frank", headers: W("w_btc_10_1h") });
    judge(id, category, "frank", { method: "GET", path: "/v1/stream", note: "quote mode " + mode }, { status: "503 (no monitor without a baseline)" }, brief(o), o.ms, o.status === 503);
  });
}

scenario("source-slow-open-completes", "slow-source", async () => {
  resetState();
  quoteMode = "slow";
  const o = await call(streamGET, "GET", "/v1/stream", { user: "frank", headers: W("w_btc_10_1h") });
  judge("source-slow-open-completes", "slow-source", "frank", { method: "GET", path: "/v1/stream", note: "1.5 s quote delay" }, { status: 202 }, brief(o), o.ms, o.status === 202);
});

scenario("source-5xx-mid-monitor-stays-pending", "source-outage", async () => {
  resetState();
  setPrice("btc", 100, now - 30_000);
  const opened = await call(streamGET, "GET", "/v1/stream", { user: "frank", headers: W("w_btc_10_1h") });
  now += MIN;
  quoteMode = "5xx";
  const polled = await call(streamGET, "GET", "/v1/stream", { user: "frank", headers: { ...W("w_btc_10_1h"), ...mon(opened.body.monitorId) } });
  judge("source-5xx-mid-monitor-stays-pending", "source-outage", "frank", { method: "GET", path: "/v1/stream" }, { bodyStatus: "pending" }, brief(polled), polled.ms, polled.body.status === "pending");
});

scenario("renamed-ticker-unknown-watch", "delisted-renamed", async () => {
  resetState();
  const o = await call(streamGET, "GET", "/v1/stream", { user: "frank", headers: W("w_fb_8_1d") });
  judge("renamed-ticker-unknown-watch", "delisted-renamed", "frank", { method: "GET", path: "/v1/stream", note: "FB renamed META; no such watch" }, { status: 400 }, brief(o), o.ms, o.status === 400);
});

scenario("halted-market-stale-quote-cannot-fire", "halted", async () => {
  resetState();
  setPrice("btc", 100, now - 30_000);
  const opened = await call(streamGET, "GET", "/v1/stream", { user: "frank", headers: W("w_btc_10_1h") });
  now += 2 * MIN;
  setPrice("btc", 150, now - 10_000);
  quoteMode = "halted";
  const polled = await call(streamGET, "GET", "/v1/stream", { user: "frank", headers: { ...W("w_btc_10_1h"), ...mon(opened.body.monitorId) } });
  judge("halted-market-stale-quote-cannot-fire", "halted", "frank", { method: "GET", path: "/v1/stream" }, { bodyStatus: "pending" }, brief(polled), polled.ms, polled.body.status === "pending");
});

// ---------- concurrency ----------
scenario("concurrent-polls-fire-once", "concurrency", async () => {
  resetState();
  const before = (await firedRecords()).length;
  setPrice("btc", 100, now - 30_000);
  const opened = await call(streamGET, "GET", "/v1/stream", { user: "gina", headers: W("w_btc_10_1h") });
  now += 2 * MIN;
  setPrice("btc", 115, now - 10_000);
  const t = performance.now();
  const polls = await Promise.all([1, 2, 3, 4].map(() => call(streamGET, "GET", "/v1/stream", { user: "gina", headers: { ...W("w_btc_10_1h"), ...mon(opened.body.monitorId) } })));
  const after = await firedRecords();
  const added = after.slice(before);
  const fired = polls.filter((p) => p.body.status === "fired").length;
  judge("concurrent-polls-fire-once", "concurrency", "gina", { method: "GET", path: "/v1/stream", note: "4 parallel polls" }, { firedLogRecordsAdded: 1 }, { firedResponses: fired, firedLogRecordsAdded: added.length }, Math.round(performance.now() - t), added.length === 1, added.map((r) => r.seq));
});

scenario("concurrent-mock-users-isolated", "concurrency", async () => {
  resetState();
  setPrice("eth", 100, now - 30_000);
  const [a, b] = await Promise.all([
    call(streamGET, "GET", "/v1/stream", { user: "hank", headers: W("w_eth_10_1h") }),
    call(streamGET, "GET", "/v1/stream", { user: "iris", headers: W("w_eth_10_1h") }),
  ]);
  const distinct = a.body.monitorId !== b.body.monitorId;
  judge("concurrent-mock-users-isolated", "concurrency", "hank+iris", { method: "GET", path: "/v1/stream", note: "two mock users, same watch" }, { distinctMonitors: true }, { distinctMonitors: distinct }, Math.max(a.ms, b.ms), distinct);
});

scenario("cross-user-monitor-read-denied", "concurrency", async () => {
  resetState();
  setPrice("eth", 100, now - 30_000);
  const a = await call(streamGET, "GET", "/v1/stream", { user: "hank", headers: W("w_eth_10_1h") });
  const b = await call(streamGET, "GET", "/v1/stream", { user: "iris", headers: { ...W("w_eth_10_1h"), ...mon(a.body.monitorId) } });
  judge("cross-user-monitor-read-denied", "concurrency", "iris", { method: "GET", path: "/v1/stream", note: "reads hank's monitor id" }, { status: 404 }, brief(b), b.ms, b.status === 404);
});

// ---------- rate flood ----------
scenario("test-token-rate-limit", "rate-flood", async () => {
  resetState();
  const statuses: Record<number, number> = {};
  const t = performance.now();
  for (let i = 0; i < 130; i++) {
    const o = await call(streamGET, "GET", "/v1/stream", { user: "flood", headers: W("w_btc_10_1h") });
    statuses[o.status] = (statuses[o.status] ?? 0) + 1;
  }
  // Use stream so the test gate runs.
  judge("test-token-rate-limit", "rate-flood", "flood", { method: "GET", path: "/v1/stream", note: "130 requests in one minute (in-process)" }, { limited429After: 120 }, { statuses }, Math.round(performance.now() - t), (statuses[429] ?? 0) > 0);
});

// ---------- notify flows that should fire and log ----------
scenario("self-test-stream-fire-logged", "notify-fire", async () => {
  resetState();
  const before = (await firedRecords()).length;
  const { opened, polled } = await streamFire("judy", "w_btc_10_1h", { btc: 100 }, { btc: 112 });
  const after = await firedRecords();
  const added = after.slice(before);
  judge("self-test-stream-fire-logged", "notify-fire", "judy", { method: "GET", path: "/v1/stream" }, { bodyStatus: "fired", firedLogRecordsAdded: 1, settlement: "self-test" }, { opened: brief(opened), polled: brief(polled), firedLogRecordsAdded: added.length, records: added }, polled.ms, polled.body.status === "fired" && added.length === 1 && polled.body.settlement === "self-test", added.map((r) => r.seq));
});

scenario("self-test-multileg-all-fire-logged", "notify-fire", async () => {
  resetState();
  const before = (await firedRecords()).length;
  const { polled } = await streamFire("ken", "w_eth_btc_join", { eth: 100, btc: 100 }, { eth: 106, btc: 106 });
  const added = (await firedRecords()).slice(before);
  judge("self-test-multileg-all-fire-logged", "notify-fire", "ken", { method: "GET", path: "/v1/stream" }, { bodyStatus: "fired", symbols: ["ETH-USD", "BTC-USD"] }, { polled: brief(polled), records: added }, polled.ms, polled.body.status === "fired" && added.length === 1 && added[0]!.symbols.length === 2, added.map((r) => r.seq));
});

scenario("self-test-hook-fire-no-outbound", "notify-fire", async () => {
  resetState();
  const before = (await firedRecords()).length;
  setPrice("btc", 100, now - 30_000);
  const opened = await call(hooksPOST, "POST", "/v1/hooks", { user: "lena", headers: { ...W("w_btc_10_1h"), "content-type": "application/json" }, body: JSON.stringify({ callbackUrl: "https://example.com/mock-user-callback" }) });
  now += 2 * MIN;
  setPrice("btc", 120, now - 10_000);
  let outbound = 0;
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).startsWith("https://example.com/")) {
      outbound += 1;
      return new Response("ok");
    }
    return inner(input, init);
  }) as typeof fetch;
  const pump = await call(pumpPOST, "POST", "/api/cron/notify-pump", { token: process.env.CRON_SECRET });
  globalThis.fetch = inner;
  const polled = await call(hooksGET, "GET", "/v1/hooks", { user: "lena", headers: W("w_btc_10_1h") });
  const added = (await firedRecords()).slice(before);
  judge("self-test-hook-fire-no-outbound", "notify-fire", "lena", { method: "POST", path: "/v1/hooks + cron pump" }, { fired: true, outboundCalls: 0, firedLogRecordsAdded: 1 }, { opened: brief(opened), pump: pump.body, polled: brief(polled), outboundCalls: outbound, records: added }, pump.ms, outbound === 0 && added.length === 1, added.map((r) => r.seq));
});

scenario("self-test-patrol-logged", "patrol", async () => {
  resetState();
  const before = (await firedRecords()).length;
  const o = await call(patrolPOST, "POST", "/v1/patrol", { user: "mike" });
  const added = (await firedRecords()).slice(before);
  const fired = Number(o.body.fired ?? -1);
  judge("self-test-patrol-logged", "patrol", "mike", { method: "POST", path: "/v1/patrol", note: "live Yahoo hourly bars; fires depend on the live market" }, { status: 200, firedLogRecordsAdded: "equals fired count", settlement: "self-test" }, { ...brief(o), fired, firedLogRecordsAdded: added.length }, o.ms, o.status === 200 && added.length === fired && o.body.settlement === "self-test", added.map((r) => r.seq));
});

scenario("agentmail-send-paused", "notify-fire", async () => {
  resetState();
  const o = await call(agentmailPOST, "POST", "/v1/rails/agentmail", { user: "mike", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "send", watchId: "w_btc_10_1h" }) });
  judge("agentmail-send-paused", "notify-fire", "mike", { method: "POST", path: "/v1/rails/agentmail" }, { status: 503 }, brief(o), o.ms, o.status === 503);
});

// ---------- future-outcome simulation ----------
type Sim = { id: string; watchId: string; series: Record<string, number[]>; expectFireAtStep: number | null };
const flat = (n: number, v = 100) => Array.from({ length: n }, () => v);
const sims: Sim[] = [
  { id: "sim-gap-up", watchId: "w_btc_10_1h", series: { btc: [100, 100, 112, 113] }, expectFireAtStep: 2 },
  { id: "sim-gap-down", watchId: "w_btc_10_1h", series: { btc: [100, 99, 88, 87] }, expectFireAtStep: 2 },
  { id: "sim-flash-crash-recover", watchId: "w_eth_10_1h", series: { eth: [100, 85, 99, 100] }, expectFireAtStep: 1 },
  { id: "sim-slow-drift-no-fire", watchId: "w_btc_5_1h", series: { btc: [100, 101, 102, 103, 104] }, expectFireAtStep: null },
  { id: "sim-slow-drift-crosses", watchId: "w_btc_5_1h", series: { btc: [100, 101, 102.5, 104, 105.5] }, expectFireAtStep: 4 },
  { id: "sim-news-spike", watchId: "w_tsla_8_1d", series: { tsla: [100, 100.5, 109, 108] }, expectFireAtStep: 2 },
  { id: "sim-join-one-leg-only", watchId: "w_eth_btc_join", series: { eth: [100, 107, 107], btc: [100, 101, 102] }, expectFireAtStep: null },
  { id: "sim-join-both-legs", watchId: "w_eth_btc_join", series: { eth: [100, 107, 107], btc: [100, 101, 106] }, expectFireAtStep: 2 },
  { id: "sim-threshold-exact", watchId: "w_btc_10_1h", series: { btc: [100, 110] }, expectFireAtStep: 1 },
  { id: "sim-threshold-just-under", watchId: "w_btc_10_1h", series: { btc: [100, 109.99] }, expectFireAtStep: null },
];

async function simulate(sim: Sim) {
  resetState();
  const before = (await firedRecords()).length;
  const book = watchBookById(sim.watchId)!;
  const ids = book.legs.map((l) => l.instrumentId);
  for (const id of ids) setPrice(id, sim.series[id]![0]!, now - 30_000);
  const user = "sim-" + sim.id.replace(/[^a-z0-9-]/g, "");
  const opened = await call(streamGET, "GET", "/v1/stream", { user, headers: W(sim.watchId) });
  let firedStep: number | null = null;
  let last: Outcome = opened;
  const steps = Math.max(...ids.map((id) => sim.series[id]!.length));
  const samples: { at: number; prices: Record<string, number> }[] = [];
  const baseline = Object.fromEntries(ids.map((id) => [id, { price: sim.series[id]![0]!, asOf: T0 - 30_000 }]));
  let pureFireStep: number | null = null;
  for (let s = 1; s < steps; s++) {
    now += MIN;
    for (const id of ids) setPrice(id, sim.series[id]![Math.min(s, sim.series[id]!.length - 1)]!, now - 5_000);
    samples.push({ at: now - 5_000, prices: Object.fromEntries(ids.map((id) => [id, sim.series[id]![Math.min(s, sim.series[id]!.length - 1)]!])) });
    if (pureFireStep === null) {
      const d = decideTrigger({
        logic: book.logic,
        legs: book.legs.map((l) => ({ id: l.id, instrumentId: l.instrumentId, event: l.event, direction: l.direction, thresholdPct: l.thresholdPct })),
        baseline,
        samples: samples.slice(0, -1),
        quotes: ids.map((id) => ({ instrumentId: id, price: prices[id]!.price, asOf: prices[id]!.asOf, ok: true, stale: false })),
        startedAt: T0,
        deadlineAt: T0 + book.windowMinutes * MIN,
        now,
      });
      if (d.action === "fire") pureFireStep = s;
    }
    last = await call(streamGET, "GET", "/v1/stream", { user, headers: { ...W(sim.watchId), ...mon(opened.body.monitorId) } });
    if (last.body.status === "fired") {
      firedStep = s;
      break;
    }
  }
  const added = (await firedRecords()).slice(before);
  const logged = added.length === (firedStep === null ? 0 : 1);
  const pass = firedStep === sim.expectFireAtStep && pureFireStep === sim.expectFireAtStep && logged;
  judge(sim.id, "simulation", user, { method: "GET", path: "/v1/stream", note: JSON.stringify(sim.series) }, { fireAtStep: sim.expectFireAtStep, firedLogRecordsAdded: sim.expectFireAtStep === null ? 0 : 1 }, { apiFireAtStep: firedStep, pureTriggerFireAtStep: pureFireStep, firedLogRecordsAdded: added.length, records: added, lastStatus: last.body.status }, last.ms, pass, added.map((r) => r.seq));
}

// Patrol-side simulation with synthetic hourly bars.
function bars(closes: number[], endMs: number) {
  return closes.map((close, i) => ({ t: endMs - (closes.length - 1 - i) * 60 * MIN, close }));
}
scenario("sim-patrol-synthetic-series", "simulation", async () => {
  const end = T0;
  const series: Series[] = INSTRUMENTS.map((inst) => {
    const closes = flat(30);
    if (inst.id === "btc") closes[closes.length - 1] = 112;
    if (inst.id === "eth") closes[closes.length - 1] = 70;
    return { symbol: inst.symbol, last: closes.at(-1)!, bars1h: bars(closes, end), ok: true };
  });
  const scored = scoreSeries(series, new Date(end).toISOString());
  const fired = scored.watches.filter((w) => w.fired).map((w) => w.id);
  const empty = scoreSeries(INSTRUMENTS.map((i) => ({ symbol: i.symbol, last: 0, bars1h: [], ok: false, error: "empty" })), new Date(end).toISOString());
  judge("sim-patrol-synthetic-series", "simulation", "sim-patrol", { method: "-", path: "scoreSeries", note: "btc +12% hour, eth -30% hour" }, { btcWatchesFired: true, ethWatchesFired: true, emptyDataFired: 0 }, { fired, emptyDataFired: empty.firedCount }, 0, fired.includes("w_btc_10_1h") && fired.includes("w_eth_10_1h") && empty.firedCount === 0);
});

async function main() {
  for (const s of scenarios) {
    try {
      await s.run();
    } catch (e) {
      judge(s.id, s.category, "harness", { method: "-", path: "-" }, "no exception", { exception: e instanceof Error ? e.message : String(e) }, 0, false);
    }
  }
  for (const sim of sims) {
    try {
      await simulate(sim);
    } catch (e) {
      judge(sim.id, "simulation", "harness", { method: "-", path: "-" }, "no exception", { exception: e instanceof Error ? e.message : String(e) }, 0, false);
    }
  }
  await flushFiredLogForTests();
  const all = await firedStore.range(0, (await firedStore.length()) - 1);
  if (!existsSync(FIRED_OUT)) writeFileSync(FIRED_OUT, JSON.stringify(all, null, 2) + "\n", { flag: "wx" });
  const byCat: Record<string, { pass: number; fail: number }> = {};
  for (const r of rows) {
    byCat[r.category] ??= { pass: 0, fail: 0 };
    byCat[r.category]![r.pass ? "pass" : "fail"] += 1;
  }
  const failed = rows.filter((r) => !r.pass).map((r) => r.scenario);
  console.log(JSON.stringify({ scenarios: rows.length, pass: rows.filter((r) => r.pass).length, fail: failed.length, failed, byCat, firedRecords: all.length, survey: SURVEY }, null, 2));
}

main().then(() => process.exit(0));
