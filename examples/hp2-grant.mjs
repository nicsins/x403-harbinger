#!/usr/bin/env node
/**
 * Self-contained hp2 grant example (mirrors docs/IMPLEMENTER-GUIDE.md §5 TypeScript).
 *
 *   node examples/hp2-grant.mjs --vector stream-basic
 *   node examples/hp2-grant.mjs --tx 0x... --route /v1/stream --ts 1700000000 --private-key 0x...
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { privateKeyToAccount } from "viem/accounts";
import { findVector } from "../test-vectors/list-vectors.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export function buildHp2MessageUtf8(txHash, route, ts) {
  return `X403-HP-2 grant\ntx: ${txHash.toLowerCase()}\nroute: ${route}\nts: ${ts}`;
}

export async function buildHp2GrantHeader(txHash, route, ts, privateKey) {
  const payer = privateKeyToAccount(privateKey);
  const message = buildHp2MessageUtf8(txHash, route, ts);
  const sig = await payer.signMessage({ message });
  return `hp2.${txHash}.${ts}.${sig}`;
}

const { values: args } = parseArgs({
  options: {
    vector: { type: "string" },
    tx: { type: "string" },
    route: { type: "string", default: "/v1/stream" },
    ts: { type: "string" },
    "private-key": { type: "string" },
  },
});

async function main() {
  let tx = args.tx;
  let route = args.route;
  let ts = args.ts ? Number(args.ts) : undefined;
  let key = args["private-key"];

  if (args.vector) {
    const doc = JSON.parse(readFileSync(join(root, "test-vectors/signatures.json"), "utf8"));
    const v = findVector(doc, args.vector, "hp2");
    if (!v) throw new Error(`unknown vector ${args.vector}`);
    tx = v.txHash;
    route = v.route;
    ts = v.ts;
    if (!key) {
      key = JSON.parse(readFileSync(join(root, "test-vectors/keys.json"), "utf8")).privateKey;
    }
  }

  if (!tx || ts === undefined || !key) {
    console.error("Usage: hp2-grant.mjs --vector <id>  OR  --tx --ts --private-key [--route]");
    process.exit(2);
  }

  const grant = await buildHp2GrantHeader(tx, route, ts, key);
  const message = buildHp2MessageUtf8(tx, route, ts);
  console.log(JSON.stringify({ grant, messageUtf8: message }, null, 2));
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isCli) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}