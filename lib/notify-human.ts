/**
 * Harbinger "notify my human" — paid x402 alert delivery for agents with no channel to their person.
 *
 * Preview-only feature: every route returns 404 in production (see notifyHumanAvailable).
 * Flow: recipient opt-in (signed confirm link) -> agent POST /v1/notify-human ->
 * server checks opt-in, dedupe, cooldown and per-recipient limits BEFORE asking for payment ->
 * x402 v2 402 with payment requirements -> verified + settled payment -> delivery.
 *
 * Reuses the rules of the local crew pipeline (/workspace/ops/harbinger-watch/harbinger-alert):
 * one alert per active incident, occurrence-id dedupe, cooldown, recovery ("resolved") notice only
 * when the alert was delivered, secret scrubbing of message text, and Cloudflare Email Sending
 * (POST /accounts/{id}/email/sending/send) as the delivery channel.
 *
 * Copyright (c) 2026 nicsins, kwizzlesurp and Grokzilla. All rights reserved.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { isProductionEnv } from "./env";
import { TREASURY_ADDRESS } from "./treasury";

type Env = Record<string, string | undefined>;

export const NOTIFY_HUMAN_PRICE_ATOMIC = "10000"; // 0.01 USDC (proposal; waits for Nic's go)
export const NOTIFY_HUMAN_PRICE_USDC = "0.01";
export const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
export const NETWORK = "eip155:8453";
export const DEFAULT_FACILITATOR_URL = "https://facilitator.ultravioletadao.xyz";
export const BODY_MAX_BYTES = 16 * 1024;

export const LIMITS = {
  confirmTtlMs: 24 * 3600_000,
  confirmPerRecipientPerDay: 3,
  confirmPerIpPerHour: 10,
  subscribePerIpPerHour: 20,
  cooldownMs: 15 * 60_000,
  perRecipientPerHour: 5,
  perRecipientPerDay: 20,
  occurrenceTtlMs: 90 * 24 * 3600_000,
  paymentMaxAgeMs: 24 * 3600_000,
} as const;

const LEVEL: Record<string, number> = { info: 0, warning: 1, critical: 2 };

/** Preview/dev only. Production returns 404 unless NOTIFY_HUMAN_PROD_ENABLED=1 (not set; needs Nic's go). */
export function notifyHumanAvailable(env: Env = process.env): boolean {
  if (!isProductionEnv(env)) return true;
  return env.NOTIFY_HUMAN_PROD_ENABLED === "1";
}

// ---------------------------------------------------------------- store

export type RecipientStatus = "pending" | "verified" | "unsubscribed";
export type Recipient = {
  id: string;
  email: string;
  status: RecipientStatus;
  createdAt: number;
  verifiedAt?: number;
  unsubscribedAt?: number;
  confirmSent: number[];
  delivered: number[];
};
export type Incident = {
  active: boolean;
  severity: string;
  delivered: boolean;
  lastSent: number;
  openedAt: number;
};
export type StubMessage = {
  at: string;
  kind: "confirm" | "alert" | "escalation" | "resolved";
  to: string;
  subject: string;
  text: string;
  channel: "stub" | "cloudflare-email" | "resend";
  status: "stubbed" | "delivered" | "queued" | "failed";
};

export interface NotifyStore {
  kind: "memory" | "upstash" | "d1";
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown, ttlSec?: number): Promise<void>;
  /** Set only if absent. Returns true when stored. */
  setnx(key: string, value: unknown, ttlSec?: number): Promise<boolean>;
  push(key: string, value: unknown, cap: number): Promise<void>;
  list<T>(key: string): Promise<T[]>;
}

export class MemoryNotifyStore implements NotifyStore {
  kind = "memory" as const;
  private m = new Map<string, { v: unknown; exp?: number }>();
  private l = new Map<string, unknown[]>();
  private live(k: string) {
    const e = this.m.get(k);
    if (!e) return undefined;
    if (e.exp && e.exp < Date.now()) {
      this.m.delete(k);
      return undefined;
    }
    return e;
  }
  async get<T>(k: string) {
    const e = this.live(k);
    return e ? (structuredClone(e.v) as T) : null;
  }
  async set(k: string, v: unknown, ttl?: number) {
    this.m.set(k, { v: structuredClone(v), exp: ttl ? Date.now() + ttl * 1000 : undefined });
  }
  async setnx(k: string, v: unknown, ttl?: number) {
    if (this.live(k)) return false;
    await this.set(k, v, ttl);
    return true;
  }
  async push(k: string, v: unknown, cap: number) {
    const a = this.l.get(k) ?? [];
    a.push(structuredClone(v));
    while (a.length > cap) a.shift();
    this.l.set(k, a);
  }
  async list<T>(k: string) {
    return structuredClone(this.l.get(k) ?? []) as T[];
  }
  async incrIfBelow(k: string, max: number, ttl: number) {
    const e = this.live(k);
    const n = e ? Number(e.v) : 0;
    if (n >= max) return null;
    this.m.set(k, { v: n + 1, exp: e ? e.exp : Date.now() + ttl * 1000 });
    return n + 1;
  }
  async decr(k: string) {
    const e = this.live(k);
    if (e) e.v = Math.max(0, Number(e.v) - 1);
  }
}

async function upstash(url: string, token: string, args: (string | number)[]): Promise<unknown> {
  const r = await fetch(url, {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify(args),
  });
  if (!r.ok) throw new Error("notify-store-unavailable");
  const j = (await r.json()) as { result?: unknown; error?: string };
  if (j.error) throw new Error("notify-store-unavailable");
  return j.result;
}

