import { NextRequest, NextResponse } from "next/server";
import zlib from "node:zlib";
import {
  isValidateProbeEnabled,
  MAX_TRACE_BYTES,
  parseAndSanitizeJson,
  runProbeValidation,
  runTraceValidation,
  TraceInputError,
} from "@/lib/validate-engine";
import {
  createValidateRateLimiterFromEnv,
  extractClientIp,
} from "@/lib/validate-rate-limit";
import {
  LOOP_BREAKER_HEADER,
  REQUEST_DEADLINE_MS,
  SsrfError,
  vetTargetUrl,
} from "@/lib/validate-ssrf";

function requestTimedOut(): NextResponse {
  return jsonResponse(
    { error: "deadline_exceeded", message: "Validation request exceeded its time budget. Please retry later." },
    504,
  );
}

function limiterFailure(deadlineAt: number): NextResponse {
  return Date.now() >= deadlineAt ? requestTimedOut() : rateLimitUnavailable();
}

function rateLimitUnavailable(): NextResponse {
  return jsonResponse(
    { error: "rate_limit_unavailable", message: "Rate limiter temporarily unavailable. Please retry later." },
    503,
    { "retry-after": "5" },
  );
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 25;

function jsonResponse(body: unknown, status: number, extraHeaders?: Record<string, string>): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: {
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...(extraHeaders ?? {}),
    },
  });
}

/** F6: reject invalid UTF-8 instead of silently substituting U+FFFD. */
function decodeUtf8Strict(buf: Buffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    throw new TraceInputError("invalid_utf8", "Request body must be valid UTF-8.");
  }
}

/** Read request body as UTF-8 with hard byte cap on BOTH wire and decompressed bytes (handles chunked bodies). */
async function readBoundedRequestText(req: NextRequest, maxBytes: number, deadlineAt: number): Promise<string> {
  const declared = req.headers.get("content-length");
  if (declared !== null) {
    const n = Number(declared);
    if (Number.isFinite(n) && n > maxBytes) {
      throw new TraceInputError("payload_too_large", "Request body exceeds 512 KB limit.");
    }
  }

  const enc = (req.headers.get("content-encoding") ?? "").trim().toLowerCase();
  if (enc.includes(",")) {
    throw new TraceInputError("unsupported_encoding", "Nested content-encoding is not supported.");
  }
  if (enc !== "" && enc !== "identity" && enc !== "gzip" && enc !== "x-gzip" && enc !== "deflate" && enc !== "br") {
    throw new TraceInputError("unsupported_encoding", "Unsupported content-encoding.");
  }

  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const remaining = deadlineAt - Date.now();
      if (remaining <= 0) {
        void reader.cancel().catch(() => {});
        throw new SsrfError("deadline_exceeded", "Validation request exceeded its time budget.");
      }
      let bodyTimer: ReturnType<typeof setTimeout> | undefined;
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await Promise.race([
          reader.read(),
          new Promise<never>((_, reject) => {
            bodyTimer = setTimeout(() => {
              void reader.cancel().catch(() => {});
              reject(new SsrfError("deadline_exceeded", "Validation request exceeded its time budget."));
            }, remaining);
          }),
        ]);
      } finally {
        if (bodyTimer !== undefined) clearTimeout(bodyTimer);
      }
      const { done, value } = chunk;
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new TraceInputError("payload_too_large", "Request body exceeds 512 KB limit.");
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const wireBuf = Buffer.concat(chunks, total);
  if (enc === "" || enc === "identity") {
    return decodeUtf8Strict(wireBuf);
  }

  try {
    let decoded: Buffer;
    if (enc === "gzip" || enc === "x-gzip") {
      decoded = zlib.gunzipSync(wireBuf, { maxOutputLength: maxBytes });
    } else if (enc === "deflate") {
      decoded = zlib.inflateSync(wireBuf, { maxOutputLength: maxBytes });
    } else {
      decoded = zlib.brotliDecompressSync(wireBuf, { maxOutputLength: maxBytes });
    }
    if (decoded.byteLength > maxBytes) {
      throw new TraceInputError("payload_too_large", "Decompressed request body exceeds 512 KB limit.");
    }
    return decodeUtf8Strict(decoded);
  } catch (err) {
    if (err instanceof TraceInputError) throw err;
    throw new TraceInputError("payload_too_large", "Compressed request body could not be decoded within 512 KB limit.");
  }
}

