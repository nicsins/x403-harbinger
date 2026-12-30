/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 */
import type { MutantDefects } from "./grant-gate.js";

export type Mutant = {
  id: string;
  description: string;
  defects: MutantDefects;
  /** Check ids this mutant should cause to fail */
  targets: string[];
};

export const MUTANTS: Mutant[] = [
  {
    id: "missing-0x-normalized",
    description: "Accept hp2 tx segment without enforcing lowercase in signed message",
    defects: { allowUppercaseTxInMessage: true },
    targets: ["sandbox.grant.wire-tx-lowercase"],
  },
  {
    id: "wrong-signing-route",
    description: "Verify signature against wrong route",
    defects: { wrongSigningRoute: "/v1/patrol" },
    targets: ["sandbox.grant.route-match", "client.grant.signing-route"],
  },
  {
    id: "replayed-nonce",
    description: "Accept replayed hp2 headers",
    defects: { acceptReplay: true, skipNonceClaim: true },
    targets: ["sandbox.grant.replay", "client.grant.replay"],
  },
  {
    id: "switched-watch",
    description: "Re-bind tx to different watch after first redemption",
    defects: { allowWatchRebind: true },
    targets: ["sandbox.grant.watch-binding", "sandbox.grant.hp21-tx-dedupe"],
  },
  {
    id: "hp21-cross-watch",
    description: "Accept hp2.1 grants without verifying watch-bound signature",
    defects: { acceptHp21CrossWatch: true },
    targets: ["sandbox.grant.hp21-watch-binding"],
  },
  {
    id: "no-hp21-discovery",
    description: "Omit hp2.1 preferred block from discovery grant advert",
    defects: { stripHp21Discovery: true },
    targets: ["sandbox.discovery.hp21-preferred", "sandbox.flow.challenge"],
  },
  {
    id: "no-challenge-delivery",
    description: "Omit delivery[] from stream 403 challenge",
    defects: { omitChallengeDelivery: true },
    targets: ["sandbox.flow.challenge"],
  },
  {
    id: "bad-webhook-hmac",
    description: "Emit incorrect webhook HMAC",
    defects: { badWebhookHmac: true },
    targets: ["sandbox.webhook.hmac"],
  },
  {
    id: "uppercase-tx-wire",
    description: "Use uppercase tx in grant wire form checks",
    defects: { allowUppercaseTxInMessage: true },
    targets: ["sandbox.grant.wire-tx-lowercase"],
  },
  {
    id: "stale-ts",
    description: "Accept timestamps outside skew window",
    defects: { allowStaleTs: true },
    targets: ["sandbox.grant.stale", "client.grant.ts-skew"],
  },
  {
    id: "unpaid-challenge-bypass",
    description: "Return 202 without grant on stream",
    defects: { allowUnpaidAccess: true },
    targets: ["sandbox.flow.challenge"],
  },
  {
    id: "never-no-move",
    description: "Never emit no-move at deadline",
    defects: { neverNoMove: true },
    targets: ["sandbox.expiry.no-move"],
  },
  {
    id: "payto-mismatch",
    description: "Discovery payTo differs from challenge",
    defects: { wrongPayToInDiscovery: "0x1111111111111111111111111111111111111111" },
    targets: ["sandbox.discovery.payto-consistency", "client.grant.payto-challenge"],
  },
  {
    id: "accept-insufficient",
    description: "Accept below-minimum USDC as paid",
    defects: { acceptInsufficientPayment: true },
    targets: ["sandbox.grant.insufficient-payment"],
  },
  {
    id: "skip-hp1-sunset",
    description: "Accept hp1 after sunset",
    defects: { allowHp1AfterSunset: true },
    targets: ["sandbox.grant.hp1-deprecated"],
  },
  {
    id: "sse-json-status",
    description: "Return 202 for SSE opens",
    defects: { sseUses202: true },
    targets: ["sandbox.stream.sse-200"],
  },
  {
    id: "json-open-200",
    description: "JSON stream opens return 200",
    defects: { jsonOpenUses200: true },
    targets: ["sandbox.stream.json-202"],
  },
  {
    id: "no-watch-query",
    description: "Ignore ?watch= query alias",
    defects: { skipWatchQueryParam: true, requireWatchHeader: true },
    targets: ["sandbox.watch.query-alias"],
  },
  {
    id: "hooks-no-body-watch",
    description: "Ignore watchId in hooks JSON body",
    defects: { hooksIgnoreBodyWatch: true },
    targets: ["sandbox.hooks.watchid-json"],
  },
  {
    id: "patrol-free",
    description: "Patrol does not consume quota",
    defects: { patrolSkipsConsume: true },
    targets: ["sandbox.patrol.consume"],
  },
  {
    id: "unlimited-quota",
    description: "Never exhaust per-ping quota",
    defects: { unlimitedQuota: true },
    targets: ["sandbox.quota.per-ping-cap-10"],
  },
  {
    id: "hooks-no-consume",
    description: "Webhook registration does not consume",
    defects: { hooksSkipConsume: true },
    targets: ["sandbox.quota.session-stream-hooks"],
  },
  {
    id: "short-ttl",
    description: "Bindings expire immediately",
    defects: { shortBindingTtlMs: 1 },
    targets: ["sandbox.binding.ttl-survives-hour", "sandbox.forfeit.no-rebind"],
  },
  {
    id: "never-expire",
    description: "Bindings ignore TTL after 24h",
    defects: { neverExpireBindings: true },
    targets: ["sandbox.binding.expiry-24h-grace"],
  },
  {
    id: "no-renew-spawn",
    description: "Renew keeps same monitor id",
    defects: { noRenewSpawn: true },
    targets: ["sandbox.renew.monitor"],
  },
  {
    id: "renew-when-exhausted",
    description: "Allow renew after quota exhausted",
    defects: { renewIgnoresExhausted: true, unlimitedQuota: false },
    targets: ["sandbox.renew.exhausted"],
  },
  {
    id: "accept-bad-signatures",
    description: "Accept malformed hp2 signatures",
    defects: { acceptBadSignatures: true },
    targets: ["sandbox.grant.bad-signature"],
  },
  {
    id: "empty-route-ok",
    description: "Accept grants without signing route",
    defects: { allowEmptyRoute: true },
    targets: ["sandbox.grant.route-required"],
  },
  {
    id: "no-legacy-payto",
    description: "Drop legacy payTo from verifier",
    defects: { ignoreLegacyPayTos: true },
    targets: ["sandbox.payto.legacy-receipt"],
  },
  {
    id: "rebind-after-expire",
    description: "Allow new watch after expiry window",
    defects: { allowWatchRebind: true, reviveExpiredOnRebind: true },
    targets: ["sandbox.forfeit.no-rebind"],
  },
  {
    id: "bare-challenge",
    description: "Omit price/advantage on 403 challenge",
    defects: { omitChallengeHeaders: true },
    targets: ["sandbox.challenge.headers"],
  },
  {
    id: "no-receipt",
    description: "Omit receipt header on fire",
    defects: { omitFireReceipt: true },
    targets: ["sandbox.fire.receipt-header"],
  },
  {
    id: "no-alias",
    description: "Omit x403.json alias link header",
    defects: { omitDiscoveryAlias: true },
    targets: ["sandbox.discovery.alias-link"],
  },
  {
    id: "malleable-sig-replay",
    description: "Nonce dedupe ignores canonical low-s normalization",
    defects: { skipSignatureCanonicalization: true },
    targets: ["sandbox.grant.malleable-sig-once"],
  },
  {
    id: "crawl-skips-signature",
    description: "Crawl gate accepts invalid grants",
    defects: { crawlSkipsSignature: true },
    targets: ["sandbox.crawl.grant-signature-gate"],
  },
  {
    id: "terminal-extend-binding",
    description: "Extend binding expiry on terminal no-move poll",
    defects: { extendBindingOnTerminalPoll: true },
    targets: ["sandbox.monitor.terminal-no-extend"],
  },
  {
    id: "omit-no-store-cache",
    description: "Grant-gated responses omit Cache-Control: no-store",
    defects: { omitNoStoreCache: true },
    targets: ["sandbox.cache.grant-no-store"],
  },
];