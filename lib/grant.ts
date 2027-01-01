/**
 * Base USDC grant verification, bound to one watch.
 * - hp2 (X403-HP-2): hp2.<txHash>.<unixSeconds>.<signature>. The signer must be the payer: the `from` of a
 *   USDC Transfer to the treasury in that tx that alone meets the watch price (not tx.from, which is a
 *   bundler for smart wallets). Verified with viem verifyMessage (EOA, ERC-1271, ERC-6492).
 * - hp1 (deprecated): hp1.<txHash>. Bearer tx hash; replayable by anyone reading the chain.
 *   Accepted only until HP1_SUNSET (default DEFAULT_HP1_SUNSET).
 */
import { createPublicClient, http, keccak256, toBytes, type Hex } from "viem";
import { base } from "viem/chains";
import { LEGACY_PAY_TO, TREASURY_ADDRESS, legacyMaxBlock } from "./treasury";
import { nowMs } from "./clock";
import { grantStoreFromEnv, type GrantBinding, type GrantStore } from "./grant-store";
import { isProductionEnv } from "./env";

export const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
export const TRANSFER_TOPIC0 =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
/** Floor for watch-less crawl grants only. Watch-bound grants must pay the watch's priceUsdc. */
export const MIN_GRANT_USDC = 0.02;
export const DEMO_GRANT = "hp1.demo";
/** The only payTo ever advertised (env TREASURY_ADDRESS). */
export const PAY_TO = TREASURY_ADDRESS;
/** Legacy payTo: accepted ONLY when verifying already-settled receipts. Never advertised. */
export { LEGACY_PAY_TO };

const HOUR_MS = 60 * 60 * 1000;

/**
 * PROPOSED grant policy (needs Nic's sign-off before deploy).
 *
 * SPEC §10: per-ping = charge when the watch fires; session = one grant covers a
 * period, pings included. A tx is bound to the first watch it is redeemed on.
 *
 * - per-ping: one ping per priceUsdc paid: uses = floor(paid / price), capped at
 *   maxUses (so one large settle can't mint an unbounded run). An exact-price
 *   payment buys exactly 1 ping. Unused pings expire ttlMs after first redemption.
 * - session: one grant covers ttlMs (24h) from first redemption; fair-use cap of
 *   maxUses requests (288 = one per 5 min over 24h).
 *
 * Records are kept after expiry (see grant-store.ts) so a tx is never re-bindable.
 */
export const GRANT_POLICY = {
  "per-ping": { ttlMs: 24 * HOUR_MS, maxUses: 10 },
  session: { ttlMs: 24 * HOUR_MS, maxUses: 288 },
} as const;

/**
 * Extra life past a monitor deadline so the final poll / no-move / fire can land.
 * Grant expiry must never precede the monitor window it paid to open (HP-2 cash-proof).
 */
export const GRANT_MONITOR_GRACE_MS = 5 * 60 * 1000;

/** Prod rejects demo unless ALLOW_DEMO_GRANT=1. Preview/dev keep demo for UI pages. */
export function allowDemoGrant(env: Record<string, string | undefined> = process.env): boolean {
  if (env.ALLOW_DEMO_GRANT === "1") return true;
  if (isProductionEnv(env)) return false;
  return true;
}

const TX_GRANT_RE = /^hp1\.(0x[a-fA-F0-9]{64})$/i;
const SIG_PART = "(?:0x)?(?:[a-fA-F0-9]{2}){65,4096}";
const HP2_GRANT_RE = new RegExp(`^hp2\\.(0x[a-fA-F0-9]{64})\\.(\\d{1,12})\\.(${SIG_PART})$`, "i");
const HP21_GRANT_RE = new RegExp(`^hp2\\.1\\.(0x[a-fA-F0-9]{64})\\.(\\d{1,12})\\.(${SIG_PART})$`, "i");

function normalizeGrantSig(sig: string): `0x${string}` {
  const s = sig.trim();
  const body = /^0x/i.test(s) ? s.slice(2) : s;
  return (`0x${body}`).toLowerCase() as `0x${string}`;
}

