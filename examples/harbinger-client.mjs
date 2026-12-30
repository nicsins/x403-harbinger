#!/usr/bin/env node
/**
 * Minimal Harbinger hp2.1 handshake client.
 * Default: dry-run (discovery + 403 challenge only; no chain writes).
 * --live-pay redeems a grant for a USDC tx you already sent (does not transfer or poll).
 *
 * Usage:
 *   node examples/harbinger-client.mjs --origin https://www.x403-harbinger.com --watch w_btc_10_1h
 *   export HP2_GRANT_PRIVATE_KEY=0x... HARBINGER_TX_HASH=0x...
 *   node examples/harbinger-client.mjs --live-pay
 *   node examples/harbinger-client.mjs --legacy-hp2   # legacy wire format only
 */
import { parseArgs } from "node:util";

const { values: args } = parseArgs({
  options: {
    origin: {
      type: "string",
      default:
        process.env.HARBINGER_ORIGIN?.replace(/\/$/, "") ||
        process.env.ORIGIN?.replace(/\/$/, "") ||
        "https://www.x403-harbinger.com",
    },
    watch: { type: "string", default: "w_btc_10_1h" },
    "live-pay": { type: "boolean", default: false },
    "legacy-hp2": { type: "boolean", default: false },
  },
});

const ORIGIN = args.origin.replace(/\/$/, "");
const WATCH = args.watch;

async function discover() {
  const r = await fetch(`${ORIGIN}/.well-known/harbinger`, { headers: { accept: "application/json" } });
  if (!r.ok) throw new Error(`discovery ${r.status}`);
  return r.json();
}

async function challenge() {
  const r = await fetch(`${ORIGIN}/v1/stream`, {
    headers: { accept: "application/json", "X-Harbinger-Watch": WATCH },
  });
  const body = await r.json();
  return { status: r.status, headers: r.headers, body };
}

function hp21Message(txHash, route, watchId, ts) {
  return `X403-HP-2.1 grant\ntx: ${txHash.toLowerCase()}\nroute: ${route}\nwatch: ${watchId}\nts: ${ts}`;
}

function hp2Message(txHash, route, ts) {
  return `X403-HP-2 grant\ntx: ${txHash.toLowerCase()}\nroute: ${route}\nts: ${ts}`;
}

const legacyHp2 = () => Boolean(args["legacy-hp2"]) || process.env.LEGACY_HP2 === "1";

async function main() {
  const disc = await discover();
  console.log("discovery payTo", disc.payTo, "usdc", disc.grant?.usdc);

  const ch = await challenge();
  console.log("challenge", ch.status, ch.body?.forbidden, "price", ch.body?.price);
  if (disc.payTo !== ch.body?.payTo) {
    console.error("payTo mismatch discovery vs challenge");
    process.exit(1);
  }

  if (!args["live-pay"]) {
    const ts = process.env.HARBINGER_GRANT_TS
      ? Number(process.env.HARBINGER_GRANT_TS)
      : Math.floor(Date.now() / 1000);
    const fakeTx = process.env.HARBINGER_TX_HASH ?? "0x" + "22".repeat(32);
    console.log("\n[dry-run] Would pay USDC to", disc.payTo, "for", ch.body?.price);
    const msg = legacyHp2()
      ? hp2Message(fakeTx, "/v1/stream", ts)
      : hp21Message(fakeTx, "/v1/stream", WATCH, ts);
    console.log(`[dry-run] sign message (${legacyHp2() ? "legacy hp2" : "hp2.1"}):\n` + msg);
    console.log("[dry-run] Then GET /v1/stream with X-Harbinger-Grant and poll with fresh signatures.");
    console.log("\nPass --live-pay with HP2_GRANT_PRIVATE_KEY and HARBINGER_TX_HASH after you send USDC yourself (not run in QA).");
    return;
  }

  const privateKey = process.env.HP2_GRANT_PRIVATE_KEY || process.env.GRANT_PRIVATE_KEY;
  const txHash = process.env.HARBINGER_TX_HASH;
  if (!privateKey?.trim() || !txHash?.trim()) {
    console.error("--live-pay requires HP2_GRANT_PRIVATE_KEY and HARBINGER_TX_HASH (send USDC yourself first)");
    process.exit(1);
  }
  const { privateKeyToAccount } = await import("viem/accounts");
  const account = privateKeyToAccount(privateKey.trim());
  const ts = process.env.HARBINGER_GRANT_TS
    ? Number(process.env.HARBINGER_GRANT_TS)
    : Math.floor(Date.now() / 1000);
  const legacy = legacyHp2();
  const message = legacy
    ? hp2Message(txHash.trim(), "/v1/stream", ts)
    : hp21Message(txHash.trim(), "/v1/stream", WATCH, ts);
  const signature = await account.signMessage({ message });
  const grant = legacy
    ? `hp2.${txHash.trim()}.${ts}.${signature}`
    : `hp2.1.${txHash.trim()}.${ts}.${signature}`;
  const r = await fetch(`${ORIGIN}/v1/stream`, {
    headers: {
      accept: "application/json",
      "X-Harbinger-Watch": WATCH,
      "X-Harbinger-Grant": grant,
    },
  });
  console.log("open", r.status, await r.json());
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});