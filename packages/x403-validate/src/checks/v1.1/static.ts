/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 */
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { RegisteredCheck } from "../types.js";
import { buildCounts, contentHash, finalizeReport, type ValidateReport } from "../../report/canonical.js";
import { REPORT_SCHEMA, TOOL_VERSION } from "../../version.js";
import { hp2Message, recoverHp2Signer, eip191PayloadUtf8, grantQuota, usdcAtomic } from "../../grant/hp2.js";
import { hp21Message, recoverHp21Signer, eip191Hp21 } from "../../grant/hp21.js";
import { loadHp2Vectors, loadHp21Vectors } from "../../coverage/vectors.js";

export const staticChecks: RegisteredCheck[] = [
  {
    id: "static.spec.pin",
    specSection: "meta",
    level: "MUST",
    specVersions: ["1.1"],
    covers: [],
    run: async (ctx) => ({
      id: "static.spec.pin",
      specSection: "meta",
      level: "MUST",
      status: ctx.specVersion === "1.1" ? "pass" : "fail",
      run: "static",
      evidence: { summary: `pinned ${ctx.specVersion}` },
    }),
  },
  {
    id: "static.vector.stream-basic",
    specSection: "§5.3",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-5-3-eip191", "spec-5-2-personal-sign"],
    run: async () => {
      const v = loadHp2Vectors().find((x) => x.id === "stream-basic")!;
      const msg = hp2Message(v.txHash, v.route, v.ts);
      const payloadHex = "0x" + Buffer.from(eip191PayloadUtf8(msg)).toString("hex");
      const okMsg = msg === v.messageUtf8 && payloadHex.toLowerCase() === v.messageBytesHex.toLowerCase();
      const addr = await recoverHp2Signer(msg, v.signature);
      return {
        id: "static.vector.stream-basic",
        specSection: "§5.3",
        level: "MUST",
        status: okMsg && addr === v.expectedRecoveredAddress.toLowerCase() ? "pass" : "fail",
        run: "static",
        evidence: { summary: `recovered ${addr}` },
      };
    },
  },
  {
    id: "static.vector.patrol-strip-api",
    specSection: "§5.2",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-5-2-route-canonical"],
    run: async () => {
      const v = loadHp2Vectors().find((x) => x.id === "patrol-strip-api")!;
      const msg = hp2Message(v.txHash, "/api/v1/patrol", v.ts);
      return {
        id: "static.vector.patrol-strip-api",
        specSection: "§5.2",
        level: "MUST",
        status: msg === v.messageUtf8 ? "pass" : "fail",
        run: "static",
        evidence: { summary: "canonicalRoute strips /api" },
      };
    },
  },
  {
    id: "static.vector.mixed-case-tx",
    specSection: "§5.2",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-5-2-personal-sign"],
    run: async () => {
      const v = loadHp2Vectors().find((x) => x.id === "hooks-mixed-case-tx")!;
      const msg = hp2Message(v.txHash.toUpperCase(), v.route, v.ts);
      return {
        id: "static.vector.mixed-case-tx",
        specSection: "§5.2",
        level: "MUST",
        status: msg === v.messageUtf8 ? "pass" : "fail",
        run: "static",
        evidence: { summary: "tx normalized lowercase in message" },
      };
    },
  },
  {
    id: "static.grant.session-quota-288",
    specSection: "§5.5",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-5-5-session-quota"],
    run: async () => {
      const q = grantQuota({ id: "w", priceUsdc: 0.02, billing: "session" }, usdcAtomic(0.02));
      return {
        id: "static.grant.session-quota-288",
        specSection: "§5.5",
        level: "MUST",
        status: q === 288 ? "pass" : "fail",
        run: "static",
        evidence: { summary: `quota ${q}` },
      };
    },
  },
  {
    id: "static.hp21.vector-stream",
    specSection: "§5 (hp2.1)",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["hp21-message-watch", "hp21-vector-stream"],
    run: async () => {
      const vectors = loadHp21Vectors();
      if (!vectors.length) {
        return {
          id: "static.hp21.vector-stream",
          specSection: "§5 (hp2.1)",
          level: "MUST",
          status: "skip",
          run: "static",
          evidence: { summary: "no hp2.1 vectors in test-vectors/signatures.json" },
        };
      }
      const v = vectors.find((x) => x.id === "stream-watch-btc10") ?? vectors[0]!;
      const msg = hp21Message(v.txHash, v.route, v.watchId ?? "w_btc_10_1h", v.ts);
      const payloadHex = "0x" + Buffer.from(eip191Hp21(msg)).toString("hex");
      const okMsg = msg === v.messageUtf8 && payloadHex.toLowerCase() === v.messageBytesHex.toLowerCase();
      const addr = await recoverHp21Signer(msg, v.signature);
      return {
        id: "static.hp21.vector-stream",
        specSection: "§5 (hp2.1)",
        level: "MUST",
        status: okMsg && addr === v.expectedRecoveredAddress.toLowerCase() ? "pass" : "fail",
        run: "static",
        evidence: { summary: `hp2.1 recovered ${addr}` },
      };
    },
  },
  {
    id: "static.grant.hp2-only-normative",
    specSection: "§5.6",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-5-6-hp2-only"],
    run: async () => {
      const specPath = join(dirname(fileURLToPath(import.meta.url)), "../../../../../SPEC.md");
      const spec = readFileSync(specPath, "utf8");
      const hp21Required = /New integrations\s+\*\*MUST\*\* use \*\*hp2\.1\*\*/.test(spec);
      const hp1Deprecated = /### 5\.6 hp1 \(deprecated\)/.test(spec) && /grant-hp1-deprecated/.test(spec);
      const clientSrc = readFileSync(
        join(dirname(fileURLToPath(import.meta.url)), "../../client/grade-grant.ts"),
        "utf8",
      );
      const clientHp2Family = clientSrc.includes("hp21") && clientSrc.includes("parseHp2Grant");
      const ok = hp21Required && hp1Deprecated && clientHp2Family;
      return {
        id: "static.grant.hp2-only-normative",
        specSection: "§5.6",
        level: "MUST",
        status: ok ? "pass" : "fail",
        run: "static",
        evidence: { summary: `SPEC §5.6 hp2.1 MUST + client hp2 family ${ok}` },
      };
    },
  },
  {
    id: "static.report.hash-stable",
    specSection: "tooling",
    level: "MUST",
    specVersions: ["1.1"],
    covers: [],
    run: async () => {
      const partial: Omit<ValidateReport, "contentHash"> = {
        $schema: REPORT_SCHEMA as "x403-validate-report/1",
        toolVersion: TOOL_VERSION,
        specVersion: "1.1",
        target: "hash-stability-fixture",
        mode: "sandbox",
        timestamp: "2026-01-01T00:00:00.000Z",
        checks: [
          {
            id: "fixture.check-b",
            specSection: "tooling",
            level: "MUST",
            status: "pass",
            run: "static",
            evidence: { summary: "b" },
          },
          {
            id: "fixture.check-a",
            specSection: "tooling",
            level: "MUST",
            status: "pass",
            run: "static",
            evidence: { summary: "a" },
          },
        ],
        counts: buildCounts([]),
      };
      partial.counts = buildCounts(partial.checks);
      const once = finalizeReport(partial);
      const again = finalizeReport({ ...partial, checks: [...partial.checks] });
      const stable = once.contentHash === again.contentHash && once.contentHash === contentHash(partial);
      return {
        id: "static.report.hash-stable",
        specSection: "tooling",
        level: "MUST",
        status: stable ? "pass" : "fail",
        run: "static",
        evidence: { summary: `report contentHash ${once.contentHash.slice(0, 12)}…` },
      };
    },
  },
];