const SECP256K1_N = BigInt("0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141");
const SECP256K1_HALF_N = SECP256K1_N / BigInt(2);

export function parseEoaSignatureBytes(sig: `0x${string}`): { r: bigint; s: bigint; v: number } | null {
  const hex = sig.replace(/^0x/i, "");
  if (!/^[0-9a-f]{130}$/i.test(hex)) return null;
  try {
    const r = BigInt(`0x${hex.slice(0, 64)}`);
    const s = BigInt(`0x${hex.slice(64, 128)}`);
    const v = Number.parseInt(hex.slice(128, 130), 16);
    if (!Number.isFinite(v)) return null;
    return { r, s, v };
  } catch {
    return null;
  }
}

/** EIP-2 low-s with recovery id 27 or 28 (canonical EOA wire form). */
export function isCanonicalEoaSignature(sig: `0x${string}`): boolean {
  const p = parseEoaSignatureBytes(sig);
  if (!p) return false;
  return (p.v === 27 || p.v === 28) && p.s > BigInt(0) && p.s <= SECP256K1_HALF_N;
}

export function canonicalizeEoaSignature(sig: `0x${string}`): `0x${string}` | null {
  const p = parseEoaSignatureBytes(sig);
  if (!p || p.s <= BigInt(0) || p.s >= SECP256K1_N) return null;
  let s = p.s;
  let v = p.v;
  if (v === 0) v = 27;
  else if (v === 1) v = 28;
  if (v !== 27 && v !== 28) return null;
  if (s > SECP256K1_HALF_N) {
    s = SECP256K1_N - s;
    v = v === 27 ? 28 : 27;
  }
  const body =
    p.r.toString(16).padStart(64, "0") + s.toString(16).padStart(64, "0") + v.toString(16).padStart(2, "0");
  return `0x${body}` as `0x${string}`;
}

/** All four ECDSA wire encodings viem may accept for one logical EOA signature (canonical first). */
export function eoaSignatureFourWireEncodings(canonical: `0x${string}`): `0x${string}`[] {
  const p = parseEoaSignatureBytes(canonical);
  if (!p || !isCanonicalEoaSignature(canonical)) return [canonical];
  const rHex = p.r.toString(16).padStart(64, "0");
  const sHex = p.s.toString(16).padStart(64, "0");
  const highS = (SECP256K1_N - p.s).toString(16).padStart(64, "0");
  const vFlip = p.v === 27 ? 28 : 27;
  return [
    canonical,
    `0x${rHex}${highS}${vFlip.toString(16).padStart(2, "0")}` as `0x${string}`,
    `0x${rHex}${sHex}00` as `0x${string}`,
    `0x${rHex}${sHex}01` as `0x${string}`,
  ];
}

/** @deprecated use eoaSignatureFourWireEncodings */
export function eoaSignatureMalleableVariants(canonical: `0x${string}`): `0x${string}`[] {
  return eoaSignatureFourWireEncodings(canonical).slice(1);
}

/**
 * Replay-protection key for a signed grant header: keccak256 of signed *content* only
 * (scheme, tx, route, watch for hp2.1, ts) — never signature bytes.
 */
export function signedGrantContentNonceKey(
  signed: SignedGrant,
  tx: string,
  route: string,
  watchId: string,
): string {
  const r = canonicalRoute(route);
  const txL = tx.toLowerCase();
  const payload =
    signed.scheme === "hp2.1"
      ? `hp2.1\x00${txL}\x00${r}\x00${watchId}\x00${signed.ts}`
      : `hp2\x00${txL}\x00${r}\x00${signed.ts}`;
  return `content:${keccak256(toBytes(payload))}`;
}

async function payerIsContract(address: string): Promise<boolean> {
  const code = (await rpcCall("eth_getCode", [address, "latest"])) as string | null;
  return Boolean(code && code !== "0x" && code !== "0x0");
}

export type VerifySignedGrantOpts = {
  now: number;
  route: string;
  /** Watch id in the hp2.1 signed message; hp2 legacy uses it only for contract-wallet nonce tuples. */
  watchId: string;
  /** Minimum USDC credited in the receipt for this check. */
  minUsdc: number;
  store: GrantStore;
};

