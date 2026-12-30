#!/usr/bin/env node
/**
 * Regenerate signature test vectors (no npm registry required).
 * Run: node test-vectors/generate.mjs
 */
import { createHmac } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hashPersonalMessage, keccak256 } from "./keccak.mjs";
import * as secp from "./vendor/secp256k1.mjs";

const { getPublicKey, sign, utils } = secp;
utils.precompute();
secp.etc.hmacSha256Sync = (key, ...msgs) => {
  const h = createHmac("sha256", Buffer.from(key));
  for (const m of msgs) h.update(Buffer.from(m));
  return new Uint8Array(h.digest());
};

const dir = dirname(fileURLToPath(import.meta.url));
const keys = JSON.parse(readFileSync(join(dir, "keys.json"), "utf8"));

function hp2Message(txHash, route, ts) {
  let p = route;
  if (p.startsWith("/api/")) p = p.slice(4);
  return `X403-HP-2 grant\ntx: ${txHash.toLowerCase()}\nroute: ${p}\nts: ${ts}`;
}

function hp21Message(txHash, route, watchId, ts) {
  let p = route;
  if (p.startsWith("/api/")) p = p.slice(4);
  return `X403-HP-2.1 grant\ntx: ${txHash.toLowerCase()}\nroute: ${p}\nwatch: ${watchId}\nts: ${ts}`;
}

function eip191PayloadUtf8(message) {
  const msgBytes = Buffer.from(message, "utf8");
  const prefix = Buffer.from(`\x19Ethereum Signed Message:\n${msgBytes.length}`, "utf8");
  return Buffer.concat([prefix, msgBytes]);
}

function hexToBytes(hex) {
  const h = hex.replace(/^0x/i, "");
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function bytesToHex(b) {
  return "0x" + Buffer.from(b).toString("hex");
}

function pad32(n) {
  return n.toString(16).padStart(64, "0");
}

function ethSignature(sig) {
  const v = 27 + (sig.recovery ?? 0);
  return `0x${pad32(sig.r)}${pad32(sig.s)}${v.toString(16).padStart(2, "0")}`;
}

const priv = hexToBytes(keys.privateKey);
const pubkey = getPublicKey(priv, false);
const signer = "0x" + Buffer.from(keccak256(pubkey.slice(1)).slice(-20)).toString("hex");

const hp2Cases = [
  { id: "stream-basic", txHash: "0x" + "11".repeat(32), route: "/v1/stream", ts: 1_700_000_000 },
  { id: "patrol-strip-api", txHash: "0x" + "aa".repeat(32), route: "/api/v1/patrol", ts: 1_700_000_001 },
  {
    id: "hooks-mixed-case-tx",
    txHash: "0xAbCdEf" + "ab".repeat(29),
    route: "/v1/hooks",
    ts: 1_731_000_000,
  },
];

const hp21Cases = [
  {
    id: "stream-watch-btc10",
    txHash: "0x" + "22".repeat(32),
    route: "/v1/stream",
    watchId: "w_btc_10_1h",
    ts: 1_700_000_100,
  },
  {
    id: "patrol-watch-fx",
    txHash: "0x" + "33".repeat(32),
    route: "/api/v1/patrol",
    watchId: "w_fx_dollar_bid",
    ts: 1_700_000_101,
  },
];

const eip191Note =
  "personal_sign hashes keccak256(UTF-8 bytes of 0x19 + 'Ethereum Signed Message:\\n' + decimalString(message.length) + messageUtf8). Lines are LF-separated.";

function signVector(c, message) {
  const routeCanon = c.route.startsWith("/api/") ? c.route.slice(4) : c.route;
  const digest = hashPersonalMessage(message);
  const sig = sign(digest, priv);
  return {
    id: c.id,
    signer,
    ...(c.route !== routeCanon ? { inputRoute: c.route } : {}),
    ...(c.txHash !== c.txHash.toLowerCase() ? { inputTxHash: c.txHash } : {}),
    txHash: c.txHash.toLowerCase(),
    route: routeCanon,
    ...(c.watchId ? { watchId: c.watchId } : {}),
    ts: c.ts,
    messageUtf8: message,
    messageBytesHex: bytesToHex(eip191PayloadUtf8(message)),
    signature: ethSignature(sig),
    expectedRecoveredAddress: signer,
  };
}

const hp2Vectors = hp2Cases.map((c) => signVector(c, hp2Message(c.txHash, c.route, c.ts)));
const hp21Vectors = hp21Cases.map((c) =>
  signVector(c, hp21Message(c.txHash, c.route, c.watchId, c.ts)),
);

writeFileSync(
  join(dir, "signatures.json"),
  `${JSON.stringify(
    {
      document: "X403-HP-2",
      schemes: {
        hp2: {
          note: "Legacy transition; message omits watch.",
          eip191Note: `${eip191Note} messageUtf8 is exactly hp2Message().`,
          vectors: hp2Vectors,
        },
        "hp2.1": {
          note: "Production; watch id in signed message.",
          eip191Note: `${eip191Note} messageUtf8 is exactly hp21Message().`,
          vectors: hp21Vectors,
        },
      },
      keySource: "test-vectors/keys.json",
    },
    null,
    2,
  )}\n`,
);
console.log(`Wrote ${hp2Vectors.length} hp2 + ${hp21Vectors.length} hp2.1 vectors (signer ${signer})`);