/** Durable store for a future production release (separate database; never the shared grant KV from preview). */
export class UpstashNotifyStore implements NotifyStore {
  kind = "upstash" as const;
  constructor(private url: string, private token: string, private prefix = "harbinger:notifyhuman:v1:") {}
  private k(k: string) {
    return this.prefix + k;
  }
  async get<T>(k: string) {
    const r = await upstash(this.url, this.token, ["GET", this.k(k)]);
    return typeof r === "string" ? (JSON.parse(r) as T) : null;
  }
  async set(k: string, v: unknown, ttl?: number) {
    const args: (string | number)[] = ["SET", this.k(k), JSON.stringify(v)];
    if (ttl) args.push("EX", ttl);
    await upstash(this.url, this.token, args);
  }
  async setnx(k: string, v: unknown, ttl?: number) {
    const args: (string | number)[] = ["SET", this.k(k), JSON.stringify(v), "NX"];
    if (ttl) args.push("EX", ttl);
    return (await upstash(this.url, this.token, args)) === "OK";
  }
  async push(k: string, v: unknown, cap: number) {
    await upstash(this.url, this.token, ["RPUSH", this.k(k), JSON.stringify(v)]);
    await upstash(this.url, this.token, ["LTRIM", this.k(k), -cap, -1]);
  }
  async list<T>(k: string) {
    const r = (await upstash(this.url, this.token, ["LRANGE", this.k(k), 0, -1])) as string[] | null;
    return (r ?? []).map((s) => JSON.parse(s) as T);
  }
}


export const D1_PREVIEW_DATABASE_ID = "1cc0e235-8c8b-425d-97df-95d36a13a49d"; // harbinger-notify-human-preview
export const D1_PROD_DATABASE_ID = "aeae035b-5840-4291-a8bd-75d66ba2f6a7"; // harbinger-notify-human-prod
const CF_ACCOUNT_ID = "520113217f6d43c4c91a3909ad47f29f";

/**
 * Durable store on Cloudflare D1 (Free plan), one database per environment.
 * Tables: kv(k, v, exp) for records; log(k, v, at) for capped append lists.
 * Accessed over the D1 REST API with NOTIFY_HUMAN_D1_TOKEN (falls back to CLOUDFLARE_API_TOKEN).
 */
export class D1NotifyStore implements NotifyStore {
  kind = "d1" as const;
  constructor(private db: string, private token: string, private account = CF_ACCOUNT_ID) {}
  get databaseId() {
    return this.db;
  }
  private async q(sql: string, params: (string | number | null)[] = []): Promise<Record<string, unknown>[]> {
    const r = await fetch("https://api.cloudflare.com/client/v4/accounts/" + this.account + "/d1/database/" + this.db + "/query", {
      method: "POST",
      headers: { authorization: "Bearer " + this.token, "content-type": "application/json" },
      body: JSON.stringify({ sql, params }),
    });
    const j = (await r.json().catch(() => ({}))) as { success?: boolean; result?: { results?: Record<string, unknown>[] }[] };
    if (!r.ok || !j.success) throw new Error("notify-store-unavailable");
    return j.result?.[0]?.results ?? [];
  }
  async get<T>(k: string) {
    const rows = await this.q("SELECT v FROM kv WHERE k = ?1 AND (exp IS NULL OR exp > ?2)", [k, Date.now()]);
    return rows.length ? (JSON.parse(String(rows[0]!.v)) as T) : null;
  }
  async set(k: string, v: unknown, ttl?: number) {
    const exp = ttl ? Date.now() + ttl * 1000 : null;
    await this.q("INSERT INTO kv (k, v, exp) VALUES (?1, ?2, ?3) ON CONFLICT(k) DO UPDATE SET v = excluded.v, exp = excluded.exp", [k, JSON.stringify(v), exp]);
  }
  async setnx(k: string, v: unknown, ttl?: number) {
    const exp = ttl ? Date.now() + ttl * 1000 : null;
    const rows = await this.q(
      "INSERT INTO kv (k, v, exp) VALUES (?1, ?2, ?3) ON CONFLICT(k) DO UPDATE SET v = excluded.v, exp = excluded.exp WHERE kv.exp IS NOT NULL AND kv.exp <= ?4 RETURNING k",
      [k, JSON.stringify(v), exp, Date.now()],
    );
    return rows.length > 0;
  }
  async push(k: string, v: unknown, cap: number) {
    await this.q("INSERT INTO log (k, v, at) VALUES (?1, ?2, ?3)", [k, JSON.stringify(v), Date.now()]);
    await this.q("DELETE FROM log WHERE k = ?1 AND id NOT IN (SELECT id FROM log WHERE k = ?1 ORDER BY id DESC LIMIT ?2)", [k, cap]);
  }
  async list<T>(k: string) {
    const rows = await this.q("SELECT v FROM log WHERE k = ?1 ORDER BY id ASC", [k]);
    return rows.map((r) => JSON.parse(String(r.v)) as T);
  }
  async incrIfBelow(k: string, max: number, ttlSec: number): Promise<number | null> {
    const rows = await this.q(
      "INSERT INTO kv (k, v, exp) VALUES (?1, '1', ?3) ON CONFLICT(k) DO UPDATE SET v = CAST(CAST(kv.v AS INTEGER) + 1 AS TEXT), exp = CASE WHEN kv.exp IS NOT NULL AND kv.exp <= ?4 THEN excluded.exp ELSE kv.exp END WHERE (kv.exp IS NOT NULL AND kv.exp <= ?4) OR CAST(kv.v AS INTEGER) < ?2 RETURNING v",
      [k, max, Date.now() + ttlSec * 1000, Date.now()],
    );
    return rows.length ? Number(rows[0]!.v) : null;
  }
  async decr(k: string) {
    await this.q("UPDATE kv SET v = CAST(MAX(CAST(v AS INTEGER) - 1, 0) AS TEXT) WHERE k = ?1", [k]);
  }
}

const g = globalThis as unknown as { __harbingerNotifyHumanStore?: MemoryNotifyStore; __harbingerNotifyHumanSecret?: string };

/**
 * Preview: the dedicated preview D1 database (never the production one, never the shared grant KV).
 * Production (only if explicitly enabled): the dedicated production D1 database, else fail closed.
 * Local dev/tests without D1 credentials: in-memory.
 */
export function notifyStoreFromEnv(env: Env = process.env): NotifyStore | null {
  const token = env.NOTIFY_HUMAN_D1_TOKEN || env.CLOUDFLARE_API_TOKEN;
  if (isProductionEnv(env)) {
    const db = env.NOTIFY_HUMAN_D1_DATABASE_ID || D1_PROD_DATABASE_ID;
    if (db === D1_PREVIEW_DATABASE_ID) return null;
    if (token) return new D1NotifyStore(db, token);
    return null;
  }
  if (env.NOTIFY_HUMAN_STORE === "memory") return memoryStore();
  const db = env.NOTIFY_HUMAN_D1_DATABASE_ID || D1_PREVIEW_DATABASE_ID;
  if (db === D1_PROD_DATABASE_ID) return null;
  if (token && (env.VERCEL_ENV === "preview" || env.NOTIFY_HUMAN_D1_DATABASE_ID)) return new D1NotifyStore(db, token);
  return memoryStore();
}