export type VerifySignedGrantResult =
  | { ok: true; receipt?: RpcReceipt | null }
  | { ok: false; reason: GrantDenyReason; status: 403 | 503 };

/**
 * Signature verification + nonce claim shared by checkGrant and crawl isValidGrant.
 */
export async function verifySignedGrantHeader(
  signedGrant: SignedGrant,
  tx: string,
  opts: VerifySignedGrantOpts,
): Promise<VerifySignedGrantResult> {
  const { store, now, route, watchId, minUsdc } = opts;
  if (Math.abs(now - signedGrant.ts * 1000) > HP2_MAX_SKEW_MS) {
    return { ok: false, status: 403, reason: "grant-stale" };
  }
  const receipt = await fetchReceipt(tx);
  const payers = payersInReceipt(receipt ?? null, usdcAtomic(minUsdc));
  if (payers.length === 0) {
    if (!receipt || receipt.status !== "0x1") return { ok: false, status: 403, reason: "grant-required" };
    const paid = usdcPaidInReceipt(receipt);
    if (paid === null || paid <= BigInt(0)) return { ok: false, status: 403, reason: "grant-required" };
    return { ok: false, status: 403, reason: "insufficient-payment" };
  }
  const looksEoa = parseEoaSignatureBytes(signedGrant.signature) !== null;
  if (looksEoa && !isCanonicalEoaSignature(signedGrant.signature)) {
    return { ok: false, status: 403, reason: "grant-bad-signature" };
  }
  const message =
    signedGrant.scheme === "hp2.1"
      ? hp21Message(tx, route, watchId, signedGrant.ts)
      : hp2Message(tx, route, signedGrant.ts);
  let sigOk = false;
  for (const payer of payers) {
    const contract = await payerIsContract(payer);
    const sigToVerify =
      contract ? signedGrant.signature : (canonicalizeEoaSignature(signedGrant.signature) ?? signedGrant.signature);
    if (await verifyHp2Signature(payer, message, sigToVerify)) {
      sigOk = true;
      break;
    }
  }
  if (!sigOk) return { ok: false, status: 403, reason: "grant-bad-signature" };
  const nonceKey = signedGrantContentNonceKey(signedGrant, tx, route, watchId);
  let fresh: boolean;
  try {
    fresh = await store.claimNonce(nonceKey, HP2_NONCE_TTL_MS, now);
  } catch {
    return { ok: false, status: 503, reason: "grant-store-unavailable" };
  }
  if (!fresh) return { ok: false, status: 403, reason: "grant-replayed" };
  return { ok: true, receipt };
}

/** Max age (and max future skew) of an hp2 timestamp. */
export const HP2_MAX_SKEW_MS = 5 * 60 * 1000;
/** Signature nonces are remembered a little longer than the skew window. */
export const HP2_NONCE_TTL_MS = 2 * HP2_MAX_SKEW_MS;
/** Default end of the hp1 deprecation window. Override with env HP1_SUNSET (ISO date). */
export const DEFAULT_HP1_SUNSET = "2026-11-04T00:00:00Z";

export function hp1Sunset(env: Record<string, string | undefined> = process.env): number {
  const t = Date.parse(env.HP1_SUNSET || DEFAULT_HP1_SUNSET);
  return Number.isFinite(t) ? t : Date.parse(DEFAULT_HP1_SUNSET);
}

export type Hp2Grant = { txHash: string; ts: number; signature: `0x${string}` };
export type Hp21Grant = Hp2Grant & { scheme: "hp2.1" };
export type SignedGrant = (Hp2Grant & { scheme: "hp2" }) | Hp21Grant;

export function parseHp21Grant(raw: string): Hp21Grant | null {
  const m = HP21_GRANT_RE.exec(raw.trim());
  if (!m) return null;
  return {
    scheme: "hp2.1",
    txHash: m[1]!.toLowerCase(),
    ts: Number(m[2]),
    signature: normalizeGrantSig(m[3]!),
  };
}

