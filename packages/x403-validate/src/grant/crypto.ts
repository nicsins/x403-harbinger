/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 * Offline ECDSA (EIP-191) using repo test-vectors tooling — no npm registry required.
 */
import { createHmac } from "node:crypto";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { hp2Message } from "./hp2.js";
import { hp21Message } from "./hp21.js";

function resolveTestVectorsDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(here, "../../../..", "test-vectors"),
    join(here, "../../../../test-vectors"),
    join(process.cwd(), "test-vectors"),
    join(process.cwd(), "../../test-vectors"),
  ];
  for (const dir of candidates) {
    if (!existsSync(join(dir, "keccak.mjs"))) continue;
    if (existsSync(join(dir, "vendor/secp256k1.js")) || existsSync(join(dir, "vendor/secp256k1.mjs"))) return dir;
  }
  throw new Error("test-vectors (keccak.mjs, vendor/secp256k1) not found from validate grant/crypto");
}

function resolveSecpPath(vectorsDir: string): string {
  const js = join(vectorsDir, "vendor/secp256k1.js");
  if (existsSync(js)) return js;
  const mjs = join(vectorsDir, "vendor/secp256k1.mjs");
  if (existsSync(mjs)) return mjs;
  throw new Error("vendor/secp256k1.{js,mjs} missing under test-vectors");
}

const require = createRequire(import.meta.url);
const vectorsDir = resolveTestVectorsDir();
const keccakPath = join(vectorsDir, "keccak.mjs");
const secpPath = resolveSecpPath(vectorsDir);

type KeccakModule = {
  hashPersonalMessage: (message: string) => Uint8Array;
  keccak256: (data: Uint8Array) => Uint8Array;
};
type SecpPub = { toRawBytes: (compressed: boolean) => Uint8Array };
type SecpSig = { r: bigint; s: bigint; recovery?: number };
type SecpModule = {
  utils: { precompute: () => void };
  etc: { hmacSha256Sync: (key: Uint8Array, ...msgs: Uint8Array[]) => Uint8Array };
  Signature: {
    fromCompact: (compact: Uint8Array) => {
      addRecoveryBit: (rec: number) => { recoverPublicKey: (digest: Uint8Array) => SecpPub };
    };
    prototype: { recoverPublicKey: (digest: Uint8Array) => SecpPub };
  };
  sign: (digest: Uint8Array, sk: Uint8Array) => SecpSig;
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { hashPersonalMessage, keccak256 } = require(keccakPath) as KeccakModule;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const secp = require(secpPath) as SecpModule;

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

const SECP_N = BigInt("0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141");
const SECP_N_HALF = SECP_N / 2n;

function ethSignature(sig: ReturnType<typeof secp.sign>): string {
  const v = 27 + (sig.recovery ?? 0);
  return `0x${pad32(sig.r)}${pad32(sig.s)}${v.toString(16).padStart(2, "0")}`;
}

/** Canonical ECDSA wire form: low-s and v ∈ {27,28} (EIP-2 style). */
export function canonicalGrantSignatureHex(signature: string): string {
  const h = signature.replace(/^0x/i, "");
  if (h.length < 130) return signature.toLowerCase();
  const r = h.slice(0, 64);
  let s = BigInt("0x" + h.slice(64, 128));
  let v = parseInt(h.slice(128, 130), 16);
  if (s > SECP_N_HALF) {
    s = SECP_N - s;
    v = v === 27 ? 28 : v === 28 ? 27 : v;
  }
  if (v !== 27 && v !== 28) {
    v = 27 + (v % 2);
  }
  return `0x${r}${pad32(s)}${v.toString(16).padStart(2, "0")}`.toLowerCase();
}

/** Derive an alternate high-s malleated form that still verifies for the same digest. */
export function malleateSignatureHighS(signature: string): string | null {
  const canon = canonicalGrantSignatureHex(signature);
  const h = canon.replace(/^0x/i, "");
  const s = BigInt("0x" + h.slice(64, 128));
  if (s <= 0n || s >= SECP_N) return null;
  const highS = SECP_N - s;
  const v = parseInt(h.slice(128, 130), 16);
  const vFlip = v === 27 ? 28 : 27;
  return `0x${h.slice(0, 64)}${pad32(highS)}${vFlip.toString(16).padStart(2, "0")}`;
}

export function signatureNonceKey(txHash: string, signature: string, canonical: boolean): string {
  const sig = canonical ? canonicalGrantSignatureHex(signature) : signature.toLowerCase();
  return `${txHash.toLowerCase()}:${sig}`;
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

export function signHp21Offline(
  privateKeyHex: `0x${string}`,
  txHash: string,
  route: string,
  watchId: string,
  ts: number,
): string {
  const message = hp21Message(txHash, route, watchId, ts);
  const digest = hashPersonalMessage(message);
  const sk = hexToBytes(privateKeyHex);
  const sig = secp.sign(digest, sk);
  return `hp2.1.${txHash}.${ts}.${ethSignature(sig)}`;
}