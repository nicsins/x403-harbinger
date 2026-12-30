/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 */
import { HP2_NONCE_TTL_MS } from "../constants.js";

export type GrantBinding = {
  watchId: string;
  quota: number;
  used: number;
  boundAt: number;
  expiresAt: number;
  paidAtomic: string;
};

export type GrantStore = {
  get: (txHash: string) => Promise<GrantBinding | null>;
  claimNonce: (key: string, ttlMs: number) => Promise<boolean>;
  redeem: (
    txHash: string,
    watchId: string,
    now: number,
    consume: boolean,
    proposal?: GrantBinding,
  ) => Promise<{ ok: true; binding: GrantBinding } | { ok: false; reason: string; binding?: GrantBinding }>;
  coverUntil: (txHash: string, watchId: string, untilMs: number) => Promise<{ ok: boolean; binding?: GrantBinding }>;
  patchBinding?: (txHash: string, patch: Partial<GrantBinding>) => Promise<void>;
};

export function createMemoryGrantStore(clock: { now: () => number }): GrantStore {
  const bindings = new Map<string, GrantBinding>();
  const nonces = new Map<string, number>();

  return {
    async get(tx) {
      return bindings.get(tx.toLowerCase()) ?? null;
    },
    async claimNonce(key, ttlMs) {
      const now = clock.now();
      for (const [k, exp] of nonces) if (exp <= now) nonces.delete(k);
      if (nonces.has(key)) return false;
      nonces.set(key, now + ttlMs);
      return true;
    },
    async redeem(tx, watchId, now, consume, proposal) {
      const key = tx.toLowerCase();
      let b = bindings.get(key);
      if (!b && proposal) {
        b = { ...proposal };
        bindings.set(key, b);
      }
      if (!b) return { ok: false, reason: "unbound" };
      if (b.watchId !== watchId) return { ok: false, reason: "watch-mismatch", binding: b };
      if (now > b.expiresAt) return { ok: false, reason: "expired", binding: b };
      if (b.used >= b.quota) return { ok: false, reason: "exhausted", binding: b };
      if (consume) {
        b.used += 1;
        bindings.set(key, b);
      }
      return { ok: true, binding: b };
    },
    async patchBinding(tx, patch: Partial<GrantBinding>) {
      const key = tx.toLowerCase();
      const b = bindings.get(key);
      if (!b) return;
      bindings.set(key, { ...b, ...patch });
    },
    async coverUntil(tx, watchId, untilMs) {
      const key = tx.toLowerCase();
      const b = bindings.get(key);
      if (!b || b.watchId !== watchId) return { ok: false, binding: b };
      if (untilMs > b.expiresAt) {
        b.expiresAt = untilMs;
        bindings.set(key, b);
      }
      return { ok: true, binding: b };
    },
  };
}

export { HP2_NONCE_TTL_MS };