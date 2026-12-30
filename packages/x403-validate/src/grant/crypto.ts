/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 * Offline ECDSA (EIP-191) using repo test-vectors tooling — no npm registry required.
 */
import { createHmac } from "node:crypto";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { hp2Message } from "./hp2.js";

const require = createRequire(import.meta.url);
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const keccakPath = join(repoRoot, "test-vectors/keccak.mjs");
const secpPath = join(repoRoot, "test-vectors/vendor/secp256k1.js");

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { hashPersonalMessage, keccak256 } = require(keccakPath) as typeof import("../../../../../test-vectors/keccak.mjs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const secp = require(secpPath) as typeof import("../../../../../test-vectors/vendor/secp256k1.js");

secp.utils.precompute();
secp.etc.hmacSha256Sync = (key: Uint8Array, ...msgs: Uint8Array[]) => {
  const h = createHmac("sha256", Buffer.from(key));
  for (const m of msgs) h.update(Buffer.from(m));
  return new Uint8Array(h.digest());
};

function hexToBytes(hex: string): Uint8Array {
  const h = hex.replace(/^0x/i, "");
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function ethAddressFromPub(pub: ReturnType<typeof secp.Signature.prototype.recoverPublicKey>): string {
  return "0x" + Buffer.from(keccak256(pub.toRawBytes(false).slice(1)).slice(-20)).toString("hex");
}

export function recoverSignerAddress(message: string, signature: string): string | null {
  try {
    const digest = hashPersonalMessage(message);
    const compact = hexToBytes(signature.replace(/^0x/i, "").slice(0, 128));
    const rec = parseInt(signature.slice(-2), 16) - 27;
    const sigObj = secp.Signature.fromCompact(compact).addRecoveryBit(rec);
    const pub = sigObj.recoverPublicKey(digest);
    return ethAddressFromPub(pub).toLowerCase();
  } catch {
    return null;
  }
}

function pad32(n: bigint): string {
  return n.toString(16).padStart(64, "0");
}

function ethSignature(sig: ReturnType<typeof secp.sign>): string {
  const v = 27 + (sig.recovery ?? 0);
  return `0x${pad32(sig.r)}${pad32(sig.s)}${v.toString(16).padStart(2, "0")}`;
}

export function signHp2Offline(
  privateKeyHex: `0x${string}`,
  txHash: string,
  route: string,
  ts: number,
): string {
  const message = hp2Message(txHash, route, ts);
  const digest = hashPersonalMessage(message);
  const sk = hexToBytes(privateKeyHex);
  const sig = secp.sign(digest, sk);
  return `hp2.${txHash}.${ts}.${ethSignature(sig)}`;
}