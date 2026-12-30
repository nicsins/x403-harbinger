/**
 * Base receipt parsing against canned RPC fixtures (no network).
 * Optional live check: HARBINGER_LIVE_RECEIPTS=1 uses public Base RPC (not run in CI).
 */
import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { usdcPaidToPayTo, checkGrant, type GrantWatch } from "../lib/grant";
import { MemoryGrantStore } from "../lib/grant-store";
import { REAL_TX, MARKET_TX, FAKE_TX, mockRpc, defaultReceipts } from "./helpers";

const liveRpc = process.env.HARBINGER_LIVE_RECEIPTS === "1";
const W10: GrantWatch = { id: "w_btc_10_1h", priceUsdc: 0.22, billing: "per-ping" };
const W5: GrantWatch = { id: "w_btc_5_1h", priceUsdc: 0.09, billing: "per-ping" };
const OTP: GrantWatch = { id: "w_mail_otp", priceUsdc: 0.02, billing: "per-ping" };

describe("Base receipts (fixture RPC)", { skip: liveRpc }, () => {
  let rpc: ReturnType<typeof mockRpc>;
  beforeEach(() => {
    rpc = mockRpc(defaultReceipts());
  });
  afterEach(() => rpc.restore());

  test("real proof tx: 220000 atomic USDC to payTo", async () => {
    assert.equal(await usdcPaidToPayTo(REAL_TX), BigInt(220000));
  });
  test("marketplace settle: 4000 atomic USDC to payTo", async () => {
    assert.equal(await usdcPaidToPayTo(MARKET_TX), BigInt(4000));
  });
  test("full gate on receipts: bind, replay, cross-watch, marketplace, fake", async () => {
    const store = new MemoryGrantStore();
    const now = Date.parse("2026-10-01T15:40:00Z");
    const go = (tx: string, w: GrantWatch) => checkGrant(`hp1.${tx}`, w.id, w, { consume: true, store, now });
    assert.ok((await go(REAL_TX, W10)).ok);
    assert.equal((await go(REAL_TX, W10)).ok, false);
    assert.equal((await go(REAL_TX, W5)).ok, false);
    const m = await go(MARKET_TX, OTP);
    assert.equal(!m.ok && m.reason, "insufficient-payment");
    const f = await go(FAKE_TX, W10);
    assert.equal(!f.ok && f.reason, "grant-required");
  });
});

describe("Base receipts (live RPC)", { skip: !liveRpc }, () => {
  test("real proof tx: 220000 atomic USDC to payTo", async () => {
    assert.equal(await usdcPaidToPayTo(REAL_TX), BigInt(220000));
  });
});