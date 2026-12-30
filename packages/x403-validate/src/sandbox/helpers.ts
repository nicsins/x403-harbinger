/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 */
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { signHp21Offline, signHp2Offline } from "../grant/crypto.js";
import { startSandbox, type SandboxHandle } from "./server.js";
import type { CheckContext } from "../checks/types.js";
import type { MutantDefects } from "./grant-gate.js";

const keysPath = join(dirname(fileURLToPath(import.meta.url)), "../../../../test-vectors/keys.json");

export function loadTestKeys() {
  return JSON.parse(readFileSync(keysPath, "utf8")) as { privateKey: `0x${string}`; address: string };
}

export async function signHp2(
  privateKey: `0x${string}`,
  txHash: string,
  route: string,
  ts: number,
): Promise<string> {
  return signHp2Offline(privateKey, txHash, route, ts);
}

export async function signHp21(
  privateKey: `0x${string}`,
  txHash: string,
  route: string,
  watchId: string,
  ts: number,
): Promise<string> {
  return signHp21Offline(privateKey, txHash, route, watchId, ts);
}

/** Use ctx.sandbox when set (mutant runs); otherwise a fresh isolated server per check. */
export async function withSandbox(
  ctx: CheckContext,
  fn: (sb: SandboxHandle) => Promise<void>,
  defects?: MutantDefects,
): Promise<SandboxHandle> {
  if (ctx.sandbox) {
    await fn(ctx.sandbox);
    return ctx.sandbox;
  }
  const mergedDefects = defects ?? ctx.sandboxDefects;
  const sb = await startSandbox(mergedDefects ? { defects: mergedDefects } : {});
  try {
    await fn(sb);
  } finally {
    await sb.close();
  }
  return sb;
}