export function parseHp2Grant(raw: string): Hp2Grant | null {
  const m = HP2_GRANT_RE.exec(raw.trim());
  if (!m) return null;
  return { txHash: m[1]!.toLowerCase(), ts: Number(m[2]), signature: normalizeGrantSig(m[3]!) };
}

/** Parse hp2.1 (preferred) or hp2 (legacy transition). */
export function parseSignedGrant(raw: string): SignedGrant | null {
  const h21 = parseHp21Grant(raw);
  if (h21) return h21;
  const h2 = parseHp2Grant(raw);
  return h2 ? { ...h2, scheme: "hp2" } : null;
}

/** Canonical route: request pathname with the internal /api prefix stripped (/api/v1/stream -> /v1/stream). */
export function canonicalRoute(pathOrUrl: string): string {
  let p = pathOrUrl;
  try {
    p = new URL(pathOrUrl, "http://x").pathname;
  } catch {
    /* keep */
  }
  p = p.replace(/\/+$/, "") || "/";
  return p.startsWith("/api/") ? p.slice(4) : p;
}

/** The exact EIP-191 (personal_sign) message an hp2 grant signs. */
export function hp2Message(txHash: string, route: string, ts: number): string {
  return `X403-HP-2 grant\ntx: ${txHash.toLowerCase()}\nroute: ${canonicalRoute(route)}\nts: ${ts}`;
}

/** hp2.1 signs the watch id so a grant cannot be redirected before first bind. */
export function hp21Message(txHash: string, route: string, watchId: string, ts: number): string {
  return `X403-HP-2.1 grant\ntx: ${txHash.toLowerCase()}\nroute: ${canonicalRoute(route)}\nwatch: ${watchId}\nts: ${ts}`;
}

function logHp2LegacyUse(txHash: string, watchId: string, count: number): void {
  console.log(
    JSON.stringify({
      event: "harbinger.grant.hp2_legacy",
      txPrefix: txHash.slice(0, 10),
      watchId,
      legacyUseCount: count,
    }),
  );
}

async function recordHp2LegacyUse(store: GrantStore, txHash: string, watchId: string): Promise<void> {
  try {
    const n = await store.incrHp2LegacyUse();
    logHp2LegacyUse(txHash, watchId, n);
  } catch {
    logHp2LegacyUse(txHash, watchId, -1);
  }
}

export type GrantOpts = {
  /** Minimum USDC (human units). Defaults to MIN_GRANT_USDC. */
  minUsdc?: number;
};

/** Tx hash of an hp1 or hp2 grant (form check only, no verification). */
export function parseTxGrant(raw: string): string | null {
  const m = TX_GRANT_RE.exec(raw.trim());
  if (m) return m[1]!.toLowerCase();
  return parseHp21Grant(raw)?.txHash ?? parseHp2Grant(raw)?.txHash ?? null;
}

function addrEq(a: string, b: string): boolean {
  return a.replace(/^0x/i, "").toLowerCase() === b.replace(/^0x/i, "").toLowerCase();
}

function topicAddress(topic: string): string {
  return ("0x" + topic.slice(-40)).toLowerCase();
}

export function usdcAtomic(human: number): bigint {
  return BigInt(Math.round(human * 1e6));
}

async function rpcCall(method: string, params: unknown[]): Promise<unknown> {
  const url = process.env.BASE_RPC_URL || "https://mainnet.base.org";
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { result?: unknown; error?: unknown };
    if (json.error) return null;
    return json.result ?? null;
  } catch {
    return null;
  }
}

type RpcLog = { address?: string; topics?: string[]; data?: string };
export type RpcReceipt = { status?: string; blockNumber?: string; from?: string; logs?: RpcLog[] };

/**
 * Recipients credited for a settled receipt: the current treasury, plus LEGACY_PAY_TO
 * (historical payments made before the switch). If LEGACY_PAY_TO_MAX_BLOCK is set,
 * legacy credit only applies to txs mined at or before that block.
 */
function creditedRecipients(receipt: RpcReceipt): string[] {
  const max = legacyMaxBlock();
  if (max !== null) {
    let bn: bigint | null = null;
    try {
      bn = receipt.blockNumber ? BigInt(receipt.blockNumber) : null;
    } catch {
      bn = null;
    }
    if (bn === null || bn > max) return [PAY_TO];
  }
  return [PAY_TO, ...LEGACY_PAY_TO];
}

