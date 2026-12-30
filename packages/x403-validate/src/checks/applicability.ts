/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 */
import type { CheckApplicability, CheckContext, RegisteredCheck } from "./types.js";

export type { CheckApplicability };

export function resolveApplicability(c: RegisteredCheck): CheckApplicability {
  if (c.applicability) return c.applicability;
  if (c.id.startsWith("static.")) {
    return { referenceSandbox: false, mutantSandbox: false, liveServer: false, staticOnly: true };
  }
  if (c.id.startsWith("server.")) {
    return { referenceSandbox: false, mutantSandbox: false, liveServer: true, staticOnly: false };
  }
  if (c.id.startsWith("sandbox.")) {
    const staticRun = c.id.includes(".static.");
    return {
      referenceSandbox: !staticRun,
      mutantSandbox: !staticRun,
      liveServer: false,
      staticOnly: staticRun,
    };
  }
  return { referenceSandbox: false, mutantSandbox: false, liveServer: false, staticOnly: false };
}

export function shouldRunSandboxCheck(ctx: CheckContext, c: RegisteredCheck): boolean {
  const a = resolveApplicability(c);
  if (ctx.sandboxDefects) return a.mutantSandbox;
  if (ctx.mode === "server") return a.liveServer;
  if (ctx.mode === "static") return a.staticOnly;
  return a.referenceSandbox;
}

export function sandboxUnavailableResult(
  c: RegisteredCheck,
  summary: string,
): import("./types.js").CheckResult {
  return {
    id: c.id,
    specSection: c.specSection,
    level: c.level,
    status: "n/a",
    run: "sandbox",
    evidence: { summary },
  };
}