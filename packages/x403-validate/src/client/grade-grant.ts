/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 */
import { HP2_MAX_SKEW_MS, USDC_BASE } from "../constants.js";
import { canonicalRoute, hp2Message, parseHp2Grant } from "../grant/hp2.js";
import type { CheckResult } from "../checks/types.js";

export type GrantGradeInput = {
  grant: string;
  requestRoute: string;
  discoveryPayTo: string;
  challengePayTo?: string;
  expectedHookRoute?: string;
  nowMs: number;
  seenNonceKeys: Set<string>;
};

export function gradeGrantHeader(input: GrantGradeInput): CheckResult[] {
  const results: CheckResult[] = [];
  const raw = input.grant.trim();
  const hp2 = parseHp2Grant(raw);

  results.push({
    id: "client.grant.0x-prefix",
    specSection: "§5.1",
    level: "MUST",
    status: /^hp2\.0x[a-fA-F0-9]{64}\./.test(raw) ? "pass" : "fail",
    run: "sandbox",
    reasonCode: /^hp2\.0x/.test(raw) ? undefined : "grant-malformed",
    evidence: { summary: `grant prefix ${raw.slice(0, 20)}…` },
  });

  if (!hp2) {
    results.push({
      id: "client.grant.parse",
      specSection: "§5.1",
      level: "MUST",
      status: "fail",
      run: "sandbox",
      reasonCode: "grant-malformed",
      evidence: { summary: "hp2 parse failed" },
    });
    return results;
  }

  const msg = hp2Message(hp2.txHash, input.requestRoute, hp2.ts);
  const routeInMsg = msg.match(/route: (.+)/)?.[1];
  results.push({
    id: "client.grant.signing-route",
    specSection: "§5.2",
    level: "MUST",
    status: routeInMsg === canonicalRoute(input.requestRoute) ? "pass" : "fail",
    run: "sandbox",
    reasonCode: routeInMsg === canonicalRoute(input.requestRoute) ? undefined : "grant-route-required",
    evidence: { summary: `signed route ${routeInMsg}` },
  });

  results.push({
    id: "client.grant.tx-lowercase",
    specSection: "§5.2",
    level: "MUST",
    status: hp2.txHash === hp2.txHash.toLowerCase() && msg.includes(hp2.txHash.toLowerCase()) ? "pass" : "fail",
    run: "sandbox",
    reasonCode: "grant-malformed",
    evidence: { summary: `tx ${hp2.txHash.slice(0, 12)}…` },
  });

  results.push({
    id: "client.grant.ts-skew",
    specSection: "§5.4",
    level: "MUST",
    status: Math.abs(input.nowMs - hp2.ts * 1000) <= HP2_MAX_SKEW_MS ? "pass" : "fail",
    run: "sandbox",
    reasonCode: "grant-stale",
    evidence: { summary: `ts skew ${Math.abs(input.nowMs - hp2.ts * 1000)}ms` },
  });

  const nonceKey = `${hp2.txHash}:${hp2.signature}`;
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
    status: "n/a",
    run: "sandbox",
    evidence: { summary: "hp2.1 wire vectors covered by static.hp21.vector-stream" },
  });

  void USDC_BASE;
  return results;
}