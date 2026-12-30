/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 */
import { checksForSpec } from "./checks/registry.js";
import type { CheckContext, CheckResult } from "./checks/types.js";
import { buildCounts, finalizeReport, type ValidateReport } from "./report/canonical.js";
import { TOOL_VERSION, REPORT_SCHEMA } from "./version.js";
import { startSandbox, type SandboxHandle } from "./sandbox/server.js";

export type RunOptions = {
  specVersion: string;
  mode: "sandbox" | "server" | "client" | "static";
  target: string;
  extraChecks?: CheckResult[];
};

export async function runValidation(opts: RunOptions): Promise<ValidateReport> {
  let sandbox: SandboxHandle | undefined;
  let sandboxOrigin: string | undefined;
  if (opts.mode === "sandbox") {
    sandbox = await startSandbox();
    sandboxOrigin = sandbox.origin;
  } else if (opts.mode === "client") {
    sandboxOrigin = opts.target.startsWith("http") ? opts.target : undefined;
  }

  const ctx: CheckContext = {
    specVersion: opts.specVersion,
    mode: opts.mode,
    target: opts.target,
    clock: sandbox ? () => sandbox!.clock.now() : () => Date.now(),
    sandboxOrigin,
    fetchLive:
      opts.mode === "server"
        ? async (path, init) => {
            const base = opts.target.replace(/\/$/, "");
            return fetch(`${base}${path}`, init);
          }
        : undefined,
  };

  const checks: CheckResult[] = [];
  for (const c of checksForSpec(opts.specVersion)) {
    const result = await c.run(ctx);
    checks.push(result);
  }
  if (opts.extraChecks?.length) checks.push(...opts.extraChecks);

  if (sandbox) await sandbox.close();

  const timestamp = new Date().toISOString();
  const partial = {
    $schema: REPORT_SCHEMA as "x403-validate-report/1",
    toolVersion: TOOL_VERSION,
    specVersion: opts.specVersion,
    target: opts.target,
    mode: opts.mode,
    timestamp,
    checks,
    counts: buildCounts(checks),
  };
  return finalizeReport(partial);
}