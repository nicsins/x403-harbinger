/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 */
import { USDC_BASE, TRANSFER_TOPIC0 } from "../constants.js";
import { usdcAtomic } from "../grant/hp2.js";

export type MockPayment = {
  payer: string;
  payTo: string;
  amountAtomic: bigint;
  minedAt?: number;
};

export interface PaymentVerifier {
  usdcPaid(txHash: string, payTo: string, minAtomic: bigint): Promise<bigint | null>;
  payers(txHash: string, payTo: string, minAtomic: bigint): Promise<string[]>;
}

export function createMockPaymentVerifier(
  payments: Map<string, MockPayment>,
  opts?: { legacyPayTos?: string[] },
): PaymentVerifier {
  const legacy = new Set((opts?.legacyPayTos ?? []).map((a) => a.toLowerCase()));
  function matchesPayTo(p: MockPayment, payTo: string) {
    const t = p.payTo.toLowerCase();
    return t === payTo.toLowerCase() || legacy.has(t);
  }
  return {
    async usdcPaid(tx, payTo, min) {
      const p = payments.get(tx.toLowerCase());
      if (!p || !matchesPayTo(p, payTo)) return null;
      if (min === BigInt(0)) return p.amountAtomic;
      if (p.amountAtomic < min) return null;
      return p.amountAtomic;
    },
    async payers(tx, payTo, min) {
      const p = payments.get(tx.toLowerCase());
      if (!p || !matchesPayTo(p, payTo)) return [];
      if (min > BigInt(0) && p.amountAtomic < min) return [];
      return [p.payer.toLowerCase()];
    },
  };
}

/** Build synthetic receipt-shaped data for debugging (not used on wire). */
export function mockTransferLog(from: string, to: string, amountAtomic: bigint) {
  const pad = (addr: string) => addr.toLowerCase().replace("0x", "").padStart(64, "0");
  return {
    address: USDC_BASE,
    topics: [TRANSFER_TOPIC0, `0x${pad(from)}`, `0x${pad(to)}`],
    data: `0x${amountAtomic.toString(16).padStart(64, "0")}`,
  };
}

export function mockPaymentForWatch(
  txHash: string,
  payer: string,
  payTo: string,
  priceUsdc: number,
): MockPayment {
  return {
    payer: payer.toLowerCase(),
    payTo: payTo.toLowerCase(),
    amountAtomic: usdcAtomic(priceUsdc),
  };
}