#!/usr/bin/env node
/** Legacy hp2 grant for /v1/stream (stream-basic style). */
import { privateKeyToAccount } from "viem/accounts";

const origin = (process.env.HARBINGER_ORIGIN || process.env.ORIGIN || "").replace(/\/$/, "");
const tx = process.env.HARBINGER_TX_HASH?.trim();
const watch = process.env.HARBINGER_WATCH || "w_test_fast";
if (!origin || !tx) process.exit(2);
const key = process.env.HP2_GRANT_PRIVATE_KEY || process.env.GRANT_PRIVATE_KEY;
if (!key?.trim()) process.exit(2);
const ts = Number(process.env.HARBINGER_GRANT_TS || Math.floor(Number(process.env.SANDBOX_NOW_MS || Date.now()) / 1000));
const message = `X403-HP-2 grant\ntx: ${tx.toLowerCase()}\nroute: /v1/stream\nts: ${ts}`;
const account = privateKeyToAccount(key.trim());
const signature = await account.signMessage({ message });
const grant = `hp2.${tx}.${ts}.${signature}`;
const r = await fetch(`${origin}/v1/stream`, {
  headers: {
    accept: "application/json",
    "X-Harbinger-Watch": watch,
    "X-Harbinger-Grant": grant,
  },
});
console.log("stream redeem hp2", r.status);
process.exit(r.status === 202 || r.status === 200 ? 0 : 1);