/**
 * Payers in a settled receipt: `from` addresses of USDC Transfers to a credited recipient,
 * summed per payer, keeping those whose total meets minAtomic. Smart-wallet (4337) txs have a
 * bundler as tx.from; the payer here is the wallet itself.
 */
export function payersInReceipt(receipt: RpcReceipt | null, minAtomic: bigint): string[] {
  if (!receipt || receipt.status !== "0x1" || !Array.isArray(receipt.logs)) return [];
  const recipients = creditedRecipients(receipt);
  const sums = new Map<string, bigint>();
  for (const log of receipt.logs) {
    if (!log.address || !addrEq(log.address, USDC_BASE)) continue;
    const topics = log.topics ?? [];
    if (topics.length < 3 || !addrEq(topics[0]!, TRANSFER_TOPIC0)) continue;
    if (!recipients.some((r) => addrEq(topicAddress(topics[2]!), r))) continue;
    let v: bigint;
    try {
      v = BigInt("0x" + ((log.data ?? "0x0").replace(/^0x/i, "") || "0"));
    } catch {
      continue;
    }
    const from = topicAddress(topics[1]!);
    sums.set(from, (sums.get(from) ?? BigInt(0)) + v);
  }
  return [...sums].filter(([, v]) => v > BigInt(0) && v >= minAtomic).map(([a]) => a);
}

/** EOA, ERC-1271 (deployed smart wallet) and ERC-6492 (counterfactual) signatures, via Base RPC. */
export async function verifyHp2Signature(address: string, message: string, signature: string): Promise<boolean> {
  try {
    const client = createPublicClient({ chain: base, transport: http(process.env.BASE_RPC_URL || "https://mainnet.base.org") });
    return await client.verifyMessage({ address: address as Hex, message, signature: signature as Hex });
  } catch {
    return false;
  }
}

/** Sum of USDC (atomic, 6dp) transferred to the treasury (or a legacy payTo, historical only) in a successful receipt. */
export function usdcPaidInReceipt(receipt: RpcReceipt | null): bigint | null {
  if (!receipt || receipt.status !== "0x1" || !Array.isArray(receipt.logs)) return null;
  const recipients = creditedRecipients(receipt);
  let paid = BigInt(0);
  for (const log of receipt.logs) {
    if (!log.address || !addrEq(log.address, USDC_BASE)) continue;
    const topics = log.topics ?? [];
    if (topics.length < 3) continue;
    if (!addrEq(topics[0]!, TRANSFER_TOPIC0)) continue;
    const to = topicAddress(topics[2]!);
    if (!recipients.some((r) => addrEq(to, r))) continue;
    const data = (log.data ?? "0x0").replace(/^0x/i, "") || "0";
    try {
      paid += BigInt("0x" + data);
    } catch {
      continue;
    }
  }
  return paid;
}

export async function fetchReceipt(txHash: string): Promise<RpcReceipt | null> {
  return (await rpcCall("eth_getTransactionReceipt", [txHash])) as RpcReceipt | null;
}

/** USDC paid to PAY_TO in txHash, via public Base RPC. null = no successful receipt. */
export async function usdcPaidToPayTo(txHash: string): Promise<bigint | null> {
  return usdcPaidInReceipt(await fetchReceipt(txHash));
}

/** Verify a Base USDC Transfer to PAY_TO for at least minUsdc. */
export async function verifyBaseUsdcGrant(txHash: string, minUsdc: number): Promise<boolean> {
  const paid = await usdcPaidToPayTo(txHash);
  return paid !== null && paid > BigInt(0) && paid >= usdcAtomic(minUsdc);
}

/**
 * Legacy watch-less check. Only for crawl-flag gates on otherwise-public listings
 * (/v1/watches, /v1/index with X-Harbinger-Crawl: 1). Does not bind or consume.
 * Watch-bound paths (stream, hooks, patrol, agentmail send) must use checkGrant.
 */