function memoryStore(): MemoryNotifyStore {
  if (!g.__harbingerNotifyHumanStore) g.__harbingerNotifyHumanStore = new MemoryNotifyStore();
  return g.__harbingerNotifyHumanStore;
}

let storeOverride: NotifyStore | null = null;
export function setNotifyStoreForTests(s: NotifyStore | null) {
  storeOverride = s;
}
function store(): NotifyStore | null {
  return storeOverride ?? notifyStoreFromEnv();
}

/** Signing secret for confirm/unsubscribe tokens. Preview falls back to a random per-instance secret. */
export function signingSecret(env: Env = process.env): string | null {
  const s = env.NOTIFY_HUMAN_SIGNING_SECRET;
  if (s && s.length >= 32) return s;
  if (isProductionEnv(env)) return null;
  if (!g.__harbingerNotifyHumanSecret) g.__harbingerNotifyHumanSecret = randomBytes(32).toString("hex");
  return g.__harbingerNotifyHumanSecret;
}

// ---------------------------------------------------------------- helpers

const PREFIX = "nh:";

export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const e = raw.trim().toLowerCase();
  if (e.length < 6 || e.length > 254) return null;
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(e)) return null;
  return e;
}

export function recipientId(email: string, secret: string): string {
  return createHmac("sha256", secret).update("rid:" + email).digest("hex").slice(0, 32);
}

function b64u(b: Buffer | string) {
  return Buffer.from(b).toString("base64url");
}

export function signToken(purpose: "confirm" | "unsubscribe", rid: string, exp: number, secret: string): string {
  const payload = b64u(JSON.stringify({ p: purpose, r: rid, e: exp, n: randomBytes(6).toString("hex") }));
  const sig = createHmac("sha256", secret).update(purpose + "." + payload).digest("base64url");
  return payload + "." + sig;
}

export function verifyToken(
  token: string | null,
  purpose: "confirm" | "unsubscribe",
  secret: string,
  now: number,
): { rid: string } | null {
  if (!token || token.length > 512) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payload, sig] = parts as [string, string];
  const want = createHmac("sha256", secret).update(purpose + "." + payload).digest();
  let got: Buffer;
  try {
    got = Buffer.from(sig, "base64url");
  } catch {
    return null;
  }
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    const j = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { p?: string; r?: string; e?: number };
    if (j.p !== purpose || typeof j.r !== "string" || !/^[0-9a-f]{32}$/.test(j.r)) return null;
    if (typeof j.e !== "number" || j.e < now) return null;
    return { rid: j.r };
  } catch {
    return null;
  }
}

const SECRET_RE =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|\bBearer\s+[A-Za-z0-9._~+/=-]{16,}|\b(?:sk|ghp|gho|github_pat|re|xox[baprs])[-_][A-Za-z0-9_-]{20,}|\b(?:password|passwd|api[_-]?key|secret|private[_-]?key|token)\s*[:=]\s*\S{8,}/i;

/** Plain text only: strip control chars and angle brackets, cap length. Returns null if it looks like a secret. */
export function cleanText(raw: unknown, limit: number): string | null | "secret" {
  if (typeof raw !== "string") return null;
  let s = "";
  for (const ch of raw) {
    const c = ch.codePointAt(0)!;
    if (ch === "\n" || ch === "\t" || (c >= 32 && c !== 127)) s += ch;
  }
  s = s.replace(/[<>]/g, "").trim();
  if (!s) return null;
  if (SECRET_RE.test(s)) return "secret";
  return s.slice(0, limit);
}

function json(status: number, body: unknown, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...extra },
  });
}

function html(status: number, title: string, body: string, form = ""): Response {
  const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title} · Harbinger</title></head><body style="font-family:system-ui,sans-serif;max-width:36rem;margin:3rem auto;padding:0 1rem"><h1>${title}</h1><p>${body}</p>${form}<p style="color:#666;font-size:.9rem">Harbinger by nicsins. All rights reserved.</p></body></html>`;
  return new Response(page, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'",
    },
  });
}

export function notFoundResponse(): Response {
  return json(404, { error: "not-found" });
}

const TOO_LARGE = Symbol("too-large");
async function readJsonCapped(request: Request): Promise<Record<string, unknown> | typeof TOO_LARGE> {
  const declared = request.headers.get("content-length");
  if (declared && /^[0-9]+$/.test(declared.trim()) && Number(declared) > BODY_MAX_BYTES) return TOO_LARGE;
  try {
    if (!request.body) return {};
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > BODY_MAX_BYTES) {
        void reader.cancel().catch(() => {});
        return TOO_LARGE;
      }
      chunks.push(value);
    }
    const all = new Uint8Array(size);
    let off = 0;
    for (const c of chunks) {
      all.set(c, off);
      off += c.byteLength;
    }
    const parsed = JSON.parse(new TextDecoder().decode(all));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function clientIp(request: Request): string {
  const f = request.headers.get("x-forwarded-for") ?? request.headers.get("x-real-ip") ?? "unknown";
  return f.split(",")[0]!.trim().slice(0, 64);
}

async function bumpWindow(s: NotifyStore, key: string, windowMs: number, max: number, now: number): Promise<boolean> {
  const k = PREFIX + "rl:" + key;
  const arr = ((await s.get<number[]>(k)) ?? []).filter((t) => t > now - windowMs);
  if (arr.length >= max) return false;
  arr.push(now);
  await s.set(k, arr, Math.ceil(windowMs / 1000));
  return true;
}

function originOf(request: Request): string {
  const u = new URL(request.url);
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? u.host;
  const proto = request.headers.get("x-forwarded-proto") ?? u.protocol.replace(":", "");
  return `${proto}://${host}`;
}


// ---------------------------------------------------------------- global delivery caps

