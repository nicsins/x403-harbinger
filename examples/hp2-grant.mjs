#!/usr/bin/env node
/**
 * Self-contained hp2.1 grant example (mirrors docs/IMPLEMENTER-GUIDE.md §5 TypeScript).
 * Default: production hp2.1 (watch in signed message). Legacy hp2: --legacy-hp2 or LEGACY_HP2=1.
 *
 * Private key: set HP2_GRANT_PRIVATE_KEY (or GRANT_PRIVATE_KEY), never pass on the CLI (ps/history leak).
 *
 *   export HP2_GRANT_PRIVATE_KEY=0x...
 *   node examples/hp2-grant.mjs --vector stream-watch-btc10
 *   node examples/hp2-grant.mjs --legacy-hp2 --vector stream-basic
 *   node examples/hp2-grant.mjs --tx 0x... --watch w_btc_10_1h --route /v1/stream --ts 1700000000
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { privateKeyToAccount } from "viem/accounts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export function resolveGrantPrivateKey() {
  const key = process.env.HP2_GRANT_PRIVATE_KEY || process.env.GRANT_PRIVATE_KEY;
  if (!key?.trim()) {
    throw new Error("Set HP2_GRANT_PRIVATE_KEY (or GRANT_PRIVATE_KEY) in the environment.");
  }
  return key.trim();
}

export function buildHp21MessageUtf8(txHash, route, watchId, ts) {
  return `X403-HP-2.1 grant\ntx: ${txHash.toLowerCase()}\nroute: ${route}\nwatch: ${watchId}\nts: ${ts}`;
}

export async function buildHp21GrantHeader(txHash, route, watchId, ts, privateKey) {
  const payer = privateKeyToAccount(privateKey);
  const message = buildHp21MessageUtf8(txHash, route, watchId, ts);
  const sig = await payer.signMessage({ message });
  return `hp2.1.${txHash}.${ts}.${sig}`;
}

/** Legacy transition — hp2 (watch omitted from message). */
export function buildHp2MessageUtf8(txHash, route, ts) {
  return `X403-HP-2 grant\ntx: ${txHash.toLowerCase()}\nroute: ${route}\nts: ${ts}`;
}

export async function buildHp2GrantHeader(txHash, route, ts, privateKey) {
  const payer = privateKeyToAccount(privateKey);
  const message = buildHp2MessageUtf8(txHash, route, ts);
  const sig = await payer.signMessage({ message });
  return `hp2.${txHash}.${ts}.${sig}`;
}

function loadVectorsDoc() {
  return JSON.parse(readFileSync(join(root, "test-vectors/signatures.json"), "utf8"));
}

export function findVector(id, legacy) {
  const doc = loadVectorsDoc();
  const scheme = legacy ? "hp2" : "hp2.1";
  const v = doc.schemes?.[scheme]?.vectors?.find((x) => x.id === id);
  if (!v) throw new Error(`unknown ${scheme} vector ${id}`);
  return v;
}

function legacyMode(values) {
  return Boolean(values["legacy-hp2"]) || process.env.LEGACY_HP2 === "1";
}

const { values: args } = parseArgs({
  options: {
    vector: { type: "string" },
    tx: { type: "string" },
    route: { type: "string", default: "/v1/stream" },
    watch: { type: "string", default: "w_btc_10_1h" },
    ts: { type: "string" },
    "legacy-hp2": { type: "boolean", default: false },
  },
});

async function main() {
  const legacy = legacyMode(args);
  let tx = args.tx;
  let route = args.route;
  let watchId = args.watch;
  let ts = args.ts ? Number(args.ts) : undefined;
  let key;

  if (args.vector) {
    const v = findVector(args.vector, legacy);
    tx = v.txHash;
    route = v.route;
    ts = v.ts;
    if (v.watchId) watchId = v.watchId;
    key = JSON.parse(readFileSync(join(root, "test-vectors/keys.json"), "utf8")).privateKey;
  } else {
    try {
      key = resolveGrantPrivateKey();
    } catch (e) {
      console.error(e instanceof Error ? e.message : e);
      console.error("Usage: hp2-grant.mjs [--vector stream-watch-btc10]  OR  HP2_GRANT_PRIVATE_KEY=0x... hp2-grant.mjs --tx ... --ts ...");
      console.error("       hp2-grant.mjs --legacy-hp2 --vector stream-basic   # legacy hp2 only");
      process.exit(2);
    }
  }

  if (!tx || ts === undefined || !key) {
    console.error("Usage: hp2-grant.mjs [--vector stream-watch-btc10]  OR  HP2_GRANT_PRIVATE_KEY=0x... --tx --ts [--watch] [--route]");
    process.exit(2);
  }

  if (legacy) {
    const grant = await buildHp2GrantHeader(tx, route, ts, key);
    const message = buildHp2MessageUtf8(tx, route, ts);
    console.log(JSON.stringify({ scheme: "hp2", grant, messageUtf8: message }, null, 2));
    return;
  }

  const grant = await buildHp21GrantHeader(tx, route, watchId, ts, key);
  const message = buildHp21MessageUtf8(tx, route, watchId, ts);
  console.log(JSON.stringify({ scheme: "hp2.1", watchId, grant, messageUtf8: message }, null, 2));
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isCli) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}