export type IsValidGrantOpts = GrantOpts & {
  /** Override for tests. Default: grantStoreFromEnv(). */
  store?: GrantStore | null;
  /** Request pathname for hp2 signature coverage (e.g. /v1/watches). */
  route?: string;
  /** Required for hp2.1 crawl grants (must match the signed watch). */
  watchId?: string | null;
};

export async function isValidGrant(
  raw: string | null | undefined,
  opts?: IsValidGrantOpts,
): Promise<boolean> {
  if (!raw) return false;
  const g = raw.trim();
  if (g === DEMO_GRANT) return allowDemoGrant();

  const signed = parseSignedGrant(g);
  const txHash = parseTxGrant(g);
  if (!txHash) return false;
  const store = opts?.store === undefined ? grantStoreFromEnv() : opts.store;
  if (!store && isProductionEnv() && process.env.GRANT_STORE !== "memory") return false;

  const now = nowMs();
  if (!signed && now >= hp1Sunset()) return false;

  const minUsdc = opts?.minUsdc ?? MIN_GRANT_USDC;

  if (signed) {
    const route = opts?.route ? canonicalRoute(opts.route) : "";
    if (!route) return false;
    if (signed.scheme === "hp2.1" && !opts?.watchId?.trim()) return false;
    if (!store) return false;
    const crawlWatch = opts?.watchId?.trim() ?? "";
    const verified = await verifySignedGrantHeader(signed, txHash, {
      now,
      route,
      watchId: crawlWatch,
      minUsdc,
      store,
    });
    if (!verified.ok) return false;
    return true;
  }

  // Crawl requires a verified signed header (hp2 / hp2.1); unsigned hp1/tx-only grants are not accepted.
  return false;
}

export type GrantWatch = { id: string; priceUsdc: number; billing: "per-ping" | "session"; /** Watch window; grant TTL is at least this long. */ windowMs?: number };

/** Absolute expiresAt for a new binding: policy TTL, but never shorter than the watch window + grace. */
export function grantExpiresAt(now: number, watch: GrantWatch): number {
  const policy = GRANT_POLICY[watch.billing];
  const windowMs = watch.windowMs ?? 0;
  return now + Math.max(policy.ttlMs, windowMs) + (windowMs > 0 ? GRANT_MONITOR_GRACE_MS : 0);
}

export function grantQuota(watch: GrantWatch, paidAtomic: bigint): number {
  const policy = GRANT_POLICY[watch.billing];
  if (watch.billing === "session") return policy.maxUses;
  const price = usdcAtomic(watch.priceUsdc);
  if (price <= BigInt(0)) return 0;
  const n = Number(paidAtomic / price);
  return Math.max(0, Math.min(n, policy.maxUses));
}

export type GrantDenyReason =
  | "grant-required"
  | "insufficient-payment"
  | "grant-bound-to-other-watch"
  | "grant-expired"
  | "grant-exhausted"
  | "watch-required"
  | "unknown-watch"
  | "grant-store-unavailable"
  | "grant-hp1-deprecated"
  | "grant-route-required"
  | "grant-stale"
  | "grant-bad-signature"
  | "grant-replayed";

export type GrantCheck =
  | { ok: true; kind: "demo" }
  /** Crew test bearer. Behaves like demo (no payment, no grant binding) but is keyed per mock user. */
  | { ok: true; kind: "self-test"; grantKey: string }
  | { ok: true; kind: "tx"; txHash: string; binding: GrantBinding }
  | { ok: false; status: 400 | 403 | 503; reason: GrantDenyReason; txHash?: string; binding?: GrantBinding };

export type CheckGrantOpts = {
  /** Count this request against quota. Stream and hooks pass true only when a ping fires. */
  consume: boolean;
  now?: number;
  /** Override for tests. Default: grantStoreFromEnv(). */
  store?: GrantStore | null;
  /** Request route (pathname). Required for hp2: the signature covers it. */
  route?: string;
  /**
   * Server-side recheck of a grant that was already authenticated when its monitor
   * opened (notify pump). Skips the hp2 signature and the hp1 sunset; binding, TTL
   * and quota still apply.
   */
  internal?: boolean;
};