/**
 * Hard global caps on outbound email (confirmations + alerts), kept below the free quota of the
 * planned $0 delivery provider. Reserved BEFORE payment; released if payment or delivery fails.
 * Over the cap: 503 delivery-cap-reached, charged:false.
 */
export const GLOBAL_CAPS = { perDay: 80, perMonth: 2400 } as const;

type CounterStore = NotifyStore & {
  incrIfBelow?(k: string, max: number, ttlSec: number): Promise<number | null>;
  decr?(k: string): Promise<void>;
};

function capKeys(now: number) {
  const d = new Date(now);
  const day = d.toISOString().slice(0, 10);
  const month = d.toISOString().slice(0, 7);
  return { day: PREFIX + "cap:day:" + day, month: PREFIX + "cap:month:" + month };
}

async function incrIfBelow(s: NotifyStore, k: string, max: number, ttl: number): Promise<boolean> {
  const c = s as CounterStore;
  if (c.incrIfBelow) return (await c.incrIfBelow(k, max, ttl)) !== null;
  const n = (await s.get<number>(k)) ?? 0;
  if (n >= max) return false;
  await s.set(k, n + 1, ttl);
  return true;
}

async function decr(s: NotifyStore, k: string) {
  const c = s as CounterStore;
  if (c.decr) return c.decr(k);
  const n = (await s.get<number>(k)) ?? 0;
  await s.set(k, Math.max(0, n - 1));
}

/** Reserve one global delivery slot. Returns a release function, or null when a cap is reached. */
export async function reserveGlobalSlot(s: NotifyStore, now: number): Promise<(() => Promise<void>) | null> {
  const k = capKeys(now);
  if (!(await incrIfBelow(s, k.day, GLOBAL_CAPS.perDay, 2 * 86_400))) return null;
  if (!(await incrIfBelow(s, k.month, GLOBAL_CAPS.perMonth, 62 * 86_400))) {
    await decr(s, k.day);
    return null;
  }
  let released = false;
  return async () => {
    if (released) return;
    released = true;
    try {
      await decr(s, k.day);
    } finally {
      await decr(s, k.month);
    }
  };
}

function capReached(scope: "day" | "month" = "day"): Response {
  return json(
    503,
    {
      error: "delivery-cap-reached",
      charged: false,
      delivered: false,
      meaning: "Harbinger has reached its global email delivery cap for now. Nothing was charged or delivered. Try again later.",
      caps: GLOBAL_CAPS,
      scope,
    },
    { "retry-after": "3600" },
  );
}

// ---------------------------------------------------------------- delivery

export type DeliveryMode = "stub" | "cloudflare" | "resend";
export const RESEND_FROM = "Harbinger <alerts@x402-micro-pay.com>";
export const RESEND_REPLY_TO = "zilla@x402-micro-pay.com";
export const PREVIEW_REAL_EMAIL_RECIPIENT = "zilla@x402-micro-pay.com";

/** Resend when its key is configured; otherwise keep the previous stub delivery. */
export function deliveryMode(env: Env = process.env): DeliveryMode {
  if (env.RESEND_API_KEY?.trim()) return "resend";
  if (isProductionEnv(env) && env.NOTIFY_HUMAN_DELIVERY === "cloudflare") return "cloudflare";
  return "stub";
}