export async function GET(): Promise<NextResponse> {
  return jsonResponse(
    {
      ok: true,
      service: "x403-validate-sandbox",
      probeEnabled: isValidateProbeEnabled(),
      modes: isValidateProbeEnabled() ? ["trace", "probe"] : ["trace"],
      maxTraceBytes: MAX_TRACE_BYTES,
    },
    200,
  );
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const startedAt = Date.now();
  // R2-1: one deadline covers body reading, every rate-limit call, DNS and the probe run.
  const deadlineAt = startedAt + REQUEST_DEADLINE_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<NextResponse>((resolve) => {
    timer = setTimeout(() => resolve(requestTimedOut()), Math.max(0, deadlineAt - Date.now()));
  });
  try {
    return await Promise.race([handlePost(req, startedAt, deadlineAt), expired]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function handlePost(req: NextRequest, startedAt: number, deadlineAt: number): Promise<NextResponse> {
  // Loop-breaker: reject any request carrying our outbound probe marker
  if (req.headers.get(LOOP_BREAKER_HEADER)) {
    return jsonResponse({ error: "loop_blocked", message: "Recursive validation probe blocked." }, 400);
  }

  // Require JSON content-type
  const ct = (req.headers.get("content-type") ?? "").toLowerCase();
  if (!ct.startsWith("application/json")) {
    return jsonResponse({ error: "unsupported_media_type", message: "Content-Type must be application/json." }, 415);
  }

  // Check query string for duplicate/conflicting mode params (Defense #11)
  const probeEnabled = isValidateProbeEnabled();
  const queryModes = req.nextUrl.searchParams.getAll("mode");
  if (!probeEnabled && queryModes.some((m) => m.trim().toLowerCase() !== "trace")) {
    return jsonResponse(
      {
        error: "probe_disabled",
        probeEnabled: false,
        message: "Endpoint probing is currently disabled (coming soon). Use trace mode for offline validation.",
      },
      503,
    );
  }
  if (queryModes.length > 1) {
    return jsonResponse({ error: "invalid_request", message: "Duplicate mode parameters are not allowed." }, 400);
  }

  let rawText: string;
  try {
    rawText = await readBoundedRequestText(req, MAX_TRACE_BYTES, deadlineAt);
  } catch (err) {
    if (err instanceof TraceInputError) {
      const status = err.code === "payload_too_large" ? 413 : err.code === "invalid_utf8" ? 400 : 415;
      return jsonResponse({ error: err.code, message: err.message }, status);
    }
    if (err instanceof SsrfError && err.code === "deadline_exceeded") return requestTimedOut();
    return jsonResponse({ error: "bad_request", message: "Could not read request body." }, 400);
  }

  let body: unknown;
  try {
    body = parseAndSanitizeJson(rawText);
  } catch (err) {
    if (err instanceof TraceInputError) {
      const status = err.code === "payload_too_large" ? 413 : 400;
      return jsonResponse({ error: err.code, message: err.message }, status);
    }
    return jsonResponse({ error: "invalid_json", message: "Request body must be valid JSON." }, 400);
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonResponse({ error: "invalid_request", message: "Request body must be a JSON object." }, 400);
  }

  const payload = body as Record<string, unknown>;
  const rawMode = payload.mode;
  const hasProbeFields = typeof payload.url === "string" || typeof payload.endpoint === "string";

  // Strict feature-flag enforcement when probe is OFF (refuse any spelling or probe field)
  if (!probeEnabled) {
    if (rawMode !== "trace" || hasProbeFields) {
      return jsonResponse(
        {
          error: "probe_disabled",
          probeEnabled: false,
          message: "Endpoint probing is currently disabled (coming soon). Use trace mode for offline validation.",
        },
        503,
      );
    }
  }

  if (rawMode !== "trace" && rawMode !== "probe") {
    return jsonResponse({ error: "invalid_mode", message: "Mode must be \"trace\" or \"probe\"." }, 400);
  }

  const limiter = createValidateRateLimiterFromEnv(process.env, undefined, deadlineAt);
  const clientIp = extractClientIp(req.headers);

  if (rawMode === "trace") {
    let rl;
    try {
      rl = await limiter.check({ clientIp });
    } catch {
      return limiterFailure(deadlineAt);
    }
    if (!rl.allowed) {
      return jsonResponse(
        {
          error: "rate_limited",
          scope: rl.scope,
          retryAfterSeconds: rl.retryAfterSeconds,
          message: "Rate limit exceeded. Please retry later.",
        },
        429,
        { "retry-after": String(rl.retryAfterSeconds) },
      );
    }

    let traceData: unknown = payload.trace;
    if (typeof traceData === "string") {
      try {
        traceData = parseAndSanitizeJson(traceData);
      } catch (err) {
        if (err instanceof TraceInputError) {
          const status = err.code === "payload_too_large" ? 413 : 400;
          return jsonResponse({ error: err.code, message: err.message }, status);
        }
        return jsonResponse({ error: "invalid_json", message: "Trace string must be valid JSON." }, 400);
      }
    }

    try {
      const report = await runTraceValidation(traceData);
      return jsonResponse(
        {
          ok: true,
          mode: "trace",
          report,
          meta: {
            outboundRequests: 0,
            durationMs: Date.now() - startedAt,
            rateLimitBackend: rl.backend,
          },
        },
        200,
      );
    } catch (err) {
      if (err instanceof TraceInputError) {
        return jsonResponse({ error: err.code, message: err.message }, 400);
      }
      return jsonResponse({ error: "trace_error", message: "Could not grade the supplied trace." }, 400);
    }
  }

  // Probe mode (only reachable when VALIDATE_PROBE_ENABLED is ON)
  const targetUrl = typeof payload.url === "string" ? payload.url : "";
  const selfHosts = [
    req.headers.get("host") ?? "",
    req.headers.get("x-forwarded-host") ?? "",
    process.env.VERCEL_URL ?? "",
  ].filter(Boolean);

  // Enforce IP rate limit BEFORE DNS resolution so invalid/NXDOMAIN probes cannot spam DNS
  let ipRl;
  try {
    ipRl = await limiter.check({ clientIp });
  } catch {
    return limiterFailure(deadlineAt);
  }
  if (!ipRl.allowed) {
    return jsonResponse(
      {
        error: "rate_limited",
        scope: ipRl.scope,
        retryAfterSeconds: ipRl.retryAfterSeconds,
        message: "Rate limit exceeded. Please retry later.",
      },
      429,
      { "retry-after": String(ipRl.retryAfterSeconds) },
    );
  }

  if (Date.now() >= deadlineAt) return requestTimedOut();
  let vettedHost: string;
  let vettedTarget;
  try {
    if (Date.now() >= deadlineAt) return requestTimedOut();
    const vetted = await vetTargetUrl(targetUrl, { selfHosts, deadlineAt });
    vettedTarget = vetted;
    vettedHost = vetted.hostname;
  } catch (err) {
    if (Date.now() >= deadlineAt) return requestTimedOut();
    if (err instanceof SsrfError) {
      return jsonResponse({ error: err.code, message: err.message }, 400);
    }
    return jsonResponse({ error: "invalid_url", message: "Target URL is not allowed." }, 400);
  }

  let rl;
  try {
    rl = await limiter.checkTargetHostOnly({ targetHost: vettedHost });
  } catch {
    return limiterFailure(deadlineAt);
  }
  if (!rl.allowed) {
    return jsonResponse(
      {
        error: "rate_limited",
        scope: rl.scope,
        retryAfterSeconds: rl.retryAfterSeconds,
        message: "Target host rate limit exceeded. Please retry later.",
      },
      429,
      { "retry-after": String(rl.retryAfterSeconds) },
    );
  }

  let redirectLimited: { scope: string; retryAfterSeconds: number } | null = null;
  let redirectLimiterDown = false;
  try {
    if (Date.now() >= deadlineAt) return requestTimedOut();
    const { report, outboundRequests, partialReason } = await runProbeValidation(targetUrl, {
      selfHosts,
      vetted: vettedTarget,
      requestDeadlineAt: deadlineAt,
      // F3: apply the per-target-host cap to every redirect hop that changes host.
      onRedirectHost: async (hostname: string) => {
        let d;
        try {
          d = await limiter.checkTargetHostOnly({ targetHost: hostname });
        } catch {
          redirectLimiterDown = true;
          throw new SsrfError("rate_limit_unavailable", "Rate limiter temporarily unavailable.");
        }
        if (!d.allowed) {
          redirectLimited = { scope: d.scope, retryAfterSeconds: d.retryAfterSeconds };
          throw new SsrfError("rate_limited", "Target host rate limit exceeded.");
        }
      },
    });
    if (redirectLimiterDown) return limiterFailure(deadlineAt);
    if (redirectLimited) {
      const d = redirectLimited as { scope: string; retryAfterSeconds: number };
      return jsonResponse(
        { error: "rate_limited", scope: d.scope, retryAfterSeconds: d.retryAfterSeconds, message: "Target host rate limit exceeded. Please retry later." },
        429,
        { "retry-after": String(d.retryAfterSeconds) },
      );
    }
    return jsonResponse(
      {
        ok: true,
        mode: "probe",
        report,
        meta: {
          outboundRequests,
          durationMs: Date.now() - startedAt,
          rateLimitBackend: rl.backend,
          partial: partialReason !== null,
          ...(partialReason !== null ? { partialReason } : {}),
        },
      },
      200,
    );
  } catch (err) {
    if (redirectLimiterDown) return limiterFailure(deadlineAt);
    if (redirectLimited) {
      const d = redirectLimited as { scope: string; retryAfterSeconds: number };
      return jsonResponse(
        { error: "rate_limited", scope: d.scope, retryAfterSeconds: d.retryAfterSeconds, message: "Target host rate limit exceeded. Please retry later." },
        429,
        { "retry-after": String(d.retryAfterSeconds) },
      );
    }
    if (err instanceof SsrfError) {
      return jsonResponse({ error: err.code, message: err.message }, 400);
    }
    return jsonResponse({ error: "probe_failed", message: "Probe could not be completed." }, 502);
  }
}
