import { createHash, timingSafeEqual } from "node:crypto";
import { isProductionEnv } from "@/lib/env";

/**
 * Crew-only test bearer token for the mock-user harness.
 *
 * Preview and local: active when HARBINGER_TEST_TOKEN is set.
 * Production: OFF unless HARBINGER_TEST_TOKEN_PROD_ENABLED=true, and then only
 * with a future HARBINGER_TEST_TOKEN_EXPIRES_AT, no revocation flag, and a
 * durable rate-limit store. Enabling it in production needs Nic's go.
 *
 * The token is read only from the environment. It is never logged or returned.
 * A request authenticated this way is a "self-test": it settles nothing, never
 * touches a grant or payout, and its hook deliveries are skipped.
 */

type Env = Record<string, string | undefined>;

export const TEST_USER_HEADER = "x-harbinger-test-user";
export const TEST_LABEL_HEADER = "X-Harbinger-Test";
export const SELF_TEST_PREFIX = "selftest:";
export const TEST_RATE_LIMIT_PER_MIN = 120;
const MIN_TOKEN_LENGTH = 32;

export type TestAuth =
  | { kind: "none" }
  | { kind: "ok"; user: string; grantKey: string }
  | { kind: "deny"; status: 401 | 403 | 429; reason: string };

const digest = (s: string) => createHash("sha256").update(s).digest();

function bearer(request: Request): string | null {
  const raw = request.headers.get("authorization");
  if (!raw) return null;
  const m = /^Bearer\s+(\S+)\s*$/i.exec(raw.trim());
  return m ? m[1]! : null;
}

function sameSecret(a: string, b: string): boolean {
  return timingSafeEqual(digest(a), digest(b));
}

/** True when the grant key belongs to a self-test monitor. */
export function isSelfTestKey(grantKey: string): boolean {
  return grantKey.startsWith(SELF_TEST_PREFIX);
}

export function testTokenState(env: Env = process.env, now = Date.now()): { active: boolean; reason: string } {
  const token = env.HARBINGER_TEST_TOKEN;
  if (!token) return { active: false, reason: "unset" };
  if (token.length < MIN_TOKEN_LENGTH) return { active: false, reason: "too-short" };
  for (const other of [env.CRON_SECRET, env.FIRED_LOG_READ_TOKEN]) {
    if (other && sameSecret(other, token)) return { active: false, reason: "not-separate" };
  }
  const revoked = (env.HARBINGER_TEST_TOKEN_REVOKED ?? "").trim().toLowerCase();
  if (revoked !== "" && revoked !== "false" && revoked !== "0") return { active: false, reason: "revoked" };
  if (env.HARBINGER_TEST_TOKEN_EXPIRES_AT) {
    const exp = Date.parse(env.HARBINGER_TEST_TOKEN_EXPIRES_AT);
    if (!Number.isFinite(exp) || now >= exp) return { active: false, reason: "expired" };
  }
  if (isProductionEnv(env)) {
    if (env.HARBINGER_TEST_TOKEN_PROD_ENABLED !== "true") return { active: false, reason: "prod-off" };
    if (!env.HARBINGER_TEST_TOKEN_EXPIRES_AT) return { active: false, reason: "prod-expiry-required" };
  }
  return { active: true, reason: "active" };
}

const g = globalThis as unknown as { __harbingerTestRate?: { windowStart: number; count: number } };

function memoryRateOk(now: number): boolean {
  const cur = g.__harbingerTestRate;
  if (!cur || now - cur.windowStart >= 60_000) {
    g.__harbingerTestRate = { windowStart: now, count: 1 };
    return true;
  }
  cur.count += 1;
  return cur.count <= TEST_RATE_LIMIT_PER_MIN;
}

