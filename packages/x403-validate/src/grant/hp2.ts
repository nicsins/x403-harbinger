/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 * Independent hp2 grant helpers (SPEC §5) — does not import server lib/.
 */
import { GRANT_MONITOR_GRACE_MS, GRANT_POLICY } from "../constants.js";
import { recoverSignerAddress } from "./crypto.js";
import { parseHp21Grant } from "./hp21.js";

export type Hex = `0x${string}`;

const HP2_GRANT_RE = /^hp2\.(0x[a-fA-F0-9]{64})\.(\d{1,12})\.(0x(?:[a-fA-F0-9]{2}){65,4096})$/i;
const TX_GRANT_RE = /^hp1\.(0x[a-fA-F0-9]{64})$/i;

export type Hp2Grant = { txHash: string; ts: number; signature: Hex };

export function parseHp2Grant(raw: string): Hp2Grant | null {
  const m = HP2_GRANT_RE.exec(raw.trim());
  if (!m) return null;
  return { txHash: m[1]!.toLowerCase(), ts: Number(m[2]), signature: m[3]!.toLowerCase() as Hex };
}

export function parseTxGrant(raw: string): string | null {
  const m = TX_GRANT_RE.exec(raw.trim());
  if (m) return m[1]!.toLowerCase();
  return parseHp21Grant(raw)?.txHash ?? parseHp2Grant(raw)?.txHash ?? null;
}

export function canonicalRoute(pathOrUrl: string): string {
  let p = pathOrUrl;
  try {
    p = new URL(pathOrUrl, "http://x").pathname;
  } catch {
    /* keep */
  }
  p = p.replace(/\/+$/, "") || "/";
  return p.startsWith("/api/") ? p.slice(4) : p;
}

export function hp2Message(txHash: string, route: string, ts: number): string {
  return `X403-HP-2 grant\ntx: ${txHash.toLowerCase()}\nroute: ${canonicalRoute(route)}\nts: ${ts}`;
}

export function eip191PayloadUtf8(message: string): Uint8Array {
  const msgBytes = new TextEncoder().encode(message);
  const prefix = new TextEncoder().encode(`\x19Ethereum Signed Message:\n${msgBytes.length}`);
  const out = new Uint8Array(prefix.length + msgBytes.length);
  out.set(prefix, 0);
  out.set(msgBytes, prefix.length);
  return out;
}

export async function recoverHp2Signer(message: string, signature: Hex): Promise<string | null> {
  return recoverSignerAddress(message, signature);
}

export type GrantWatch = {
  id: string;
  priceUsdc: number;
  billing: "per-ping" | "session";
  windowMs?: number;
};

export function usdcAtomic(human: number): bigint {
  return BigInt(Math.round(human * 1e6));
}

export function grantQuota(watch: GrantWatch, paidAtomic: bigint): number {
  const policy = GRANT_POLICY[watch.billing];
  if (watch.billing === "session") return policy.maxUses;
  const price = usdcAtomic(watch.priceUsdc);
  if (price <= BigInt(0)) return 0;
  const n = Number(paidAtomic / price);
  return Math.max(0, Math.min(n, policy.maxUses));
}

export function grantExpiresAt(now: number, watch: GrantWatch): number {
  const policy = GRANT_POLICY[watch.billing];
  const windowMs = watch.windowMs ?? 0;
  return now + Math.max(policy.ttlMs, windowMs) + (windowMs > 0 ? GRANT_MONITOR_GRACE_MS : 0);
}