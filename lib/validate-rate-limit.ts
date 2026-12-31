/**
 * Rate limiter for /api/validate.
 *
 * Enforces:
 * - 5 runs per minute per client IP (IPv6 keyed by /64 prefix)
 * - 50 runs per day per client IP
 * - Per-target-host cap (10/min, 100/day) for probe mode (normalized hostname)
 * - Trusts ONLY platform-set x-vercel-forwarded-for (ignores spoofable X-Forwarded-For / X-Real-IP / Forwarded)
 *
 * Backends:
 * - Upstash Redis REST (KV_REST_API_URL + KV_REST_API_TOKEN or UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN)
 * - In-memory fallback when Redis env vars are unset (process-local; dev/preview/tests)
 */
import net from "node:net";
import { normalizeHostname, parseIpv6ToBigInt, SsrfError } from "./validate-ssrf";

export type RateLimitLimits = {
  ipPerMinute: number;
  ipPerDay: number;
  hostPerMinute: number;
  hostPerDay: number;
};

export const DEFAULT_RATE_LIMITS: RateLimitLimits = {
  ipPerMinute: 5,
  ipPerDay: 50,
  hostPerMinute: 10,
  hostPerDay: 100,
};

export type RateLimitScope = "ip_minute" | "ip_day" | "target_host_minute" | "target_host_day";

export type RateLimitDecision =
  | { allowed: true; backend: "upstash" | "memory" }
  | { allowed: false; backend: "upstash" | "memory"; scope: RateLimitScope; retryAfterSeconds: number };

export interface CounterBackend {
  readonly kind: "upstash" | "memory";
  increment(key: string, windowMs: number, nowMs: number): Promise<{ count: number; resetAtMs: number }>;
}

export const UPSTASH_TIMEOUT_MS = 2_000;

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

/** Normalize an IP for rate-limit bucketing: IPv4 exact, IPv6 truncated to /64 prefix. */
export function normalizeClientIpKey(raw: string): string {
  const trimmed = raw.trim().replace(/^\[|\]$/g, "");
  if (!trimmed) return "local";
  const kind = net.isIP(trimmed);
  if (kind === 4) return trimmed;
  if (kind === 6) {
    const v = parseIpv6ToBigInt(trimmed);
    if (v === null) return "local";
    // Unwrap IPv4-mapped IPv6 to IPv4 key
    if ((v >> 32n) === 0xffffn) {
      const n = Number(v & 0xffffffffn);
      return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff].join(".");
    }
    // Key IPv6 by /64 prefix (top 4 16-bit groups)
    const g0 = Number((v >> 112n) & 0xffffn).toString(16);
    const g1 = Number((v >> 96n) & 0xffffn).toString(16);
    const g2 = Number((v >> 80n) & 0xffffn).toString(16);
    const g3 = Number((v >> 64n) & 0xffffn).toString(16);
    return g0 + ":" + g1 + ":" + g2 + ":" + g3 + "::/64";
  }
  return "local";
}

/** Trust ONLY x-vercel-forwarded-for (set by Vercel edge). Ignore spoofable X-Forwarded-For / X-Real-IP. */
export function extractClientIp(headers: Headers): string {
  const vff = headers.get("x-vercel-forwarded-for");
  if (vff) {
    const first = vff.split(",")[0]?.trim() ?? "";
    if (first && net.isIP(first.replace(/^\[|\]$/g, ""))) {
      return normalizeClientIpKey(first);
    }
  }
  return "local";
}

export class MemoryCounterBackend implements CounterBackend {
  readonly kind = "memory" as const;
  private readonly buckets = new Map<string, { count: number; resetAtMs: number }>();