async function durableRateOk(env: Env, now: number): Promise<boolean> {
  const url = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL;
  const token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return false;
  const minute = Math.floor(now / 60_000);
  const res = await fetch(url.replace(/\/+$/, ""), {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify([
      "EVAL",
      "local c = redis.call('INCR', KEYS[1]) if c == 1 then redis.call('PEXPIRE', KEYS[1], 120000) end return c",
      1,
      "harbinger:selftest:rate:" + minute,
    ]),
    cache: "no-store",
    signal: AbortSignal.timeout(2_000),
  });
  if (!res.ok) return false;
  const body = (await res.json()) as { result?: unknown };
  return typeof body.result === "number" && body.result <= TEST_RATE_LIMIT_PER_MIN;
}

export function resetTestRateForTests(): void {
  g.__harbingerTestRate = undefined;
}

/** Classify a request's Authorization header against the test token. */
export async function testAuth(request: Request, env: Env = process.env, now = Date.now()): Promise<TestAuth> {
  const presented = bearer(request);
  const token = env.HARBINGER_TEST_TOKEN;
  if (!presented || !token || !sameSecret(presented, token)) return { kind: "none" };
  const state = testTokenState(env, now);
  // An inactive token is indistinguishable from a wrong bearer.
  if (!state.active) return { kind: "none" };
  let allowed: boolean;
  try {
    allowed = isProductionEnv(env) ? await durableRateOk(env, now) : memoryRateOk(now);
  } catch {
    allowed = false;
  }
  if (!allowed) return { kind: "deny", status: 429, reason: "test-token-rate-limited" };
  const rawUser = (request.headers.get(TEST_USER_HEADER) ?? "default").trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(rawUser)) return { kind: "deny", status: 403, reason: "test-user-invalid" };
  return { kind: "ok", user: rawUser, grantKey: SELF_TEST_PREFIX + rawUser };
}

export function testDenyResponse(auth: Extract<TestAuth, { kind: "deny" }>): Response {
  return new Response(JSON.stringify({ status: auth.status, error: auth.reason, test: true, settlement: "self-test" }), {
    status: auth.status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      "X-Harbinger-Forbidden": auth.reason,
      [TEST_LABEL_HEADER]: "self-test",
      ...(auth.status === 429 ? { "retry-after": "60" } : {}),
    },
  });
}

/** Label a self-test response. Adds headers and, for JSON objects, test and settlement fields. */
export async function labelSelfTest(res: Response): Promise<Response> {
  const headers = new Headers(res.headers);
  headers.set(TEST_LABEL_HEADER, "self-test");
  headers.set("X-Harbinger-Settlement", "self-test");
  const type = headers.get("content-type") ?? "";
  if (type.includes("json")) {
    try {
      const body = JSON.parse(await res.text()) as unknown;
      if (body && typeof body === "object" && !Array.isArray(body)) {
        const labeled = { ...(body as Record<string, unknown>), test: true, settlement: "self-test" };
        headers.delete("content-length");
        return new Response(JSON.stringify(labeled, null, 2), { status: res.status, headers });
      }
      return new Response(JSON.stringify(body), { status: res.status, headers });
    } catch {
      return new Response(null, { status: res.status, headers });
    }
  }
  if (type.includes("text/event-stream")) {
    const text = await res.text();
    const labeled = text
      .split("\n")
      .map((line) => {
        if (!line.startsWith("data:")) return line;
        const cr = line.endsWith("\r") ? "\r" : "";
        const data = line.slice(5, cr ? -1 : undefined).trim();
        try {
          const body = JSON.parse(data) as unknown;
          if (body && typeof body === "object" && !Array.isArray(body)) {
            return "data: " + JSON.stringify({ ...(body as Record<string, unknown>), test: true, settlement: "self-test" }) + cr;
          }
        } catch {
          // Keep non-JSON event data unchanged.
        }
        return line;
      })
      .join("\n");
    headers.delete("content-length");
    return new Response(labeled, { status: res.status, headers });
  }
  return new Response(res.body, { status: res.status, headers });
}
