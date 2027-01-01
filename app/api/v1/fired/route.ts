import { createHash, timingSafeEqual } from "node:crypto";
import { FiredQueryError, firedLogEnabled, getFiredLog, parseFiredQuery, readFiredLog } from "@/lib/fired-log";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function json(status: number, body: unknown, extra?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "private, no-store", ...extra },
  });
}

function authorize(request: Request): Response | null {
  const secret = process.env.FIRED_LOG_READ_TOKEN;
  if (!secret || secret.length < 32) return json(503, { error: "fired-log-read-token-missing" });
  const digest = (s: string) => createHash("sha256").update(s).digest();
  const got = digest(request.headers.get("authorization") ?? "");
  if (!timingSafeEqual(got, digest("Bearer " + secret))) {
    return json(403, { error: "fired-log-forbidden" }, { "X-Harbinger-Forbidden": "fired-log-forbidden" });
  }
  return null;
}

/** Crew-only, free read endpoint for backtesting. */
export async function GET(request: Request) {
  const denied = authorize(request);
  if (denied) return denied;
  if (!firedLogEnabled()) return json(503, { error: "fired-log-disabled" });
  try {
    const params = new URL(request.url).searchParams;
    parseFiredQuery(params);
    const store = getFiredLog();
    if (!store) return json(503, { error: "fired-log-store-unavailable" });
    const page = await readFiredLog(store, params);
    return json(200, { records: page.records, nextCursor: page.nextCursor, storage: store.kind });
  } catch (e) {
    if (e instanceof FiredQueryError) return json(400, { error: "invalid-query", meaning: e.message });
    return json(503, { error: "fired-log-store-unavailable" });
  }
}

export async function POST() {
  return json(405, { error: "fired-log-append-only" }, { Allow: "GET, HEAD" });
}
export const PUT = POST;
export const PATCH = POST;
export const DELETE = POST;