  async increment(key: string, windowMs: number, nowMs: number): Promise<{ count: number; resetAtMs: number }> {
    if (this.buckets.size > 5000) {
      for (const [k, v] of this.buckets) {
        if (nowMs >= v.resetAtMs) this.buckets.delete(k);
      }
    }
    const existing = this.buckets.get(key);
    if (!existing || nowMs >= existing.resetAtMs) {
      const next = { count: 1, resetAtMs: nowMs + windowMs };
      this.buckets.set(key, next);
      return next;
    }
    existing.count += 1;
    return existing;
  }

  clear(): void {
    this.buckets.clear();
  }
}

const INCR_EXPIRE_LUA = [
  "local c = redis.call('INCR', KEYS[1])",
  "if c == 1 then redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[1])) end",
  "local ttl = redis.call('PTTL', KEYS[1])",
  "if ttl < 0 then redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[1])) ttl = tonumber(ARGV[1]) end",
  "return {c, ttl}",
].join("\n");

export class UpstashCounterBackend implements CounterBackend {
  readonly kind = "upstash" as const;
  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly deadlineAt?: number,
  ) {}

  async increment(key: string, windowMs: number, nowMs: number): Promise<{ count: number; resetAtMs: number }> {
    let timeoutMs = UPSTASH_TIMEOUT_MS;
    if (this.deadlineAt !== undefined) {
      const remaining = Math.floor(this.deadlineAt - Date.now());
      if (remaining <= 0) throw new SsrfError("deadline_exceeded", "Validation request exceeded its time budget.");
      timeoutMs = Math.min(UPSTASH_TIMEOUT_MS, remaining);
    }
    const signal = AbortSignal.timeout(timeoutMs);
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => {
        if (this.deadlineAt !== undefined && Date.now() >= this.deadlineAt) {
          reject(new SsrfError("deadline_exceeded", "Validation request exceeded its time budget."));
        } else {
          reject(new Error("upstash rate limit timeout"));
        }
      };
      signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      return await Promise.race([this.request(key, windowMs, nowMs, signal), aborted]);
    } finally {
      if (onAbort) signal.removeEventListener("abort", onAbort);
    }
  }

  private async request(key: string, windowMs: number, nowMs: number, signal: AbortSignal): Promise<{ count: number; resetAtMs: number }> {
    const res = await fetch(this.url.replace(/\/$/, ""), {
      method: "POST",
      headers: {
        authorization: "Bearer " + this.token,
        "content-type": "application/json",
      },
      body: JSON.stringify(["EVAL", INCR_EXPIRE_LUA, 1, key, String(windowMs)]),
      cache: "no-store",
      signal,
    });
    if (!res.ok) throw new Error("upstash rate limit HTTP " + res.status);
    const body = (await res.json()) as { result?: [number, number]; error?: string };
    if (body.error || !Array.isArray(body.result)) {
      throw new Error("upstash rate limit error");
    }
    const count = Number(body.result[0]);
    const ttlMs = Math.max(1000, Number(body.result[1]));
    return { count, resetAtMs: nowMs + ttlMs };
  }
}

class DeadlineCounterBackend implements CounterBackend {
  readonly kind: "upstash" | "memory";
  constructor(
    private readonly inner: CounterBackend,
    private readonly deadlineAt: number,
  ) {
    this.kind = inner.kind;
  }
  async increment(key: string, windowMs: number, nowMs: number) {
    if (Date.now() >= this.deadlineAt) {
      throw new SsrfError("deadline_exceeded", "Validation request exceeded its time budget.");
    }
    return this.inner.increment(key, windowMs, nowMs);
  }
}

export class ValidateRateLimiter {
  constructor(
    private readonly backend: CounterBackend,
    private readonly limits: RateLimitLimits = DEFAULT_RATE_LIMITS,
  ) {}

  get backendKind(): "upstash" | "memory" {
    return this.backend.kind;
  }

