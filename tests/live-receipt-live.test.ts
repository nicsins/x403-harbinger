/**
 * Optional read-only live Base RPC spot-check. Not part of CI.
 * Run: HARBINGER_LIVE_RECEIPTS=1 node --import tsx --test tests/live-receipt-live.test.ts
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { usdcPaidToPayTo } from "../lib/grant";
import { REAL_TX } from "./helpers";

const skip = process.env.HARBINGER_LIVE_RECEIPTS !== "1";

describe("Base receipts (live RPC)", { skip }, () => {
  test("real proof tx: 220000 atomic USDC to payTo", async () => {
    assert.equal(await usdcPaidToPayTo(REAL_TX), BigInt(220000));
  });
});