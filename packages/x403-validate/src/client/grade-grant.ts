/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 */
import { HP2_MAX_SKEW_MS, USDC_BASE } from "../constants.js";
import { canonicalRoute, hp2Message, parseHp2Grant } from "../grant/hp2.js";
import { hp21Message, parseHp21Grant } from "../grant/hp21.js";
import { recoverSignerAddress } from "../grant/crypto.js";
import type { CheckResult } from "../checks/types.js";

export type GrantGradeInput = {
  grant: string;
  requestRoute: string;
  /** Watch id on the HTTP request (required for hp2.1 route/signer verification). */
  watchId?: string;
  discoveryPayTo: string;
  challengePayTo?: string;
  expectedHookRoute?: string;
  /** Expected USDC payer (`from`) registered for the grant tx in the sandbox. */
  expectedPayer?: string;
  nowMs: number;
  seenNonceKeys: Set<string>;
};

export function gradeGrantHeader(input: GrantGradeInput): CheckResult[] {
  const results: CheckResult[] = [];
  const raw = input.grant.trim();
  const hp21 = parseHp21Grant(raw);
  const hp2 = parseHp2Grant(raw);
  const signed = hp21 ?? hp2;

  results.push({
    id: "client.grant.0x-prefix",
    specSection: "§5.1",
    level: "MUST",
    status: /^hp2(\.1)?\.0x[a-fA-F0-9]{64}\./.test(raw) ? "pass" : "fail",
    run: "sandbox",
    reasonCode: /^hp2(\.1)?\.0x/.test(raw) ? undefined : "grant-malformed",
    evidence: { summary: `grant prefix ${raw.slice(0, 24)}…` },
  });

  if (!signed) {
    results.push({
      id: "client.grant.parse",
      specSection: "§5.1",
      level: "MUST",
      status: "fail",
      run: "sandbox",
      reasonCode: "grant-malformed",
      evidence: { summary: "hp2/hp2.1 parse failed" },
    });
    return results;
  }

  const requestRoute = canonicalRoute(input.requestRoute);
  const watchId = (input.watchId ?? "").trim();
  const msg = hp21
    ? hp21Message(signed.txHash, requestRoute, watchId, signed.ts)
    : hp2Message(signed.txHash, requestRoute, signed.ts);
  const recovered = recoverSignerAddress(msg, signed.signature);
  const expectedPayer = input.expectedPayer?.toLowerCase();
  let routeOk =
    !!recovered &&
    !!expectedPayer &&
    recovered === expectedPayer &&
    (!hp21 || watchId.length > 0);
  if (hp21 && !watchId.length) routeOk = false;

  results.push({
    id: "client.grant.signing-route",
    specSection: "§5.2",
    level: "MUST",
    status: routeOk ? "pass" : "fail",
    run: "sandbox",
    reasonCode: routeOk ? undefined : "grant-route-required",
    evidence: {
      summary: `request route ${requestRoute} watch=${watchId || "(missing)"} recovered=${recovered ?? "none"} expected=${expectedPayer ?? "none"}`,
    },
  });

  const wireTx = raw.match(/^hp2(?:\.1)?\.(0x[a-fA-F0-9]{64})\./i)?.[1];
  const wireLower = !wireTx || wireTx === wireTx.toLowerCase();
  results.push({
    id: "client.grant.tx-lowercase",
    specSection: "§5.2",
    level: "MUST",
    status:
      wireLower &&
      signed.txHash === signed.txHash.toLowerCase() &&
      msg.includes(signed.txHash.toLowerCase())
        ? "pass"
        : "fail",
    run: "sandbox",
    reasonCode: "grant-malformed",
    evidence: { summary: `tx ${signed.txHash.slice(0, 12)}… wireLower=${wireLower}` },
  });

  results.push({
    id: "client.grant.ts-skew",
    specSection: "§5.4",
    level: "MUST",
    status: Math.abs(input.nowMs - signed.ts * 1000) <= HP2_MAX_SKEW_MS ? "pass" : "fail",
    run: "sandbox",
    reasonCode: "grant-stale",
    evidence: { summary: `ts skew ${Math.abs(input.nowMs - signed.ts * 1000)}ms` },
  });

  const nonceKey = `${signed.txHash}:${signed.signature}`;
  const replay = input.seenNonceKeys.has(nonceKey);
  input.seenNonceKeys.add(nonceKey);
  results.push({
    id: "client.grant.replay",
    specSection: "§5.4",
    level: "MUST",
    status: replay ? "fail" : "pass",
    run: "sandbox",
    reasonCode: replay ? "grant-replayed" : undefined,
    evidence: { summary: replay ? "duplicate header in client session" : "first use" },
  });

  results.push({
    id: "client.grant.payto-discovery",
    specSection: "§4",
    level: "MUST",
    status: "n/a",
    run: "sandbox",
    evidence: { summary: "use payto-challenge for MUST payTo match" },
  });

  if (input.challengePayTo) {
    results.push({
      id: "client.grant.payto-challenge",
      specSection: "§4",
      level: "MUST",
      status:
        input.discoveryPayTo.toLowerCase() === input.challengePayTo.toLowerCase() ? "pass" : "fail",
      run: "sandbox",
      reasonCode: "payto-mismatch",
      evidence: {
        summary: `disc ${input.discoveryPayTo} challenge ${input.challengePayTo}`,
      },
    });
  }

  if (input.expectedHookRoute) {
    results.push({
      id: "client.grant.hooks-route",
      specSection: "§5.2",
      level: "MUST",
      status: canonicalRoute(input.requestRoute) === canonicalRoute(input.expectedHookRoute) ? "pass" : "fail",
      run: "sandbox",
      reasonCode: "grant-route-required",
      evidence: { summary: `hook route ${input.requestRoute}` },
    });
  }

  results.push({
    id: "client.grant.hp21.vector",
    specSection: "§5 (hp2.1)",
    level: "MUST",
    status: hp21
      ? msg.includes("watch:") && msg.includes("X403-HP-2.1 grant") && watchId.length > 0
        ? "pass"
        : "fail"
      : "n/a",
    run: "sandbox",
    evidence: {
      summary: hp21
        ? "hp2.1 client message shape"
        : "hp2 grant; hp2.1 vectors via static.hp21.vector-stream",
    },
  });

  void USDC_BASE;
  return results;
}