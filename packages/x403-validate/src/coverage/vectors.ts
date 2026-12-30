/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 */
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export type SignatureVector = {
  id: string;
  txHash: string;
  route: string;
  ts: number;
  messageUtf8: string;
  messageBytesHex: string;
  signature: `0x${string}`;
  expectedRecoveredAddress: string;
  watchId?: string;
  inputRoute?: string;
};

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../../../../");
const vectorsPath = join(repoRoot, "test-vectors/signatures.json");

type RawVectors = {
  vectors?: SignatureVector[];
  schemes?: {
    hp2?: { vectors: SignatureVector[] };
    "hp2.1"?: { vectors: SignatureVector[] };
  };
};

export function loadVectorFile(): RawVectors {
  return JSON.parse(readFileSync(vectorsPath, "utf8")) as RawVectors;
}

export function loadHp2Vectors(): SignatureVector[] {
  const raw = loadVectorFile();
  if (raw.vectors?.length) return raw.vectors;
  return raw.schemes?.hp2?.vectors ?? [];
}

export function loadHp21Vectors(): SignatureVector[] {
  const raw = loadVectorFile();
  return raw.schemes?.["hp2.1"]?.vectors ?? [];
}