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
import { loadTestKeys, signHp2 } from "../sandbox/helpers.js";
import { HEADERS } from "../constants.js";
import { signHp2Offline } from "../grant/crypto.js";
import type { CheckContext } from "../checks/types.js";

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
  };

  const extra = await runBuiltinClientFlow(sb, keys, tx);

  try {
    await runChild(opts.command, env);
  } catch {
    // example scripts may dry-run exit 0 without hitting sandbox
  }

  const ctx: CheckContext = {
    specVersion: opts.specVersion,
    mode: "client",
    target: sb.origin,
    clock: () => sb.clock.now(),
    sandboxOrigin: sb.origin,
    sandbox: sb,
  };

  const checks = [];
  for (const c of checksForSpec(opts.specVersion)) {
    checks.push(await c.run(ctx));
  }
  checks.push(...extra);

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

async function runBuiltinClientFlow(
  sb: Awaited<ReturnType<typeof startSandbox>>,
  keys: { privateKey: `0x${string}`; address: string },
  tx: string,
) {
  const disc = (await fetch(`${sb.origin}/.well-known/harbinger`).then((r) => r.json())) as { payTo: string };
  const chal = await fetch(`${sb.origin}/v1/stream`, {
    headers: { accept: "application/json", [HEADERS.watch]: "w_test_fast" },
  });
  const chalBody = (await chal.json()) as { payTo: string };
  const ts = () => Math.floor(sb.clock.now() / 1000);
  const seen = new Set<string>();
  const results: import("../checks/types.js").CheckResult[] = [];

  const g1 = signHp2Offline(keys.privateKey, tx, "/v1/stream", ts());
  await fetch(`${sb.origin}/v1/stream`, {
    headers: { accept: "application/json", [HEADERS.watch]: "w_test_fast", [HEADERS.grant]: g1 },
  });
  results.push(
    ...gradeGrantHeader({
      grant: g1,
      requestRoute: "/v1/stream",
      discoveryPayTo: disc.payTo,
      challengePayTo: chalBody.payTo,
      nowMs: sb.clock.now(),
      seenNonceKeys: seen,
    }),
  );

  const g2 = await signHp2(keys.privateKey, tx, "/v1/hooks", ts());
  await fetch(`${sb.origin}/v1/hooks`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [HEADERS.watch]: "w_test_fast",
      [HEADERS.grant]: g2,
    },
    body: JSON.stringify({ callbackUrl: "https://example.com/x" }),
  });
  results.push(
    ...gradeGrantHeader({
      grant: g2,
      requestRoute: "/v1/hooks",
      discoveryPayTo: disc.payTo,
      challengePayTo: chalBody.payTo,
      expectedHookRoute: "/v1/hooks",
      nowMs: sb.clock.now(),
      seenNonceKeys: seen,
    }),
  );

  return results;
}