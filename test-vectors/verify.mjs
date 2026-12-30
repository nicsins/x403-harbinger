#!/usr/bin/env node
/**
 * Verify test-vectors/signatures.json (no npm registry required).
 * Run: node test-vectors/verify.mjs
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { hashPersonalMessage, keccak256 } from "./keccak.mjs";
import { verify, Signature } from "./vendor/secp256k1.mjs";

const dir = dirname(fileURLToPath(import.meta.url));
const doc = JSON.parse(readFileSync(join(dir, "signatures.json"), "utf8"));

function hp2Message(txHash, route, ts) {
  let p = route;
  if (p.startsWith("/api/")) p = p.slice(4);
  return `X403-HP-2 grant\ntx: ${txHash.toLowerCase()}\nroute: ${p}\nts: ${ts}`;
}

function hp21Message(txHash, route, watchId, ts) {
  return `X403-HP-2.1 grant\ntx: ${txHash.toLowerCase()}\nroute: ${route}\nwatch: ${watchId}\nts: ${ts}`;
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

function ethAddressFromPub(pub) {
  return "0x" + Buffer.from(keccak256(pub.toRawBytes(false).slice(1)).slice(-20)).toString("hex");
}

function expectedMessage(v) {
  if (v.watchId) return hp21Message(v.txHash, v.route, v.watchId, v.ts);
  return hp2Message(v.txHash, v.route, v.ts);
}

function allVectors() {
  if (doc.schemes) {
    const out = [];
    for (const scheme of Object.keys(doc.schemes)) {
      for (const v of doc.schemes[scheme].vectors) out.push({ scheme, ...v });
    }
    return out;
  }
  return (doc.vectors ?? []).map((v) => ({ scheme: doc.scheme ?? "hp2", ...v }));
}

let failed = 0;
const list = allVectors();
for (const v of list) {
  if (v.scheme === "hp2" || !v.watchId) {
    if (v.inputRoute) {
      const fromInput = hp2Message(v.txHash, v.inputRoute, v.ts);
      if (fromInput !== v.messageUtf8) {
        console.error(`FAIL ${v.scheme} ${v.id}: inputRoute normalization mismatch`);
        failed++;
        continue;
      }
    }
    if (v.inputTxHash) {
      const fromTx = hp2Message(v.inputTxHash, v.route, v.ts);
      if (fromTx !== v.messageUtf8) {
        console.error(`FAIL ${v.scheme} ${v.id}: inputTxHash case normalization mismatch`);
        failed++;
        continue;
      }
    }
  }
  const expected = expectedMessage(v);
  if (v.messageUtf8 !== expected) {
    console.error(`FAIL ${v.scheme} ${v.id}: messageUtf8 mismatch`);
    failed++;
    continue;
  }
  const payload = eip191PayloadUtf8(expected);
  const wantHex = "0x" + payload.toString("hex");
  if (v.messageBytesHex.toLowerCase() !== wantHex.toLowerCase()) {
    console.error(`FAIL ${v.scheme} ${v.id}: messageBytesHex mismatch`);
    failed++;
    continue;
  }
  const digest = hashPersonalMessage(expected);
  try {
    const compact = hexToBytes(v.signature.replace(/^0x/i, "").slice(0, 128));
    const rec = parseInt(v.signature.slice(-2), 16) - 27;
    const sigObj = Signature.fromCompact(compact).addRecoveryBit(rec);
    const pub = sigObj.recoverPublicKey(digest);
    const ethAddr = ethAddressFromPub(pub);
    if (ethAddr.toLowerCase() !== v.expectedRecoveredAddress.toLowerCase()) {
      console.error(`FAIL ${v.scheme} ${v.id}: recovered ${ethAddr} expected ${v.expectedRecoveredAddress}`);
      failed++;
      continue;
    }
    if (!verify(sigObj, digest, pub)) {
      console.error(`FAIL ${v.scheme} ${v.id}: verify failed`);
      failed++;
      continue;
    }
    console.log(`OK ${v.scheme} ${v.id}`);
  } catch (e) {
    console.error(`FAIL ${v.scheme} ${v.id}:`, e);
    failed++;
  }
}

if (failed) process.exit(1);
console.log(`All ${list.length} vectors passed.`);