const deny = (
  status: 400 | 403 | 503,
  reason: GrantDenyReason,
  extra?: { txHash?: string; binding?: GrantBinding },
): GrantCheck => ({ ok: false, status, reason, ...extra });

/**
 * Watch-bound grant gate.
 * Order: no/garbage/demo-on-prod grant -> 403 (unchanged, SPEC §3);
 * well-formed grant but missing/unknown watch -> 400;
 * tx grant -> bound to first watch, value >= watch price, TTL + quota -> 200 or 403.
 */
/** Direct check for an identity already authenticated by the crew test token. */
export function checkSelfTestGrant(grantKey: string, watchIdRaw: string | null | undefined, watch: GrantWatch | null): GrantCheck {
  if (!grantKey.startsWith("selftest:")) return deny(403, "grant-required");
  if (!watchIdRaw || !watchIdRaw.trim()) return deny(400, "watch-required");
  if (!watch) return deny(400, "unknown-watch");
  return { ok: true, kind: "self-test", grantKey };
}

export async function checkGrant(
  raw: string | null | undefined,
  watchIdRaw: string | null | undefined,
  watch: GrantWatch | null,
  opts: CheckGrantOpts,
): Promise<GrantCheck> {
  const g = (raw ?? "").trim();
  if (!g) return deny(403, "grant-required");

  const isDemo = g === DEMO_GRANT;
  if (isDemo && !allowDemoGrant()) return deny(403, "grant-required");
  const signedGrant = isDemo ? null : parseSignedGrant(g);
  const txHash = isDemo ? null : parseTxGrant(g);
  if (!isDemo && !txHash) return deny(403, "grant-required");

  if (!watchIdRaw || !watchIdRaw.trim()) return deny(400, "watch-required");
  if (!watch) return deny(400, "unknown-watch");

  if (isDemo) return { ok: true, kind: "demo" };
  const tx = txHash!;

  const store = opts.store === undefined ? grantStoreFromEnv() : opts.store;
  if (!store) return deny(503, "grant-store-unavailable", { txHash: tx });
  const now = opts.now ?? nowMs();

  if (!opts.internal) {
    if (!signedGrant && now >= hp1Sunset()) return deny(403, "grant-hp1-deprecated", { txHash: tx });
    if (signedGrant) {
      if (!opts.route) return deny(403, "grant-route-required", { txHash: tx });
      // Cheap checks first: no RPC is spent on a stale or future-dated grant.
      if (Math.abs(now - signedGrant.ts * 1000) > HP2_MAX_SKEW_MS) return deny(403, "grant-stale", { txHash: tx });
    }
  }

  try {
    let existing = await store.get(tx);
    let proposal: GrantBinding | undefined;
    let receipt: RpcReceipt | null | undefined;
    if (signedGrant && !opts.internal) {
      const verified = await verifySignedGrantHeader(signedGrant, tx, {
        now,
        route: opts.route!,
        watchId: watch.id,
        minUsdc: watch.priceUsdc,
        store,
      });
      if (!verified.ok) {
        return deny(verified.status, verified.reason, { txHash: tx });
      }
      receipt = verified.receipt ?? (await fetchReceipt(tx));
      if (signedGrant.scheme === "hp2") {
        await recordHp2LegacyUse(store, tx, watch.id);
        // Legacy hp2: never allow a bound grant to be presented on a different watch.
        if (existing && existing.watchId !== watch.id) {
          return deny(403, "grant-bound-to-other-watch", { txHash: tx, binding: existing });
        }
      }
    }
    if (!existing) {
      const paid = receipt !== undefined ? usdcPaidInReceipt(receipt) : await usdcPaidToPayTo(tx);
      if (paid === null || paid <= BigInt(0)) return deny(403, "grant-required", { txHash: tx });
      if (paid < usdcAtomic(watch.priceUsdc)) return deny(403, "insufficient-payment", { txHash: tx });
      proposal = {
        watchId: watch.id,
        quota: grantQuota(watch, paid),
        used: 0,
        boundAt: now,
        expiresAt: grantExpiresAt(now, watch),
        paidAtomic: paid.toString(),
      };
    }
    const r = await store.redeem(tx, watch.id, now, opts.consume, proposal);
    if (r.ok) return { ok: true, kind: "tx", txHash: tx, binding: r.binding };
    const reason: GrantDenyReason =
      r.reason === "watch-mismatch"
        ? "grant-bound-to-other-watch"
        : r.reason === "expired"
          ? "grant-expired"
          : r.reason === "exhausted"
            ? "grant-exhausted"
            : "grant-required";
    return deny(403, reason, { txHash: tx, ...(r.binding ? { binding: r.binding } : {}) });
  } catch {
    return deny(503, "grant-store-unavailable", { txHash: tx });
  }
}


