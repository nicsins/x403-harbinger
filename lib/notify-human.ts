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
  channel: "stub" | "cloudflare-email";
  status: "stubbed" | "delivered" | "queued" | "failed";
};

export interface NotifyStore {
  kind: "memory" | "upstash";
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

const g = globalThis as unknown as { __harbingerNotifyHumanStore?: MemoryNotifyStore; __harbingerNotifyHumanSecret?: string };

/**
 * Preview and local: in-memory only, so preview writes never reach the production KV
 * (KV_REST_API_* is shared by Production and Preview on this project).
 * Production (only if explicitly enabled): a dedicated NOTIFY_HUMAN_KV_* database, else fail closed.
 */
export function notifyStoreFromEnv(env: Env = process.env): NotifyStore | null {
  if (isProductionEnv(env)) {
    const url = env.NOTIFY_HUMAN_KV_REST_API_URL;
    const token = env.NOTIFY_HUMAN_KV_REST_API_TOKEN;
    if (url && token) return new UpstashNotifyStore(url, token);
    return null;
  }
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

// ---------------------------------------------------------------- delivery

export type DeliveryMode = "stub" | "cloudflare";

/** Preview always stubs. Real Cloudflare sending only in production with NOTIFY_HUMAN_DELIVERY=cloudflare. */
export function deliveryMode(env: Env = process.env): DeliveryMode {
  if (isProductionEnv(env) && env.NOTIFY_HUMAN_DELIVERY === "cloudflare") return "cloudflare";
  return "stub";
}

async function deliver(s: NotifyStore, msg: Omit<StubMessage, "at" | "channel" | "status">, env: Env): Promise<StubMessage> {
  const at = new Date().toISOString();
  let out: StubMessage;
  if (deliveryMode(env) === "stub") {
    out = { at, ...msg, channel: "stub", status: "stubbed" };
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
  await s.push(PREFIX + "outbox", out, 200);
  return out;
}

// ---------------------------------------------------------------- opt-in

const GENERIC_SUBSCRIBE = {
  ok: true,
  status: "confirmation-sent-if-eligible",
  meaning:
    "If this address can receive Harbinger alerts, a confirmation email was sent. Alerts are delivered only after the recipient confirms. Nothing was charged.",
};

export async function handleSubscribe(request: Request, env: Env = process.env, now = Date.now()): Promise<Response> {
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
  if (eligible) {
    rcpt.status = "pending";
    rcpt.confirmSent = [...day, now];
    await s.set(key, rcpt);
    const token = signToken("confirm", rid, now + LIMITS.confirmTtlMs, secret);
    const link = `${originOf(request)}/v1/notify-human/confirm?token=${token}`;
    await deliver(
      s,
      {
        kind: "confirm",
        to: email,
        subject: "Confirm: let your agent send you Harbinger alerts",
        text:
          "An AI agent asked Harbinger to send alerts to this address.\n\n" +
          "If this was you (or your agent, with your OK), confirm here within 24 hours:\n" +
          link +
          "\n\nIf you did not expect this, ignore this email. Nothing will be sent to you unless you confirm.",
      },
      env,
    );
  }
  return json(202, GENERIC_SUBSCRIBE);
}

export async function handleConfirm(request: Request, env: Env = process.env, now = Date.now()): Promise<Response> {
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

export async function handleUnsubscribe(request: Request, env: Env = process.env, now = Date.now()): Promise<Response> {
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
  const payHeader = request.headers.get("payment-signature") ?? request.headers.get("x-payment");
  if (!payHeader) return paymentRequired(resourceUrl);
  const payload = decodePayment(payHeader);
  if (!payload) return paymentRequired(resourceUrl, "Invalid payment header");
  const accepted = (payload.accepted ?? {}) as Record<string, unknown>;
  const want = paymentRequirements(resourceUrl).accepts[0]!;
  const net = String(accepted.network ?? payload.network ?? "");
  if (
    (accepted.payTo && String(accepted.payTo).toLowerCase() !== want.payTo.toLowerCase()) ||
    (accepted.amount && String(accepted.amount) !== want.amount) ||
    (accepted.asset && String(accepted.asset).toLowerCase() !== want.asset.toLowerCase()) ||
    (net && net !== NETWORK && net !== "base")
  ) {
    return paymentRequired(resourceUrl, "Payment does not match the requirements");
  }

  const fp = paymentFingerprint(payload);
  const paidKey = PREFIX + "pay:" + fp;
  if (!(await s.setnx(paidKey, { at: now, state: "pending" }, Math.ceil(LIMITS.paymentMaxAgeMs / 1000)))) {
    return paymentRequired(resourceUrl, "Payment already used");
  }
  const fac = facilitatorOverride ?? httpFacilitator(env);
  const requirements = { ...want } as Record<string, unknown>;
  let settled: { success: boolean; transaction?: string; payer?: string; network?: string; errorReason?: string };
  try {
    const v = await fac.verify(payload, requirements);
    if (!v || v.isValid !== true) {
      await s.set(paidKey, { at: now, state: "invalid" }, 60);
      return paymentRequired(resourceUrl, "Payment verification failed" + (v?.invalidReason ? ": " + String(v.invalidReason).slice(0, 80) : ""));
    }
    settled = await fac.settle(payload, requirements);
  } catch {
    return json(503, { error: "facilitator-unavailable", charged: false, delivered: false });
  }
  if (!settled || settled.success !== true) {
    return paymentRequired(resourceUrl, "Payment settlement failed" + (settled?.errorReason ? ": " + String(settled.errorReason).slice(0, 80) : ""));
  }
  await s.set(paidKey, { at: now, state: "settled", tx: settled.transaction ?? null }, Math.ceil(LIMITS.paymentMaxAgeMs / 1000));

  // Deliver.
  const unsub = signToken("unsubscribe", rid, Number.MAX_SAFE_INTEGER, secret);
  const unsubLink = `${originOf(request)}/v1/notify-human/unsubscribe?token=${unsub}`;
  const label = plan.kind === "resolved" ? "RESOLVED" : plan.kind === "escalation" ? "ESCALATED" : severity.toUpperCase();
  const text =
    `[${label}] ${title}\n\n` +
    (message ?? (plan.kind === "resolved" ? `${key} is back to normal.` : "")) +
    (agent ? `\n\nFrom your agent: ${agent}` : "") +
    `\n\nSent by Harbinger on behalf of your agent. Key: ${key}\nUnsubscribe: ${unsubLink}\n`;
  const sent = await deliver(s, { kind: plan.kind, to: rcpt.email, subject: `Harbinger: [${label}] ${title}`, text }, env);

  // Update incident + recipient counters.
  const next: Incident = inc ?? { active: false, severity, delivered: false, lastSent: 0, openedAt: now };
  if (plan.kind === "resolved") {
    next.active = false;
    next.delivered = false;
    next.lastSent = now;
  } else {
    next.active = true;
    next.severity = severity;
    next.delivered = sent.status !== "failed";
    next.lastSent = now;
    if (!inc || !inc.active) next.openedAt = now;
  }
  await s.set(incidentKey, next, Math.ceil(LIMITS.occurrenceTtlMs / 1000));
  if (occKey) await s.set(occKey, now, Math.ceil(LIMITS.occurrenceTtlMs / 1000));
  rcpt.delivered = [...deliveredTimes, now];
  await s.set(PREFIX + "rcpt:" + rid, rcpt);

  const receipt = {
    success: true,
    transaction: settled.transaction ?? null,
    network: settled.network ?? NETWORK,
    payer: settled.payer ?? null,
  };
  return json(
    sent.status === "failed" ? 502 : 200,
    {
      ok: sent.status !== "failed",
      delivered: sent.status !== "failed",
      kind: plan.kind,
      delivery: sent.channel === "stub" ? "stubbed-preview" : sent.status,
      charged: true,
      price: `${NOTIFY_HUMAN_PRICE_USDC} USDC`,
      receipt: { service: "notify-human", total_charged: `$${NOTIFY_HUMAN_PRICE_USDC} USDC`, transaction: receipt.transaction },
    },
    { "PAYMENT-RESPONSE": Buffer.from(JSON.stringify(receipt)).toString("base64") },
  );
}

/** Preview-only view of the stub outbox, guarded by the crew preview test token. 404 in production. */
export async function handleStubOutbox(request: Request, env: Env = process.env): Promise<Response> {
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
