/**
 * Security regression: concurrent stream polls after a fire must not return grant-exhausted.
 * Injected onto #23 base by scripts/prove-security-regression.mjs — must FAIL there, PASS on fix.
 */
import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { GET as streamGET } from "../app/api/v1/stream/route";
import { setClockForTests } from "../lib/clock";
import { setInstrumentQuoteFetcherForTests, type InstrumentQuote } from "../lib/live-quote";
import { sharedMemoryStore } from "../lib/grant-store";
import { PAID_NOTIFY } from "../lib/paid-notify";
import { REAL_TX, mockRpc, receiptsForTestPayer, mintHp2Grant, resetHp2Seq, withEnv, resetSharedStore } from "./helpers";

const BASE = "https://www.x403-harbinger.com";
const T0 = Date.parse("2026-10-10T15:00:00Z");
const W = (id: string) => ({ "X-Harbinger-Watch": id });

let now = T0;
const book: Record<string, { price: number; asOf: number; ok: boolean; stale: boolean }> = {};

function q(id: string, price: number, asOf: number) {
  book[id] = { price, asOf, ok: true, stale: false };
}

const stream = (headers: Record<string, string>) =>
  streamGET(new Request(`${BASE}/v1/stream`, { headers: { accept: "application/json", ...headers } }));

let grantSeq = 0;
async function gStream(tx: string, sec?: number) {
  const ts = sec ?? Math.floor(now / 1000) + grantSeq++;
  return { "X-Harbinger-Grant": await mintHp2Grant(tx, "/v1/stream", ts) };
}

let rpc: ReturnType<typeof mockRpc>;
let restoreEnv: () => void;

beforeEach(() => {
  now = T0;
  restoreEnv = withEnv({ VERCEL_ENV: "production", GRANT_STORE: "memory", HP1_SUNSET: "2099-01-01T00:00:00Z" });
  resetSharedStore();
  resetHp2Seq();
  grantSeq = 0;
  setClockForTests(() => now);
  rpc = mockRpc(receiptsForTestPayer());
  PAID_NOTIFY.stream = true;
  PAID_NOTIFY.hooks = true;
  PAID_NOTIFY.agentmail = false;
  setInstrumentQuoteFetcherForTests(async (ids) =>
    ids.map((id): InstrumentQuote => {
      const row = book[id] ?? { price: 100, asOf: now - 30_000, ok: true, stale: false };
      return {
        instrumentId: id,
        symbol: id,
        price: row.price,
        asOf: row.asOf,
        ok: row.ok,
        stale: row.stale,
        source: "yahoo-chart",
        interval: "1m",
      };
    }),
  );
});

afterEach(() => {
  PAID_NOTIFY.agentmail = false;
  setInstrumentQuoteFetcherForTests(null);
  setClockForTests(null);
  rpc.restore();
  restoreEnv();
  resetSharedStore();
});

describe("stream concurrent poll-after-fire race", () => {
  test("parallel polls after trigger cross both return fired, not grant-exhausted", async () => {
    q("btc", 100, T0 - 30_000);
    assert.equal((await stream({ ...(await gStream(REAL_TX)), ...W("w_btc_10_1h") })).status, 202);
    now = T0 + 60_000;
    q("btc", 130, T0 + 50_000);
    const sec = Math.floor(now / 1000);
    const [a, b] = await Promise.all([
      stream({ ...(await gStream(REAL_TX, sec)), ...W("w_btc_10_1h") }),
      stream({ ...(await gStream(REAL_TX, sec + 1)), ...W("w_btc_10_1h") }),
    ]);
    assert.notEqual(a.status, 403, `a forbidden=${a.headers.get("X-Harbinger-Forbidden")}`);
    assert.notEqual(b.status, 403, `b forbidden=${b.headers.get("X-Harbinger-Forbidden")}`);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    const ba = (await a.json()) as { receipt: string; grant: { used: number } };
    const bb = (await b.json()) as { receipt: string; grant: { used: number } };
    assert.equal(ba.receipt, bb.receipt);
    assert.equal(ba.grant.used, 1);
    assert.equal(bb.grant.used, 1);
    assert.equal((await sharedMemoryStore().get(REAL_TX))?.used, 1);
  });
});