/**
 * Ensure a bound grant lives at least until `untilMs` (typically monitor.deadlineAt + grace).
 * No-op when unbound / wrong watch. Used when a monitor opens and on each pending poll.
 */
export async function coverGrantForMonitor(
  txHash: string,
  watchId: string,
  untilMs: number,
  store?: GrantStore | null,
): Promise<GrantBinding | null> {
  const s = store === undefined ? grantStoreFromEnv() : store;
  if (!s) return null;
  const r = await s.coverUntil(txHash, watchId, untilMs);
  return r.ok ? r.binding : r.binding ?? null;
}

export function grantAdvert(header: string) {
  const signerNote =
    "the payer: `from` of the USDC Transfer to payTo that meets the price (not tx.from). EOA, ERC-1271 and ERC-6492 signatures accepted";
  return {
    scheme: "hp2",
    schemes: ["hp2.1", "hp2"],
    preferred: "hp2.1",
    document: "X403-HP-2",
    form: "hp2.<BaseTxHash>.<unixSeconds>.<eip191Signature>",
    header,
    signature: {
      type: "EIP-191 personal_sign",
      signer: signerNote,
      message: "X403-HP-2 grant\\ntx: <txHash lowercase>\\nroute: <request path, e.g. /v1/stream>\\nts: <unixSeconds>",
      maxSkewSeconds: HP2_MAX_SKEW_MS / 1000,
      singleUse: "each signed header is accepted once",
    },
    hp21: {
      scheme: "hp2.1",
      form: "hp2.1.<BaseTxHash>.<unixSeconds>.<eip191Signature>",
      signature: {
        type: "EIP-191 personal_sign",
        signer: signerNote,
        message:
          "X403-HP-2.1 grant\\ntx: <txHash lowercase>\\nroute: <request path, e.g. /v1/stream>\\nwatch: <X-Harbinger-Watch>\\nts: <unixSeconds>",
        maxSkewSeconds: HP2_MAX_SKEW_MS / 1000,
        singleUse: "each signed header is accepted once",
      },
    },
    transition: {
      hp2: {
        note: "hp2 signatures omit the watch id; servers bind on first redemption. Prefer grant.preferred (hp2.1) for new clients. No hp2 sunset date announced.",
      },
    },
    deprecated: {
      scheme: "hp1",
      form: "hp1.<BaseTxHash>",
      reason: "a public tx hash is replayable by anyone reading the chain",
      acceptedUntil: new Date(hp1Sunset()).toISOString(),
    },
    network: "eip155:8453",
    asset: "USDC",
    payTo: PAY_TO,
    usdc: USDC_BASE,
    binding: "first-watch",
    billing: "per-ping: each fired ping consumes one paid use",
    value: "USDC Transfer(s) to payTo in the tx must total >= the watch priceUsdc",
    policy: {
      "per-ping": `floor(paid/price) pings, max ${GRANT_POLICY["per-ping"].maxUses}, expire max(policy ${GRANT_POLICY["per-ping"].ttlMs / HOUR_MS}h, watch window)+${GRANT_MONITOR_GRACE_MS / 60000}m grace after first use; open monitors extend cover through their deadline`,
      session: `${GRANT_POLICY.session.ttlMs / HOUR_MS}h from first use, fair-use cap ${GRANT_POLICY.session.maxUses} requests; open monitors extend cover through their deadline`,
    },
  };
}
