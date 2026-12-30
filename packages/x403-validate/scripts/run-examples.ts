/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { startSandbox } from "../src/sandbox/server.ts";
import { runClientMode } from "../src/modes/client.ts";
import { loadTestKeys, signHp2 } from "../src/sandbox/helpers.ts";
import { HEADERS } from "../src/constants.ts";

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = join(pkgRoot, "../..");
const reportsDir = join(pkgRoot, "reports/examples");

async function runShell(cmd: string, env: Record<string, string>) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn("bash", ["-lc", cmd], { env: { ...process.env, ...env }, stdio: "inherit" });
    child.on("exit", (c) => (c === 0 ? resolve() : reject(new Error(`exit ${c}`))));
  });
}

async function main() {
  mkdirSync(reportsDir, { recursive: true });
  const sb = await startSandbox();
  const keys = loadTestKeys();
  const tx = "0x" + "bb".repeat(32);
  sb.registerPayment(tx, keys.address, 0.02);
  const env = { ORIGIN: sb.origin, HARBINGER_ORIGIN: sb.origin };

  await runShell(
    `curl -sS -o /tmp/x403-disc.json -w "%{http_code}" "$ORIGIN/.well-known/harbinger" | grep -q 200`,
    env,
  );

  const ts = Math.floor(sb.clock.now() / 1000);
  const grant = await signHp2(keys.privateKey, tx, "/v1/stream", ts);
  await runShell(
    `curl -sS -o /tmp/x403-chal.json -w "%{http_code}" -H "Accept: application/json" -H "X-Harbinger-Watch: w_test_fast" "$ORIGIN/v1/stream" | grep -q 403`,
    env,
  );
  await runShell(
    `curl -sS -o /tmp/x403-open.json -w "%{http_code}" -H "Accept: application/json" -H "X-Harbinger-Watch: w_test_fast" -H "X-Harbinger-Grant: ${grant}" "$ORIGIN/v1/stream" | grep -q 202`,
    env,
  );

  const clientReport = await runClientMode({
    specVersion: "1.1",
    command: ["node", join(repoRoot, "examples/harbinger-client.mjs"), "--origin", sb.origin, "--watch", "w_test_fast", "--tx-hash", tx],
  });
  writeFileSync(join(reportsDir, "harbinger-client.mjs.json"), JSON.stringify(clientReport, null, 2));

  const webhookGrant = await signHp2(keys.privateKey, tx, "/v1/hooks", ts + 1);
  const reg = await fetch(`${sb.origin}/v1/hooks`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [HEADERS.watch]: "w_test_fast",
      [HEADERS.grant]: webhookGrant,
    },
    body: JSON.stringify({ callbackUrl: "https://example.com/hook" }),
  });
  const hook = await reg.json();
  writeFileSync(join(reportsDir, "webhook-register.json"), JSON.stringify(hook, null, 2));

  try {
    await runShell(
      `python3 -c "
from eth_account import Account
from eth_account.messages import encode_defunct
tx='${tx}'
ts=${ts + 2}
msg=f'X403-HP-2 grant\\ntx: {tx.lower()}\\nroute: /v1/stream\\nts: {ts}'
sig=Account.sign_message(encode_defunct(text=msg), '${keys.privateKey}').signature.hex()
print('hp2.'+tx+'.'+str(ts)+'.0x'+sig)
" > /tmp/x403-py-grant.txt`,
      env,
    );
  } catch {
    writeFileSync(join(reportsDir, "python-hp2.skipped"), "eth_account not installed in CI\n");
  }

  await sb.close();
  console.log("example reports written to", reportsDir);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});