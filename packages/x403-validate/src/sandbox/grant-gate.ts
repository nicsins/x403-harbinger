/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 */
import { GRANT_POLICY, HP1_SUNSET_MS, HP2_MAX_SKEW_MS, HP2_NONCE_TTL_MS } from "../constants.js";
import {
  grantExpiresAt,
  grantQuota,
  hp2Message,
  parseTxGrant,
  recoverHp2Signer,
  usdcAtomic,
  type GrantWatch,
} from "../grant/hp2.js";
import { canonicalGrantSignatureHex, signatureNonceKey } from "../grant/crypto.js";
import { hp21Message, parseSignedGrant } from "../grant/hp21.js";

const TX_WIRE_RE = /^hp2(?:\.1)?\.(0x[a-fA-F0-9]{64})\./i;

function wireTxSegment(raw: string): string | null {
  const m = TX_WIRE_RE.exec(raw.trim());
  return m?.[1] ?? null;
}
import type { GrantBinding, GrantStore } from "./store.js";
import type { PaymentVerifier } from "./payment-verifier.js";

export type GrantDenyReason =
  | "grant-required"
  | "insufficient-payment"
  | "grant-bound-to-other-watch"
  | "grant-expired"
  | "grant-exhausted"
  | "watch-required"
  | "unknown-watch"
  | "grant-stale"
  | "grant-bad-signature"
  | "grant-replayed"
  | "grant-route-required"
  | "grant-hp1-deprecated";

export type GrantCheck =
  | { ok: true; txHash: string; binding: GrantBinding }
  | { ok: false; status: 400 | 403; reason: GrantDenyReason; txHash?: string };

export type MutantDefects = {
  allowUppercaseTxInMessage?: boolean;
  wrongSigningRoute?: string;
  skipNonceClaim?: boolean;
  acceptReplay?: boolean;
  skipWatchBinding?: boolean;
  allowWatchRebind?: boolean;
  /** Mutant: treat expired binding rebinding as fresh credit on a new watch. */
  reviveExpiredOnRebind?: boolean;
  /** Mutant: never treat bindings as expired. */
  neverExpireBindings?: boolean;
  wrongPayToInDiscovery?: string;
  badWebhookHmac?: boolean;
  allowStaleTs?: boolean;
  allowUnpaidAccess?: boolean;
  neverNoMove?: boolean;
  acceptInsufficientPayment?: boolean;
  allowHp1AfterSunset?: boolean;
  sseUses202?: boolean;
  jsonOpenUses200?: boolean;
  skipWatchQueryParam?: boolean;
  hooksIgnoreBodyWatch?: boolean;
  patrolSkipsConsume?: boolean;
  unlimitedQuota?: boolean;
  shortBindingTtlMs?: number;
  noRenewSpawn?: boolean;
  renewIgnoresExhausted?: boolean;
  rejectAllSignatures?: boolean;
  omitChallengeHeaders?: boolean;
  omitFireReceipt?: boolean;
  omitDiscoveryAlias?: boolean;
  allowEmptyRoute?: boolean;
  hooksSkipConsume?: boolean;
  ignoreLegacyPayTos?: boolean;
  requireWatchHeader?: boolean;
  acceptBadSignatures?: boolean;
  /** Mutant: accept hp2.1 grants without signature verification (cross-watch binding). */
  acceptHp21CrossWatch?: boolean;
  /** Mutant: discovery/challenge omit hp2.1 preferred advert. */
  stripHp21Discovery?: boolean;
  /** Mutant: stream 403 challenge omits delivery hints. */
  omitChallengeDelivery?: boolean;
  /** Mutant: nonce dedupe ignores canonical low-s normalization (malleable replay). */
  skipSignatureCanonicalization?: boolean;
  omitNoStoreCache?: boolean;
  crawlSkipsSignature?: boolean;
  extendBindingOnTerminalPoll?: boolean;
};

