/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 */
import type { RegisteredCheck } from "./types.js";
import { checksV11 } from "./v1.1/index.js";

const ALL: RegisteredCheck[] = [...checksV11];

export function checksForSpec(specVersion: string): RegisteredCheck[] {
  return ALL.filter((c) => c.specVersions.includes(specVersion));
}

export function getCheckById(id: string): RegisteredCheck | undefined {
  return ALL.find((c) => c.id === id);
}

export function allMustCheckIds(specVersion: string): string[] {
  return checksForSpec(specVersion).filter((c) => c.level === "MUST").map((c) => c.id);
}