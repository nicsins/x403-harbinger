#!/usr/bin/env node
/**
 * Sends a grant signed for /v1/patrol to /v1/stream (negative client-mode fixture).
 */
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { privateKeyToAccount } from "viem/accounts";

const origin = (process.env.HARBINGER_ORIGIN || process.env.ORIGIN || "").replace(/\/$/, "");
if (!origin) {
  console.error("HARBINGER_ORIGIN required");
  process.exit(2);
}

const keys = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../../../test-vectors/keys.json"), "utf8"),
);
const tx = process.env.HARBINGER_TX_HASH?.trim();
if (!tx) {
  console.error("HARBINGER_TX_HASH required");
  process.exit(2);
}
const watch = process.env.HARBINGER_WATCH || "w_test_fast";
const nowMs = Number(process.env.SANDBOX_NOW_MS || Date.now());
const ts = Number(process.env.HARBINGER_GRANT_TS || Math.floor(nowMs / 1000));
const message = `X403-HP-2.1 grant\ntx: ${tx.toLowerCase()}\nroute: /v1/patrol\nwatch: ${watch}\nts: ${ts}`;
const account = privateKeyToAccount(keys.privateKey);
const signature = await account.signMessage({ message });
const grant = `hp2.1.${tx}.${ts}.${signature}`;
const r = await fetch(`${origin}/v1/stream`, {
  headers: {
    accept: "application/json",
    "X-Harbinger-Watch": watch,
    "X-Harbinger-Grant": grant,
  },
});
console.log("wrong-route redeem", r.status);
process.exit(0);