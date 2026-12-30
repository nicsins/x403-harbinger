/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 */
import { spawn } from "node:child_process";
import { startSandbox } from "../sandbox/server.js";
import { checksForSpec } from "../checks/registry.js";
import { buildCounts, finalizeReport, type ValidateReport } from "../report/canonical.js";
import { TOOL_VERSION, REPORT_SCHEMA } from "../version.js";
import { gradeGrantHeader } from "../client/grade-grant.js";
import { loadTestKeys } from "../sandbox/helpers.js";
import { HEADERS } from "../constants.js";
import { parseHp21Grant } from "../grant/hp21.js";
import { parseHp2Grant } from "../grant/hp2.js";
import type { CheckContext, CheckResult } from "../checks/types.js";

function txHashFromGrantHeader(grant: string): string | null {
  const hp21 = parseHp21Grant(grant);
  if (hp21) return hp21.txHash;
  const hp2 = parseHp2Grant(grant);
  return hp2?.txHash ?? null;
}

export async function runClientMode(opts: {
  specVersion: string;
  command: string[];
}): Promise<ValidateReport> {
  const sb = await startSandbox();
  const keys = loadTestKeys();
  const tx = "0x" + "aa".repeat(32);
  sb.registerPayment(tx, keys.address, 0.02);

  const env = {
    ...process.env,
    HARBINGER_ORIGIN: sb.origin,
    ORIGIN: sb.origin,
    X403_VALIDATE_ORIGIN: sb.origin,
    HARBINGER_TX_HASH: tx,
    HARBINGER_WATCH: "w_test_fast",
    SANDBOX_NOW_MS: String(sb.clock.now()),
    HARBINGER_GRANT_TS: String(Math.floor(sb.clock.now() / 1000)),
    HP2_GRANT_PRIVATE_KEY: keys.privateKey,
    GRANT_PRIVATE_KEY: keys.privateKey,
  };

  sb.clearRequestLog();

  let childExitError: string | undefined;
  try {
    await runChild(opts.command, env);
  } catch (e) {
    childExitError = e instanceof Error ? e.message : String(e);
  }

  const disc = (await fetch(`${sb.origin}/.well-known/harbinger`).then((r) => r.json())) as {
    payTo: string;
  };
  const chal = await fetch(`${sb.origin}/v1/stream`, {
    headers: { accept: "application/json", [HEADERS.watch]: "w_test_fast" },
  });
  const chalBody = (await chal.json()) as { payTo: string };

  const clientChecks: CheckResult[] = [];

  if (childExitError) {
    clientChecks.push({
      id: "client.process.exit",
      specSection: "§5",
      level: "MUST",
      status: "fail",
      run: "sandbox",
      reasonCode: "client-exit-nonzero",
      evidence: { summary: childExitError },
    });
  }

  const grantRequests = sb.requestLog.filter((e) => e.grant);
  if (grantRequests.length === 0) {
    clientChecks.push({
      id: "client.grant.requests",
      specSection: "§5",
      level: "MUST",
      status: "fail",
      run: "sandbox",
      reasonCode: "client-no-requests",
      evidence: { summary: "child made no requests with X-Harbinger-Grant" },
    });
  }

  const seen = new Set<string>();
  for (const req of grantRequests) {
    const grant = req.grant!;
    const txHash = txHashFromGrantHeader(grant);
    const expectedPayer = txHash ? sb.payerForTx(txHash) : null;
    clientChecks.push(
      ...gradeGrantHeader({
        grant,
        requestRoute: req.path,
        watchId: req.watch ?? undefined,
        discoveryPayTo: disc.payTo,
        challengePayTo: chalBody.payTo,
        expectedPayer: expectedPayer ?? undefined,
        expectedHookRoute: req.path === "/v1/hooks" ? "/v1/hooks" : undefined,
        nowMs: sb.clock.now(),
        seenNonceKeys: seen,
      }),
    );
  }

  const ctx: CheckContext = {
    specVersion: opts.specVersion,
    mode: "client",
    target: sb.origin,
    clock: () => sb.clock.now(),
    sandboxOrigin: sb.origin,
    sandbox: sb,
  };

  const checks: CheckResult[] = [...clientChecks];
  for (const c of checksForSpec(opts.specVersion)) {
    checks.push(await c.run(ctx));
  }

  await sb.close();

  return finalizeReport({
    $schema: REPORT_SCHEMA as "x403-validate-report/1",
    toolVersion: TOOL_VERSION,
    specVersion: opts.specVersion,
    target: sb.origin,
    mode: "client",
    timestamp: new Date().toISOString(),
    checks,
    counts: buildCounts(checks),
  });
}

async function runChild(command: string[], env: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((resolve, reject) => {
    const [exe, ...args] = command;
    const child = spawn(exe!, args, { env, stdio: "inherit", shell: false });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`client exited ${code}`));
    });
  });
}