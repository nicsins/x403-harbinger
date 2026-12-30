/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 */
import type { Hex, Hp2Grant } from "./hp2.js";
import { canonicalRoute, eip191PayloadUtf8, parseHp2Grant, recoverHp2Signer } from "./hp2.js";

const HP21_GRANT_RE =
  /^hp2\.1\.(0x[a-fA-F0-9]{64})\.(\d{1,12})\.(0x(?:[a-fA-F0-9]{2}){65,4096})$/i;
/** Wire prefix is `hp2.1` (scheme name), not `hp21`. */

export type Hp21Grant = { txHash: string; ts: number; signature: Hex; watchId: string };
export type SignedGrant = (Hp2Grant & { scheme: "hp2" }) | (Hp21Grant & { scheme: "hp2.1" });

export function parseHp21Grant(raw: string): Hp21Grant | null {
  const m = HP21_GRANT_RE.exec(raw.trim());
  if (!m) return null;
  return {
    txHash: m[1]!.toLowerCase(),
    ts: Number(m[2]),
    signature: m[3]!.toLowerCase() as Hex,
    watchId: "",
  };
}

export function parseSignedGrant(raw: string): SignedGrant | null {
  const h21 = parseHp21Grant(raw);
  if (h21) return { scheme: "hp2.1", ...h21 };
  const h2 = parseHp2Grant(raw);
  return h2 ? { scheme: "hp2", ...h2 } : null;
}

export function hp21Message(txHash: string, route: string, watchId: string, ts: number): string {
  return `X403-HP-2.1 grant\ntx: ${txHash.toLowerCase()}\nroute: ${canonicalRoute(route)}\nwatch: ${watchId}\nts: ${ts}`;
}

export async function recoverHp21Signer(message: string, signature: Hex): Promise<string | null> {
  return recoverHp2Signer(message, signature);
}

export function eip191Hp21(message: string): Uint8Array {
  return eip191PayloadUtf8(message);
}