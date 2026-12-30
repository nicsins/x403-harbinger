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
    targets: ["client.grant.tx-lowercase", "static.vector.mixed-case-tx"],
  },
  {
    id: "wrong-signing-route",
    description: "Verify signature against wrong route",
    defects: { wrongSigningRoute: "/v1/patrol" },
    targets: ["client.grant.signing-route", "sandbox.grant.route-match"],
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
    targets: ["sandbox.grant.watch-binding"],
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
    targets: ["client.grant.tx-lowercase"],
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
    targets: ["server.discovery.payto-consistency", "client.grant.payto-challenge"],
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
];