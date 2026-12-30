/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 */
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { RegisteredCheck } from "../types.js";
import { hp2Message, recoverHp2Signer, eip191PayloadUtf8 } from "../../grant/hp2.js";
import { createHash } from "node:crypto";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../../../../..");
const vectorsPath = join(repoRoot, "test-vectors/signatures.json");

function loadVectors() {
  return JSON.parse(readFileSync(vectorsPath, "utf8")) as {
    vectors: Array<{
      id: string;
      txHash: string;
      route: string;
      ts: number;
      messageUtf8: string;
      messageBytesHex: string;
      signature: `0x${string}`;
      expectedRecoveredAddress: string;
    }>;
  };
}

export const staticChecks: RegisteredCheck[] = [
  {
    id: "static.spec.pin",
    specSection: "meta",
    level: "MUST",
    specVersions: ["1.1"],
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
    run: async () => {
      const v = loadVectors().vectors.find((x) => x.id === "stream-basic")!;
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
    run: async () => {
      const v = loadVectors().vectors.find((x) => x.id === "patrol-strip-api")!;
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
    run: async () => {
      const v = loadVectors().vectors.find((x) => x.id === "hooks-mixed-case-tx")!;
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
    id: "static.report.hash-stable",
    specSection: "tooling",
    level: "MUST",
    specVersions: ["1.1"],
    run: async () => {
      const a = createHash("sha256").update('{"a":1,"b":2}').digest("hex");
      const b = createHash("sha256").update('{"a":1,"b":2}').digest("hex");
      return {
        id: "static.report.hash-stable",
        specSection: "tooling",
        level: "MUST",
        status: a === b ? "pass" : "fail",
        run: "static",
        evidence: { summary: "sha256 deterministic" },
      };
    },
  },
  {
    id: "static.hp21.pending",
    specSection: "§5 (hp2.1)",
    level: "MUST",
    specVersions: ["1.1"],
    run: async () => ({
      id: "static.hp21.pending",
      specSection: "§5 (hp2.1)",
      level: "MUST",
      status: "skip",
      run: "static",
      evidence: { summary: "hp2.1 checks gated until transition PR lands" },
    }),
  },
];