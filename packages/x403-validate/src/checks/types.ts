/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 */
export type SpecLevel = "MUST" | "SHOULD" | "MAY";
export type CheckStatus = "pass" | "fail" | "skip" | "n/a";
export type RunKind = "live" | "sandbox" | "static";

export type CheckEvidence = {
  summary: string;
  request?: string;
  response?: string;
  detail?: string;
};

export type CheckResult = {
  id: string;
  specSection: string;
  level: SpecLevel;
  status: CheckStatus;
  run: RunKind;
  reasonCode?: string;
  evidence?: CheckEvidence;
};

export type CheckApplicability = {
  referenceSandbox: boolean;
  mutantSandbox: boolean;
  liveServer: boolean;
  staticOnly: boolean;
};

import type { SandboxHandle } from "../sandbox/server.js";
import type { MutantDefects } from "../sandbox/grant-gate.js";

export type CheckContext = {
  specVersion: string;
  mode: "sandbox" | "server" | "client" | "static";
  target: string;
  clock: () => number;
  sandboxOrigin?: string;
  sandbox?: SandboxHandle;
  /** When set, each check spawns an isolated sandbox with these defects (mutation suite). */
  sandboxDefects?: MutantDefects;
  fetchLive?: (path: string, init?: RequestInit) => Promise<Response>;
};

export type RegisteredCheck = {
  id: string;
  specSection: string;
  level: SpecLevel;
  specVersions: string[];
  /** Statement ids from src/coverage/statements-v1.1.json */
  covers: string[];
  /** Mutant ids that must fail this check (filled by mutation suite). */
  killedByMutants?: string[];
  /** Override run-context defaults (see checks/applicability.ts). */
  applicability?: CheckApplicability;
  /** Live failure is a known prod gap until the service PR lands; does not fail the CLI exit code. */
  deferFailUntilService?: boolean;
  run: (ctx: CheckContext) => Promise<CheckResult>;
};