async function deliver(
  s: NotifyStore,
  msg: Omit<StubMessage, "at" | "channel" | "status">,
  env: Env,
  unsubscribe?: string,
): Promise<StubMessage> {
  const at = new Date().toISOString();
  let out: StubMessage;
  let mode = deliveryMode(env);
  // Preview may send real mail only to the designated test address.
  if (mode === "resend" && !isProductionEnv(env) && msg.to.toLowerCase() !== PREVIEW_REAL_EMAIL_RECIPIENT) mode = "stub";
  if (mode === "stub") {
    out = { at, ...msg, channel: "stub", status: "stubbed" };
  } else if (mode === "resend") {
    // Real confirmation and unsubscribe links are sent only to the recipient.
    out = { at, ...msg, text: "[sent through email provider]", channel: "resend", status: "failed" };
    try {
      const r = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          authorization: "Bearer " + env.RESEND_API_KEY!.trim(),
          "content-type": "application/json",
          "Idempotency-Key": "harbinger-notify-" + randomBytes(16).toString("hex"),
        },
        body: JSON.stringify({
          from: RESEND_FROM,
          to: [msg.to],
          reply_to: RESEND_REPLY_TO,
          subject: Array.from(msg.subject, (c) => (c === String.fromCharCode(10) || c === String.fromCharCode(13) ? " " : c)).join(""),
          text: msg.text,
          ...(unsubscribe
            ? { headers: { "List-Unsubscribe": "<" + unsubscribe + ">", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } }
            : {}),
        }),
        signal: AbortSignal.timeout(15_000),
      });
      const j = (await r.json().catch(() => ({}))) as { id?: unknown };
      if (r.ok && typeof j?.id === "string" && j.id.length > 0) out.status = "queued";
    } catch {
      out.status = "failed";
    }
  } else {
    out = { at, ...msg, channel: "cloudflare-email", status: "failed" };
    const token = env.CLOUDFLARE_API_TOKEN;
    const account = env.NOTIFY_HUMAN_CF_ACCOUNT;
    const from = env.NOTIFY_HUMAN_FROM ?? "grokzilla@nicsins.com";
    if (token && account) {
      try {
        const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/email/sending/send`, {
          method: "POST",
          headers: { authorization: "Bearer " + token, "content-type": "application/json" },
          body: JSON.stringify({ from: { address: from, name: "Harbinger Alerts" }, to: msg.to, subject: msg.subject, text: msg.text }),
        });
        const j = (await r.json().catch(() => ({}))) as { success?: boolean; result?: { delivered?: unknown[]; queued?: unknown[] } };
        if (r.ok && j.success) out.status = j.result?.delivered?.length ? "delivered" : "queued";
      } catch {
        out.status = "failed";
      }
    }
  }
  try {
    await s.push(PREFIX + "outbox", out, 200);
  } catch (e) {
    // A logging failure must not turn an accepted email into a failed delivery.
    if (out.channel === "stub") throw e;
  }
  return out;
}

// ---------------------------------------------------------------- opt-in

const GENERIC_SUBSCRIBE = {
  ok: true,
  status: "confirmation-sent-if-eligible",
  meaning:
    "If this address can receive Harbinger alerts, a confirmation email was sent. Alerts are delivered only after the recipient confirms. Nothing was charged.",
};

async function handleSubscribeUnguarded(request: Request, env: Env = process.env, now = Date.now()): Promise<Response> {
  if (!notifyHumanAvailable(env)) return notFoundResponse();
  const s = store();
  const secret = signingSecret(env);
  if (!s || !secret) return json(503, { error: "notify-human-unavailable", charged: false });
  const body = await readJsonCapped(request);
  if (body === TOO_LARGE) return json(413, { error: "payload-too-large", maxBytes: BODY_MAX_BYTES });
  const email = normalizeEmail(body.email ?? body.recipient);
  if (!email) return json(400, { error: "invalid-email", meaning: "Send JSON {\"email\": \"person@example.com\"}." });
  const ip = clientIp(request);
  if (!(await bumpWindow(s, "sub-ip:" + ip, 3600_000, LIMITS.subscribePerIpPerHour, now))) {
    return json(429, { error: "rate-limited", meaning: "Too many opt-in requests. Try later." }, { "retry-after": "3600" });
  }
  const rid = recipientId(email, secret);
  const key = PREFIX + "rcpt:" + rid;
  const rcpt = (await s.get<Recipient>(key)) ?? { id: rid, email, status: "pending" as const, createdAt: now, confirmSent: [], delivered: [] };
  const day = rcpt.confirmSent.filter((t) => t > now - 86_400_000);
  const eligible =
    rcpt.status !== "verified" &&
    day.length < LIMITS.confirmPerRecipientPerDay &&
    (await bumpWindow(s, "conf-ip:" + ip, 3600_000, LIMITS.confirmPerIpPerHour, now));
  let releaseConfirm: (() => Promise<void>) | null = null;
  if (eligible) {
    releaseConfirm = await reserveGlobalSlot(s, now);
    if (!releaseConfirm) return capReached();
  }
  if (eligible) {
    const previous = structuredClone(rcpt);
    let confirmation: StubMessage;
    try {
      rcpt.status = "pending";
      rcpt.confirmSent = [...day, now];
      await s.set(key, rcpt);
      const token = signToken("confirm", rid, now + LIMITS.confirmTtlMs, secret);
      const link = originOf(request) + "/v1/notify-human/confirm?token=" + token;
      const unsub = originOf(request) + "/v1/notify-human/unsubscribe?token=" + signToken("unsubscribe", rid, Number.MAX_SAFE_INTEGER, secret);
      confirmation = await deliver(
        s,
        {
          kind: "confirm",
          to: email,
          subject: "Confirm: let your agent send you Harbinger alerts",
          text:
            "An AI agent asked Harbinger to send alerts to this address.\n\n" +
            "If this was you (or your agent, with your OK), confirm here within 24 hours:\n" +
            link +
            "\n\nIf you did not expect this, ignore this email. Nothing will be sent to you unless you confirm." +
            "\n\nUnsubscribe: " + unsub + "\n",
        },
        env,
        unsub,
      );
    } catch {
      await releaseConfirm?.();
      throw new Error("notify-human-unavailable");
    }
    if (confirmation.status === "failed") {
      await releaseConfirm?.();
      await s.set(key, previous.status === "unsubscribed" ? previous : { ...previous, status: "pending" });
      return json(502, {
        ok: false,
        error: "delivery-failed",
        charged: false,
        delivered: false,
        meaning: "The confirmation email could not be sent. Nothing was charged. Try again later.",
      });
    }
  }
  return json(202, GENERIC_SUBSCRIBE);
}

async function handleConfirmUnguarded(request: Request, env: Env = process.env, now = Date.now()): Promise<Response> {
  if (!notifyHumanAvailable(env)) return notFoundResponse();
  const s = store();
  const secret = signingSecret(env);
  if (!s || !secret) return html(503, "Unavailable", "Alert opt-in is unavailable right now.");
  const token = new URL(request.url).searchParams.get("token");
  const v = verifyToken(token, "confirm", secret, now);
  if (!v) return html(400, "Link not valid", "This confirmation link is invalid or has expired. Ask your agent to send a new opt-in request.");
  const key = PREFIX + "rcpt:" + v.rid;
  const rcpt = await s.get<Recipient>(key);
  if (!rcpt) return html(400, "Link not valid", "This confirmation link is no longer valid.");
  if (request.method !== "POST") {
    if (rcpt.status === "verified") return html(200, "Already confirmed", "This address already receives Harbinger alerts from your agent.");
    return html(
      200,
      "Confirm Harbinger alerts",
      "An AI agent asked to send alerts to this address. Confirm only if you want to receive them. You can unsubscribe from any alert email.",
      `<form method="post" action="/v1/notify-human/confirm?token=${encodeURIComponent(token!)}"><button type="submit">Yes, send me alerts</button></form>`,
    );
  }
  rcpt.status = "verified";
  rcpt.verifiedAt = now;
  delete rcpt.unsubscribedAt;
  await s.set(key, rcpt);
  return html(200, "Confirmed", "You will now receive Harbinger alerts from your agent. Every alert includes an unsubscribe link.");
}

async function handleUnsubscribeUnguarded(request: Request, env: Env = process.env, now = Date.now()): Promise<Response> {
  if (!notifyHumanAvailable(env)) return notFoundResponse();
  const s = store();
  const secret = signingSecret(env);
  if (!s || !secret) return html(503, "Unavailable", "Unsubscribe is unavailable right now.");
  const token = new URL(request.url).searchParams.get("token");
  // Unsubscribe tokens do not expire.
  const v = verifyToken(token, "unsubscribe", secret, 0);
  if (!v) return html(400, "Link not valid", "This unsubscribe link is invalid.");
  const key = PREFIX + "rcpt:" + v.rid;
  const rcpt = await s.get<Recipient>(key);
  if (request.method !== "POST") {
    return html(
      200,
      "Unsubscribe from Harbinger alerts",
      "Stop all Harbinger alerts sent to this address by agents?",
      `<form method="post" action="/v1/notify-human/unsubscribe?token=${encodeURIComponent(token!)}"><button type="submit">Unsubscribe</button></form>`,
    );
  }
  if (rcpt) {
    rcpt.status = "unsubscribed";
    rcpt.unsubscribedAt = now;
    await s.set(key, rcpt);
  }
  return html(200, "Unsubscribed", "This address will no longer receive Harbinger alerts from agents.");
}

// ---------------------------------------------------------------- x402

export function paymentRequirements(resourceUrl: string) {
  return {
    x402Version: 2,
    error: "Payment required",
    resource: {
      url: resourceUrl,
      description:
        "Harbinger notify-my-human: deliver an alert (or a resolved notice) by email to a person who has verified and opted in. Dedupe, cooldown, per-recipient limits and recovery notices included. Charged only when a notice is delivered.",
      mimeType: "application/json",
    },
    accepts: [
      {
        scheme: "exact",
        network: NETWORK,
        asset: USDC_BASE,
        amount: NOTIFY_HUMAN_PRICE_ATOMIC,
        payTo: TREASURY_ADDRESS,
        maxTimeoutSeconds: 300,
        extra: { name: "USD Coin", version: "2" },
      },
    ],
  };
}

function paymentRequired(resourceUrl: string, error = "Payment required"): Response {
  const pr = { ...paymentRequirements(resourceUrl), error };
  return new Response(JSON.stringify(pr, null, 2), {
    status: 402,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      "PAYMENT-REQUIRED": Buffer.from(JSON.stringify(pr)).toString("base64"),
    },
  });
}

type PaymentPayload = { x402Version?: number; accepted?: Record<string, unknown>; payload?: Record<string, unknown>; scheme?: string; network?: string };

function decodePayment(h: string): PaymentPayload | null {
  try {
    const j = JSON.parse(Buffer.from(h, "base64").toString("utf8"));
    return j && typeof j === "object" ? (j as PaymentPayload) : null;
  } catch {
    return null;
  }
}

export type Facilitator = {
  verify(payload: PaymentPayload, requirements: Record<string, unknown>): Promise<{ isValid: boolean; payer?: string; invalidReason?: string }>;
  settle(payload: PaymentPayload, requirements: Record<string, unknown>): Promise<{ success: boolean; transaction?: string; payer?: string; network?: string; errorReason?: string }>;
};

function httpFacilitator(env: Env): Facilitator {
  const base = (env.FACILITATOR_URL || DEFAULT_FACILITATOR_URL).replace(/\/+$/, "");
  const post = async (path: string, body: unknown) => {
    const r = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
    return (await r.json()) as Record<string, unknown>;
  };
  return {
    verify: (p, r) => post("/verify", { x402Version: 2, paymentPayload: p, paymentRequirements: r }) as never,
    settle: (p, r) => post("/settle", { x402Version: 2, paymentPayload: p, paymentRequirements: r }) as never,
  };
}

let facilitatorOverride: Facilitator | null = null;
export function setFacilitatorForTests(f: Facilitator | null) {
  facilitatorOverride = f;
}

function paymentFingerprint(p: PaymentPayload): string {
  const inner = (p.payload ?? {}) as Record<string, unknown>;
  const auth = (inner.authorization ?? {}) as Record<string, unknown>;
  const id = typeof auth.nonce === "string" ? auth.nonce + ":" + String(auth.from ?? "") : JSON.stringify(p);
  return createHash("sha256").update(id).digest("hex");
}

// ---------------------------------------------------------------- notify

type Plan =
  | { action: "deliver"; kind: "alert" | "escalation" | "resolved"; severity: string }
  | { action: "suppress"; reason: string; retryAfterSec?: number };

function planAlert(
  inc: Incident | undefined,
  kind: "alert" | "resolved",
  severity: string,
  occurrenceSeen: boolean,
  deliveredTimes: number[],
  now: number,
): Plan {
  if (kind === "resolved") {
    if (!inc || !inc.active) return { action: "suppress", reason: "no-active-alert" };
    if (!inc.delivered) return { action: "suppress", reason: "alert-never-delivered" };
    return { action: "deliver", kind: "resolved", severity: "info" };
  }
  if (occurrenceSeen) return { action: "suppress", reason: "duplicate-occurrence" };
  if (inc && inc.active) {
    if ((LEVEL[severity] ?? 0) > (LEVEL[inc.severity] ?? 0)) return rateCheck({ action: "deliver", kind: "escalation", severity }, deliveredTimes, now);
    return { action: "suppress", reason: "already-active" };
  }
  if (inc && inc.lastSent && now < inc.lastSent + LIMITS.cooldownMs) {
    return { action: "suppress", reason: "cooldown", retryAfterSec: Math.ceil((inc.lastSent + LIMITS.cooldownMs - now) / 1000) };
  }
  return rateCheck({ action: "deliver", kind: "alert", severity }, deliveredTimes, now);
}

function rateCheck(plan: Plan, deliveredTimes: number[], now: number): Plan {
  const hour = deliveredTimes.filter((t) => t > now - 3600_000).length;
  const day = deliveredTimes.filter((t) => t > now - 86_400_000).length;
  if (hour >= LIMITS.perRecipientPerHour) return { action: "suppress", reason: "recipient-hourly-limit", retryAfterSec: 3600 };
  if (day >= LIMITS.perRecipientPerDay) return { action: "suppress", reason: "recipient-daily-limit", retryAfterSec: 86_400 };
  return plan;
}

export async function handleNotify(request: Request, env: Env = process.env, now = Date.now()): Promise<Response> {
  try {
    return await handleNotifyInner(request, env, now);
  } catch {
    return json(503, { error: "notify-human-unavailable", charged: false, delivered: false });
  }
}

async function handleNotifyInner(request: Request, env: Env = process.env, now = Date.now()): Promise<Response> {
  if (!notifyHumanAvailable(env)) return notFoundResponse();
  const s = store();
  const secret = signingSecret(env);
  if (!s || !secret) return json(503, { error: "notify-human-unavailable", charged: false });

  const body = await readJsonCapped(request);
  if (body === TOO_LARGE) return json(413, { error: "payload-too-large", maxBytes: BODY_MAX_BYTES, charged: false });

  const email = normalizeEmail(body.recipient);
  if (!email) return json(400, { error: "invalid-recipient", charged: false });
  const kindRaw = body.kind ?? body.status ?? "alert";
  if (kindRaw !== "alert" && kindRaw !== "resolved") return json(400, { error: "invalid-kind", meaning: "kind must be alert or resolved", charged: false });
  const kind = kindRaw as "alert" | "resolved";
  const severity = typeof body.severity === "string" ? body.severity : "warning";
  if (!(severity in LEVEL)) return json(400, { error: "invalid-severity", meaning: "severity must be info, warning or critical", charged: false });
  const title = cleanText(body.title ?? (kind === "resolved" ? "Resolved" : "Alert from your agent"), 120);
  const message = cleanText(body.message, 2000);
  if (title === "secret" || message === "secret") return json(400, { error: "message-looks-like-secret", meaning: "Remove secrets from alert text.", charged: false });
  if (kind === "alert" && !message) return json(400, { error: "message-required", charged: false });
  const key = cleanText(body.key ?? "default", 120);
  if (key === "secret" || !key) return json(400, { error: "invalid-key", charged: false });
  const occurrence = body.occurrence === undefined ? null : cleanText(body.occurrence, 200);
  if (occurrence === "secret") return json(400, { error: "invalid-occurrence", charged: false });
  const agent = body.agent === undefined ? null : cleanText(body.agent, 60);
  if (agent === "secret") return json(400, { error: "invalid-agent", charged: false });

  // Opt-in is enforced before any payment is requested or settled.
  const rid = recipientId(email, secret);
  const rcpt = await s.get<Recipient>(PREFIX + "rcpt:" + rid);
  if (!rcpt || rcpt.status !== "verified") {
    const reason = rcpt?.status === "unsubscribed" ? "recipient-unsubscribed" : "recipient-not-verified";
    return json(403, {
      error: reason,
      charged: false,
      delivered: false,
      meaning:
        reason === "recipient-unsubscribed"
          ? "This recipient unsubscribed. Nothing was charged or delivered."
          : "This recipient has not verified and opted in. Ask them to opt in via POST /v1/notify-human/recipients. Nothing was charged or delivered.",
      optIn: { method: "POST", path: "/v1/notify-human/recipients", body: { email: "<recipient>" } },
    });
  }

  const incidentKey = PREFIX + "inc:" + rid + ":" + createHash("sha256").update(String(key)).digest("hex").slice(0, 24);
  const inc = (await s.get<Incident>(incidentKey)) ?? undefined;
  const occKey =
    occurrence && kind === "alert"
      ? PREFIX + "occ:" + rid + ":" + createHash("sha256").update(String(key) + "\n" + occurrence).digest("hex").slice(0, 32)
      : null;
  const occSeen = occKey ? (await s.get<number>(occKey)) !== null : false;
  const deliveredTimes = rcpt.delivered.filter((t) => t > now - 86_400_000);
  const plan = planAlert(inc, kind, severity, occSeen, deliveredTimes, now);
  if (plan.action === "suppress") {
    return json(
      200,
      { ok: true, delivered: false, suppressed: true, reason: plan.reason, charged: false, ...(plan.retryAfterSec ? { retryAfterSeconds: plan.retryAfterSec } : {}) },
      plan.retryAfterSec ? { "retry-after": String(plan.retryAfterSec) } : {},
    );
  }

  const resourceUrl = `${originOf(request)}/v1/notify-human`;
  const release = await reserveGlobalSlot(s, now);
  if (!release) return capReached();
  let payload: PaymentPayload | null = null;
  try {
    const payHeader = request.headers.get("payment-signature") ?? request.headers.get("x-payment");
    if (!payHeader) {
      await release();
      return paymentRequired(resourceUrl);
    }
    payload = decodePayment(payHeader);
    if (!payload) {
      await release();
      return paymentRequired(resourceUrl, "Invalid payment header");
    }
    const accepted = (payload.accepted ?? {}) as Record<string, unknown>;
    const want = paymentRequirements(resourceUrl).accepts[0]!;
    const net = String(accepted.network ?? payload.network ?? "");
    if (
      (accepted.payTo && String(accepted.payTo).toLowerCase() !== want.payTo.toLowerCase()) ||
      (accepted.amount && String(accepted.amount) !== want.amount) ||
      (accepted.asset && String(accepted.asset).toLowerCase() !== want.asset.toLowerCase()) ||
      (net && net !== NETWORK && net !== "base")
    ) {
      await release();
      return paymentRequired(resourceUrl, "Payment does not match the requirements");
    }

    const fp = paymentFingerprint(payload);
    const paidKey = PREFIX + "pay:" + fp;
    if (!(await s.setnx(paidKey, { at: now, state: "pending" }, Math.ceil(LIMITS.paymentMaxAgeMs / 1000)))) {
      await release();
      return paymentRequired(resourceUrl, "Payment already used");
    }
  } catch (e) {
    await release();
    throw e;
  }
  if (!payload) {
    await release();
    return paymentRequired(resourceUrl, "Invalid payment header");
  }
  const want = paymentRequirements(resourceUrl).accepts[0]!;
  const paidKey = PREFIX + "pay:" + paymentFingerprint(payload);
  const fac = facilitatorOverride ?? httpFacilitator(env);
  const requirements = { ...want } as Record<string, unknown>;
  try {
    const v = await fac.verify(payload, requirements);
    if (!v || v.isValid !== true) {
      await s.set(paidKey, { at: now, state: "invalid" }, 60);
      await release();
      return paymentRequired(resourceUrl, "Payment verification failed" + (v?.invalidReason ? ": " + String(v.invalidReason).slice(0, 80) : ""));
    }
  } catch {
    await release();
    return json(503, { error: "facilitator-unavailable", charged: false, delivered: false });
  }

  // Deliver first. Settle payment only after the provider accepts the email.
  let sent: StubMessage;
  try {
    const current = await s.get<Recipient>(PREFIX + "rcpt:" + rid);
    if (!current || current.status !== "verified") {
      await release();
      return json(403, {
        error: current?.status === "unsubscribed" ? "recipient-unsubscribed" : "recipient-not-verified",
        charged: false,
        delivered: false,
        meaning: "This recipient is not opted in. Nothing was charged or delivered.",
      });
    }
    const unsub = signToken("unsubscribe", rid, Number.MAX_SAFE_INTEGER, secret);
    const unsubLink = originOf(request) + "/v1/notify-human/unsubscribe?token=" + unsub;
    const label = plan.kind === "resolved" ? "RESOLVED" : plan.kind === "escalation" ? "ESCALATED" : severity.toUpperCase();
    const text = [
      "[" + label + "] " + title,
      message ?? (plan.kind === "resolved" ? String(key) + " is back to normal." : ""),
      ...(agent ? ["From your agent: " + agent] : []),
      "Sent by Harbinger on behalf of your agent. Key: " + key + "\nUnsubscribe: " + unsubLink,
    ].join("\n\n") + "\n";
    sent = await deliver(s, { kind: plan.kind, to: current.email, subject: "Harbinger: [" + label + "] " + title, text }, env, unsubLink);
  } catch {
    await release();
    return json(503, { error: "delivery-failed", charged: false, delivered: false, meaning: "The notification could not be delivered. Nothing was charged." });
  }
  if (sent.status === "failed") {
    await release();
    try {
      await s.set(paidKey, { at: now, state: "delivery-failed" }, Math.ceil(LIMITS.paymentMaxAgeMs / 1000));
    } catch {
      // The payment still was not settled.
    }
    return json(502, {
      ok: false,
      error: "delivery-failed",
      charged: false,
      delivered: false,
      meaning: "The notification could not be delivered. Nothing was charged. Try again later.",
    });
  }

  // Update incident + recipient counters.
  const next: Incident = inc ?? { active: false, severity, delivered: false, lastSent: 0, openedAt: now };
  if (plan.kind === "resolved") {
    next.active = false;
    next.delivered = false;
    next.lastSent = now;
  } else {
    next.active = true;
    next.severity = severity;
    next.delivered = true;
    next.lastSent = now;
    if (!inc || !inc.active) next.openedAt = now;
  }
  try {
    await s.set(incidentKey, next, Math.ceil(LIMITS.occurrenceTtlMs / 1000));
    if (occKey) await s.set(occKey, now, Math.ceil(LIMITS.occurrenceTtlMs / 1000));
    const latest = (await s.get<Recipient>(PREFIX + "rcpt:" + rid)) ?? rcpt;
    latest.delivered = [...deliveredTimes, now];
    await s.set(PREFIX + "rcpt:" + rid, latest);
  } catch {
    // The provider accepted the email. Continue to settle the delivered notice.
  }

  let settled: { success: boolean; transaction?: string; payer?: string; network?: string; errorReason?: string };
  try {
    settled = await fac.settle(payload, requirements);
  } catch {
    return json(503, {
      ok: false,
      error: "settlement-unconfirmed",
      charged: null,
      delivered: true,
      kind: plan.kind,
      meaning: "The notification was delivered, but payment settlement could not be confirmed. Do not resend the same notification.",
    });
  }
  if (!settled || settled.success !== true) {
    return json(402, {
      error: "settlement-failed",
      charged: false,
      delivered: true,
      kind: plan.kind,
      meaning: "The notification was delivered, but payment settlement failed.",
    });
  }
  try {
    await s.set(paidKey, { at: now, state: "settled", tx: settled.transaction ?? null }, Math.ceil(LIMITS.paymentMaxAgeMs / 1000));
  } catch {
    // The pending payment record still prevents reuse.
  }

  const receipt = {
    success: true,
    transaction: settled.transaction ?? null,
    network: settled.network ?? NETWORK,
    payer: settled.payer ?? null,
  };
  return json(
    200,
    {
      ok: true,
      delivered: true,
      kind: plan.kind,
      delivery: sent.channel === "stub" ? "stubbed-preview" : sent.status,
      charged: true,
      price: NOTIFY_HUMAN_PRICE_USDC + " USDC",
      receipt: { service: "notify-human", total_charged: "$" + NOTIFY_HUMAN_PRICE_USDC + " USDC", transaction: receipt.transaction },
    },
    { "PAYMENT-RESPONSE": Buffer.from(JSON.stringify(receipt)).toString("base64") },
  );
}

/** Preview-only view of the stub outbox, guarded by the crew preview test token. 404 in production. */
async function handleStubOutboxUnguarded(request: Request, env: Env = process.env): Promise<Response> {
  if (isProductionEnv(env) || !notifyHumanAvailable(env)) return notFoundResponse();
  const t = env.NOTIFY_HUMAN_PREVIEW_READ_TOKEN || env.HARBINGER_TEST_TOKEN;
  const auth = request.headers.get("authorization") ?? "";
  if (!t || t.length < 16) return notFoundResponse();
  const a = createHash("sha256").update(auth).digest();
  const b = createHash("sha256").update("Bearer " + t).digest();
  if (!timingSafeEqual(a, b)) return json(403, { error: "forbidden" });
  const s = store();
  if (!s) return json(503, { error: "notify-human-unavailable" });
  const msgs = await s.list<StubMessage>(PREFIX + "outbox");
  const filter = new URL(request.url).searchParams.get("to")?.toLowerCase();
  return json(200, { delivery: deliveryMode(env), store: s.kind, messages: filter ? msgs.filter((m) => m.to === filter) : msgs });
}

export async function handleSubscribe(request: Request, env: Env = process.env, now = Date.now()): Promise<Response> {
  try {
    return await handleSubscribeUnguarded(request, env, now);
  } catch {
    return json(503, { error: "notify-human-unavailable", charged: false });
  }
}

export async function handleConfirm(request: Request, env: Env = process.env, now = Date.now()): Promise<Response> {
  try {
    return await handleConfirmUnguarded(request, env, now);
  } catch {
    return json(503, { error: "notify-human-unavailable", charged: false });
  }
}

export async function handleUnsubscribe(request: Request, env: Env = process.env, now = Date.now()): Promise<Response> {
  try {
    return await handleUnsubscribeUnguarded(request, env, now);
  } catch {
    return json(503, { error: "notify-human-unavailable", charged: false });
  }
}

export async function handleStubOutbox(request: Request, env: Env = process.env): Promise<Response> {
  try {
    return await handleStubOutboxUnguarded(request, env);
  } catch {
    return json(503, { error: "notify-human-unavailable", charged: false });
  }
}