export async function checkGrantSandbox(
  raw: string | null,
  watchId: string | null,
  watch: GrantWatch | null,
  route: string,
  now: number,
  store: GrantStore,
  payer: PaymentVerifier,
  payTo: string,
  consume: boolean,
  defects: MutantDefects = {},
): Promise<GrantCheck> {
  const g = (raw ?? "").trim();
  if (!g) return { ok: false, status: 403, reason: "grant-required" };

  if (/^hp1\./i.test(g) && now >= HP1_SUNSET_MS && !defects.allowHp1AfterSunset) {
    return { ok: false, status: 403, reason: "grant-hp1-deprecated" };
  }

  const signedGrant = parseSignedGrant(g);
  const txHash = parseTxGrant(g);
  if (!txHash) return { ok: false, status: 403, reason: "grant-required" };

  if (!watchId?.trim()) return { ok: false, status: 400, reason: "watch-required" };
  if (!watch) return { ok: false, status: 400, reason: "unknown-watch" };

  const tx = txHash.toLowerCase();
  const wireSeg = wireTxSegment(g);
  if (wireSeg && wireSeg !== wireSeg.toLowerCase() && !defects.allowUppercaseTxInMessage) {
    return { ok: false, status: 403, reason: "grant-required", txHash: tx };
  }
  let existing = await store.get(tx);

  if (signedGrant) {
    if (!route && !defects.allowEmptyRoute) {
      return { ok: false, status: 403, reason: "grant-route-required", txHash: tx };
    }
    if (!defects.allowStaleTs && Math.abs(now - signedGrant.ts * 1000) > HP2_MAX_SKEW_MS) {
      return { ok: false, status: 403, reason: "grant-stale", txHash: tx };
    }
    const signRoute = defects.wrongSigningRoute ?? route;
    const wireTx = wireTxSegment(g);
    const msgTx =
      defects.allowUppercaseTxInMessage && wireTx && wireTx !== tx.toLowerCase() ? wireTx : tx;
    const message =
      signedGrant.scheme === "hp2.1"
        ? hp21Message(msgTx, signRoute, watch.id, signedGrant.ts)
        : hp2Message(msgTx, signRoute, signedGrant.ts);
    const minAtomic = usdcAtomic(watch.priceUsdc);
    let payers = await payer.payers(tx, payTo, minAtomic);
    if (!payers.length) {
      const partial = await payer.usdcPaid(tx, payTo, BigInt(0));
      if (partial !== null && partial > BigInt(0) && partial < minAtomic) {
        if (!defects.acceptInsufficientPayment) {
          return { ok: false, status: 403, reason: "insufficient-payment", txHash: tx };
        }
        payers = await payer.payers(tx, payTo, BigInt(0));
      }
      if (!payers.length) {
        const paid = await payer.usdcPaid(tx, payTo, minAtomic);
        return {
          ok: false,
          status: 403,
          reason: paid === null || paid <= BigInt(0) ? "grant-required" : "insufficient-payment",
          txHash: tx,
        };
      }
    }
    if (defects.rejectAllSignatures) {
      return { ok: false, status: 403, reason: "grant-bad-signature", txHash: tx };
    }
    const skipSig =
      defects.acceptBadSignatures ||
      (defects.acceptHp21CrossWatch && signedGrant.scheme === "hp2.1");
    if (!skipSig) {
      let sigOk = false;
      for (const p of payers) {
        const recovered = await recoverHp2Signer(message, signedGrant.signature);
        if (recovered === p.toLowerCase()) {
          sigOk = true;
          break;
        }
      }
      if (!sigOk) return { ok: false, status: 403, reason: "grant-bad-signature", txHash: tx };
    }
    if (!defects.skipNonceClaim && !defects.acceptReplay) {
      const nonceKey = signatureNonceKey(
        tx,
        signedGrant.signature,
        !defects.skipSignatureCanonicalization,
      );
      const fresh = await store.claimNonce(nonceKey, HP2_NONCE_TTL_MS);
      if (!fresh) return { ok: false, status: 403, reason: "grant-replayed", txHash: tx };
    }
  }
  let proposal: GrantBinding | undefined;
  if (!existing) {
    const min = usdcAtomic(watch.priceUsdc);
    let paid = await payer.usdcPaid(tx, payTo, min);
    if (paid === null || paid <= BigInt(0)) return { ok: false, status: 403, reason: "grant-required", txHash: tx };
    if (defects.acceptInsufficientPayment && paid < min) paid = min;
    if (paid < min) {
      return { ok: false, status: 403, reason: "insufficient-payment", txHash: tx };
    }
    const quota = defects.unlimitedQuota ? 10_000 : grantQuota(watch, paid);
    const expiresAt =
      defects.shortBindingTtlMs !== undefined ? now + defects.shortBindingTtlMs : grantExpiresAt(now, watch);
    proposal = {
      watchId: defects.skipWatchBinding ? "__mutant_unbound__" : watch.id,
      quota,
      used: 0,
      boundAt: now,
      expiresAt,
      paidAtomic: paid.toString(),
    };
    if (defects.skipWatchBinding) proposal.watchId = watch.id;
  }

  if (
    signedGrant?.scheme === "hp2" &&
    existing &&
    existing.watchId !== watch.id &&
    !defects.allowWatchRebind
  ) {
    return { ok: false, status: 403, reason: "grant-bound-to-other-watch", txHash: tx };
  }

  if (defects.allowWatchRebind && existing && existing.watchId !== watch.id) {
    const mem = store as GrantStore & { patchBinding?: (t: string, p: Partial<GrantBinding>) => Promise<void> };
    if (defects.reviveExpiredOnRebind && now > existing.expiresAt) {
      const policy = GRANT_POLICY[watch.billing];
      await mem.patchBinding?.(tx, {
        watchId: watch.id,
        used: 0,
        expiresAt: now + policy.ttlMs,
        boundAt: now,
      });
      existing = { ...(await store.get(tx))! };
    } else {
      await mem.patchBinding?.(tx, { watchId: watch.id });
      existing = { ...existing, watchId: watch.id };
    }
  }
  if (defects.neverExpireBindings && existing && now > existing.expiresAt) {
    const mem = store as GrantStore & { patchBinding?: (t: string, p: Partial<GrantBinding>) => Promise<void> };
    await mem.patchBinding?.(tx, {
      expiresAt: now + GRANT_POLICY[watch.billing].ttlMs,
    });
    existing = (await store.get(tx)) ?? existing;
  }
  const bindWatch = defects.skipWatchBinding && existing ? "w_other_mutant" : watch.id;
  const r = await store.redeem(tx, bindWatch, now, consume, proposal);
  if (r.ok) return { ok: true, txHash: tx, binding: r.binding };
  if (
    defects.renewIgnoresExhausted &&
    !consume &&
    r.reason === "exhausted" &&
    r.binding
  ) {
    return { ok: true, txHash: tx, binding: r.binding };
  }
  const reason: GrantDenyReason =
    r.reason === "watch-mismatch"
      ? "grant-bound-to-other-watch"
      : r.reason === "expired"
        ? "grant-expired"
        : r.reason === "exhausted"
          ? "grant-exhausted"
          : "grant-required";
  return { ok: false, status: 403, reason, txHash: tx };
}