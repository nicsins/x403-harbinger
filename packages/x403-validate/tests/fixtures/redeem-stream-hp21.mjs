#!/usr/bin/env node
/** Reference-style client: hp2.1 grant for /v1/stream using sandbox env + test keys. */
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { privateKeyToAccount } from "viem/accounts";

const origin = (process.env.HARBINGER_ORIGIN || process.env.ORIGIN || "").replace(/\/$/, "");
const tx = process.env.HARBINGER_TX_HASH?.trim();
const watch = process.env.HARBINGER_WATCH || "w_test_fast";
if (!origin || !tx) {
  console.error("HARBINGER_ORIGIN and HARBINGER_TX_HASH required");
  process.exit(2);
}
const key = process.env.HP2_GRANT_PRIVATE_KEY || process.env.GRANT_PRIVATE_KEY;
if (!key?.trim()) {
  console.error("HP2_GRANT_PRIVATE_KEY required");
  process.exit(2);
}
const nowMs = Number(process.env.SANDBOX_NOW_MS || Date.now());
const ts = Number(process.env.HARBINGER_GRANT_TS || Math.floor(nowMs / 1000));
const message = `X403-HP-2.1 grant\ntx: ${tx.toLowerCase()}\nroute: /v1/stream\nwatch: ${watch}\nts: ${ts}`;
const account = privateKeyToAccount(key.trim());
const signature = await account.signMessage({ message });
const grant = `hp2.1.${tx}.${ts}.${signature}`;
const r = await fetch(`${origin}/v1/stream`, {
  headers: {
    accept: "application/json",
    "X-Harbinger-Watch": watch,
    "X-Harbinger-Grant": grant,
  },
});
console.log("stream redeem", r.status);
process.exit(r.status === 202 || r.status === 200 ? 0 : 1);