  async check(params: { clientIp: string; targetHost?: string; nowMs?: number }): Promise<RateLimitDecision> {
    const now = params.nowMs ?? Date.now();
    const ipKey = normalizeClientIpKey(params.clientIp);

    const ipMin = await this.backend.increment("harbinger:validate:rl:ip:m:" + ipKey, MINUTE_MS, now);
    if (ipMin.count > this.limits.ipPerMinute) {
      return {
        allowed: false,
        backend: this.backend.kind,
        scope: "ip_minute",
        retryAfterSeconds: Math.max(1, Math.ceil((ipMin.resetAtMs - now) / 1000)),
      };
    }

    const ipDay = await this.backend.increment("harbinger:validate:rl:ip:d:" + ipKey, DAY_MS, now);
    if (ipDay.count > this.limits.ipPerDay) {
      return {
        allowed: false,
        backend: this.backend.kind,
        scope: "ip_day",
        retryAfterSeconds: Math.max(1, Math.ceil((ipDay.resetAtMs - now) / 1000)),
      };
    }

    if (params.targetHost) {
      const hostKey = normalizeHostname(params.targetHost);
      const hostMin = await this.backend.increment("harbinger:validate:rl:host:m:" + hostKey, MINUTE_MS, now);
      if (hostMin.count > this.limits.hostPerMinute) {
        return {
          allowed: false,
          backend: this.backend.kind,
          scope: "target_host_minute",
          retryAfterSeconds: Math.max(1, Math.ceil((hostMin.resetAtMs - now) / 1000)),
        };
      }

      const hostDay = await this.backend.increment("harbinger:validate:rl:host:d:" + hostKey, DAY_MS, now);
      if (hostDay.count > this.limits.hostPerDay) {
        return {
          allowed: false,
          backend: this.backend.kind,
          scope: "target_host_day",
          retryAfterSeconds: Math.max(1, Math.ceil((hostDay.resetAtMs - now) / 1000)),
        };
      }
    }

    return { allowed: true, backend: this.backend.kind };
  }

  async checkTargetHostOnly(params: { targetHost: string; nowMs?: number }): Promise<RateLimitDecision> {
    const now = params.nowMs ?? Date.now();
    const hostKey = normalizeHostname(params.targetHost);
    const hostMin = await this.backend.increment("harbinger:validate:rl:host:m:" + hostKey, MINUTE_MS, now);
    if (hostMin.count > this.limits.hostPerMinute) {
      return {
        allowed: false,
        backend: this.backend.kind,
        scope: "target_host_minute",
        retryAfterSeconds: Math.max(1, Math.ceil((hostMin.resetAtMs - now) / 1000)),
      };
    }
    const hostDay = await this.backend.increment("harbinger:validate:rl:host:d:" + hostKey, DAY_MS, now);
    if (hostDay.count > this.limits.hostPerDay) {
      return {
        allowed: false,
        backend: this.backend.kind,
        scope: "target_host_day",
        retryAfterSeconds: Math.max(1, Math.ceil((hostDay.resetAtMs - now) / 1000)),
      };
    }
    return { allowed: true, backend: this.backend.kind };
  }
}

const g = globalThis as unknown as { __harbingerValidateRateLimitMem?: MemoryCounterBackend };
function sharedMemoryBackend(): MemoryCounterBackend {
  if (!g.__harbingerValidateRateLimitMem) {
    g.__harbingerValidateRateLimitMem = new MemoryCounterBackend();
  }
  return g.__harbingerValidateRateLimitMem;
}

export function createValidateRateLimiterFromEnv(
  env: Record<string, string | undefined> = process.env,
  limits: RateLimitLimits = DEFAULT_RATE_LIMITS,
  deadlineAt?: number,
): ValidateRateLimiter {
  const url = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL;
  const token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN;
  let backend: CounterBackend;
  if (url && token) {
    backend = new UpstashCounterBackend(url, token, deadlineAt);
  } else {
    backend = sharedMemoryBackend();
  }
  if (deadlineAt !== undefined) backend = new DeadlineCounterBackend(backend, deadlineAt);
  return new ValidateRateLimiter(backend, limits);
}
