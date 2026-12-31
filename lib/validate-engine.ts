/**
 * Hosted x403-validate sandbox engine.
 * Reuses server checks, hp2/hp2.1 grant parsers, and canonical report formatting
 * directly from packages/x403-validate/src (with viem EIP-191 recovery for Vercel bundling).
 */
import { recoverMessageAddress } from "viem";
import {
  serverChecks as engineServerChecks,
  SKIP_POLITE_DELAY,
} from "../packages/x403-validate/src/checks/v1.1/server";
import { buildCounts, finalizeReport, type ValidateReport } from "../packages/x403-validate/src/report/canonical";
import { canonicalRoute, hp2Message, hp21Message, parseHp2Grant, parseHp21Grant } from "./grant";
import { TOOL_VERSION, REPORT_SCHEMA } from "../packages/x403-validate/src/version";
import type { CheckContext, CheckResult, RegisteredCheck } from "../packages/x403-validate/src/checks/types";
import { HEADERS, HP2_MAX_SKEW_MS } from "../packages/x403-validate/src/constants";
import {
  createSafeFetchSession,
  vetTargetUrl,
  SsrfError,
  RUN_DEADLINE_MS,
  REQUEST_RESPONSE_MARGIN_MS,
  type SafeFetchSessionOptions,
  type VettedTarget,
} from "./validate-ssrf";

export { RUN_DEADLINE_MS };

export const SPEC_VERSION = "1.1";
export const MAX_TRACE_BYTES = 512 * 1024; // 512 KB
export const MAX_JSON_DEPTH = 20;
export const MAX_JSON_NODES = 10_000;

/** Read-only checks mirroring server-errors.ts and server-security.ts without pulling test-vectors/crypto.ts into serverless bundles. */
const EXTRA_READONLY_SERVER_CHECKS: RegisteredCheck[] = [
  {
    id: "server.headers.challenge-price",
    specSection: "§7",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-7-header-price"],
    run: async (ctx) => {
      if (!ctx.fetchLive) throw new Error("no live fetch");
      const r = await ctx.fetchLive("/v1/stream", { headers: { accept: "application/vnd.x403.harbinger+json", [HEADERS.watch]: "w_btc_10_1h" } });
      const price = r.headers.get(HEADERS.price);
      return {
        id: "server.headers.challenge-price",
        specSection: "§7",
        level: "MUST",
        status: r.status === 403 && Boolean(price) ? "pass" : "fail",
        run: "live",
        evidence: { summary: price ? "price=" + price : "missing " + HEADERS.price },
      };
    },
  },
  {
    id: "server.cache.grant-no-store",
    specSection: "§7",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-7-cache-no-store"],
    run: async (ctx) => {
      if (!ctx.fetchLive) throw new Error("no live fetch");
      const r = await ctx.fetchLive("/v1/stream", { headers: { accept: "application/vnd.x403.harbinger+json", [HEADERS.watch]: "w_btc_10_1h" } });
      const cc = (r.headers.get("cache-control") ?? "").toLowerCase();
      return {
        id: "server.cache.grant-no-store",
        specSection: "§7",
        level: "MUST",
        status: r.status === 403 && cc.includes("no-store") ? "pass" : "fail",
        run: "live",
        evidence: { summary: "403 cache-control " + (r.headers.get("cache-control") ?? "missing") },
      };
    },
  },
];


const serverChecks: RegisteredCheck[] = engineServerChecks;

/** Checks that require signing or sending x-harbinger-grant headers (never executed in hosted probe mode). */
const SKIPPED_SIGNED_CHECKS: Array<{ id: string; specSection: string; level: "MUST" | "SHOULD" }> = [
  { id: "server.malformed-grant", specSection: "§5", level: "MUST" },
  { id: "server.errors.malformed-grant-required", specSection: "ERRORS", level: "MUST" },
  { id: "server.errors.grant-stale", specSection: "ERRORS", level: "MUST" },
  { id: "server.grant.malleable-sig-once", specSection: "§5.4", level: "MUST" },
  { id: "server.crawl.grant-signature-gate", specSection: "§7", level: "MUST" },
];
const SKIPPED_SIGNED_IDS = new Set(SKIPPED_SIGNED_CHECKS.map((c) => c.id));

const ACTIVE_READONLY_CHECKS: RegisteredCheck[] = [
  ...serverChecks.filter((c) => !SKIPPED_SIGNED_IDS.has(c.id)),
  ...EXTRA_READONLY_SERVER_CHECKS,
];

/** Server-side feature flag for Probe mode. Default OFF. */
export function isValidateProbeEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const v = (env.VALIDATE_PROBE_ENABLED ?? "").trim().toLowerCase();
  return v === "1" || v === "true";
}

export class TraceInputError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "TraceInputError";
    this.code = code;
  }
}


export function sanitizeJsonValue(value: unknown, maxDepth = MAX_JSON_DEPTH, maxNodes = MAX_JSON_NODES): unknown {
  let nodes = 0;
  function walk(v: unknown, depth: number): unknown {
    nodes++;
    if (nodes > maxNodes) {
      throw new TraceInputError("trace_too_complex", "Trace JSON exceeds maximum allowed element count.");
    }
    if (depth > maxDepth) {
      throw new TraceInputError("trace_too_deep", "Trace JSON exceeds maximum allowed nesting depth.");
    }
    if (v === null || typeof v !== "object") return v;
    if (Array.isArray(v)) {
      const out: unknown[] = [];
      for (let i = 0; i < v.length; i++) out.push(walk(v[i], depth + 1));
      return out;
    }
    const out: Record<string, unknown> = Object.create(null);
    for (const key of Object.keys(v as Record<string, unknown>)) {
      if (DANGEROUS_KEYS.has(key)) continue;
      out[key] = walk((v as Record<string, unknown>)[key], depth + 1);
    }
    return out;
  }
  return walk(value, 0);
}

export function parseAndSanitizeJson(rawText: string): unknown {
  if (Buffer.byteLength(rawText, "utf8") > MAX_TRACE_BYTES) {
    throw new TraceInputError("payload_too_large", "Payload exceeds 512 KB limit.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new TraceInputError("invalid_json", "Input must be valid JSON.");
  }
  return sanitizeJsonValue(parsed);
}

type NormalizedEntry = {
  method: string;
  path: string;
  reqHeaders: Record<string, string>;
  status: number;
  resHeaders: Record<string, string>;
  bodyText: string;
};

type DirectGrantInput = {
  grant: string;
  requestRoute: string;
  watchId?: string;
  discoveryPayTo: string;
  challengePayTo?: string;
  expectedPayer?: string;
  nowMs?: number;
};

const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function normalizeHeaderBag(raw: unknown): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  if (!raw) return out;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (item && typeof item === "object") {
        const name = (item as Record<string, unknown>).name;
        const value = (item as Record<string, unknown>).value;
        if (typeof name === "string" && typeof value === "string" && !DANGEROUS_KEYS.has(name.toLowerCase())) {
          out[name.toLowerCase()] = value;
        }
      }
    }
    return out;
  }
  if (typeof raw === "object") {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if ((typeof v === "string" || typeof v === "number") && !DANGEROUS_KEYS.has(k.toLowerCase())) {
        out[k.toLowerCase()] = String(v);
      }
    }
  }
  return out;
}

function extractPath(urlOrPath: unknown): string {
  if (typeof urlOrPath !== "string" || !urlOrPath.trim()) return "";
  const s = urlOrPath.trim();
  if (s.startsWith("/")) return s.split("?")[0] ?? s;
  try {
    return new URL(s).pathname;
  } catch {
    return s.split("?")[0] ?? s;
  }
}

function normalizeBodyText(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.text === "string") return obj.text;
    return JSON.stringify(raw);
  }
  return "";
}

function parseTraceObject(input: unknown): { entries: NormalizedEntry[]; directGrants: DirectGrantInput[]; targetLabel: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TraceInputError("invalid_trace", "Trace must be a JSON object (HAR 1.2, entries[], or x403 trace snapshot).");
  }
  const obj = input as Record<string, unknown>;
  const entries: NormalizedEntry[] = [];
  const directGrants: DirectGrantInput[] = [];
  const targetLabel = typeof obj.target === "string" && obj.target.trim() ? obj.target.trim().slice(0, 128) : "pasted-trace";

  const rawEntries = Array.isArray(obj.entries)
    ? obj.entries
    : obj.log && typeof obj.log === "object" && Array.isArray((obj.log as Record<string, unknown>).entries)
      ? ((obj.log as Record<string, unknown>).entries as unknown[])
      : null;

  if (rawEntries) {
    for (const item of rawEntries) {
      if (!item || typeof item !== "object") continue;
      const e = item as Record<string, unknown>;
      const req = (e.request && typeof e.request === "object" ? e.request : {}) as Record<string, unknown>;
      const res = (e.response && typeof e.response === "object" ? e.response : {}) as Record<string, unknown>;
      const path = extractPath(req.url ?? req.path ?? e.path ?? e.url);
      if (!path) continue;
      const method = typeof req.method === "string" ? req.method.toUpperCase() : "GET";
      const reqHeaders = normalizeHeaderBag(req.headers);
      const resHeaders = normalizeHeaderBag(res.headers);
      const status = typeof res.status === "number" ? res.status : Number(res.status ?? 0);
      const bodyText = normalizeBodyText(res.content ?? res.body ?? e.body);
      entries.push({ method, path, reqHeaders, status, resHeaders, bodyText });
    }
  }

  const addSnapshot = (key: string, defaultPath: string, defaultStatus: number) => {
    const snap = obj[key];
    if (!snap || typeof snap !== "object") return;
    const s = snap as Record<string, unknown>;
    const hasWrapper = "status" in s || "headers" in s || "body" in s;
    const status = hasWrapper && typeof s.status === "number" ? s.status : defaultStatus;
    const resHeaders = hasWrapper ? normalizeHeaderBag(s.headers) : { "content-type": "application/json" };
    if (!resHeaders["content-type"]) resHeaders["content-type"] = "application/json";
    const bodyText = hasWrapper ? normalizeBodyText(s.body) : JSON.stringify(s);
    entries.push({ method: "GET", path: defaultPath, reqHeaders: {}, status, resHeaders, bodyText });
  };
  addSnapshot("discovery", "/.well-known/harbinger", 200);
  addSnapshot("alias", "/.well-known/x403.json", 200);
  addSnapshot("challenge", "/v1/stream", 403);

  const pushGrant = (g: unknown) => {
    if (!g || typeof g !== "object") return;
    const o = g as Record<string, unknown>;
    if (typeof o.grant !== "string" || typeof o.requestRoute !== "string") return;
    directGrants.push({
      grant: o.grant,
      requestRoute: o.requestRoute,
      watchId: typeof o.watchId === "string" ? o.watchId : undefined,
      discoveryPayTo: typeof o.discoveryPayTo === "string" ? o.discoveryPayTo : "",
      challengePayTo: typeof o.challengePayTo === "string" ? o.challengePayTo : undefined,
      expectedPayer: typeof o.expectedPayer === "string" ? o.expectedPayer : undefined,
      nowMs: typeof o.nowMs === "number" ? o.nowMs : undefined,
    });
  };
  if (typeof obj.grant === "string") pushGrant(obj);
  if (Array.isArray(obj.grants)) {
    for (const g of obj.grants) pushGrant(g);
  }

  if (!entries.length && !directGrants.length) {
    throw new TraceInputError(
      "empty_trace",
      "No recognizable HAR entries, x403 snapshots (discovery/alias/challenge), or grant records found in trace.",
    );
  }

  return { entries, directGrants, targetLabel };
}

async function gradeGrantOffline(gi: DirectGrantInput, seenNonces: Set<string>): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  const raw = gi.grant.trim();
  const hp21 = parseHp21Grant(raw);
  const hp2 = parseHp2Grant(raw);
  const signed = hp21 ?? hp2;
  const prefixOk = /^hp2(\.1)?\.0x[a-fA-F0-9]{64}\./.test(raw);
  out.push({
    id: "client.grant.0x-prefix",
    specSection: "§5.1",
    level: "MUST",
    status: prefixOk ? "pass" : "fail",
    run: "static",
    reasonCode: prefixOk ? undefined : "grant-malformed",
    evidence: { summary: "grant prefix " + raw.slice(0, 20) + "…" },
  });
  if (!signed) {
    out.push({
      id: "client.grant.parse",
      specSection: "§5.1",
      level: "MUST",
      status: "fail",
      run: "static",
      reasonCode: "grant-malformed",
      evidence: { summary: "hp2/hp2.1 parse failed" },
    });
    return out;
  }
  const route = canonicalRoute(gi.requestRoute);
  const watchId = (gi.watchId ?? "").trim();
  const msg = hp21
    ? hp21Message(signed.txHash, route, watchId, signed.ts)
    : hp2Message(signed.txHash, route, signed.ts);
  let recovered: string | null = null;
  try {
    recovered = (await recoverMessageAddress({ message: msg, signature: signed.signature as `0x${string}` })).toLowerCase();
  } catch {
    recovered = null;
  }
  const expected = gi.expectedPayer?.toLowerCase();
  const routeOk = Boolean(recovered && (!expected || recovered === expected) && (!hp21 || watchId.length > 0));
  out.push({
    id: "client.grant.signing-route",
    specSection: "§5.2",
    level: "MUST",
    status: routeOk ? "pass" : "fail",
    run: "static",
    reasonCode: routeOk ? undefined : "grant-route-mismatch",
    evidence: { summary: recovered ? "recovered signer for " + route : "signature recovery failed" },
  });
  const nowMs = gi.nowMs ?? Date.now();
  const fresh = Math.abs(nowMs - signed.ts * 1000) <= HP2_MAX_SKEW_MS;
  out.push({
    id: "client.grant.timestamp-fresh",
    specSection: "§5.4",
    level: "MUST",
    status: fresh ? "pass" : "fail",
    run: "static",
    reasonCode: fresh ? undefined : "grant-stale",
    evidence: { summary: "ts=" + signed.ts },
  });
  const nonceKey = signed.txHash.toLowerCase() + ":" + signed.ts + ":" + route;
  const replay = seenNonces.has(nonceKey);
  seenNonces.add(nonceKey);
  out.push({
    id: "client.grant.no-replay",
    specSection: "§5.4",
    level: "MUST",
    status: replay ? "fail" : "pass",
    run: "static",
    reasonCode: replay ? "grant-replayed" : undefined,
    evidence: { summary: replay ? "duplicate grant in trace" : "unique grant tuple" },
  });
  return out;
}

class TraceMissingPathError extends Error {
  readonly path: string;
  constructor(path: string) {
    super("Path not present in trace: " + path);
    this.path = path;
  }
}

/** Run offline trace grading (NO outbound requests ever). */
export async function runTraceValidation(traceInput: unknown): Promise<ValidateReport> {
  const { entries, directGrants, targetLabel } = parseTraceObject(traceInput);

  const fetchOffline = async (path: string, init?: RequestInit): Promise<Response> => {
    const reqHdrs = new Headers(init?.headers);
    const wantGrant = reqHdrs.get(HEADERS.grant);
    const wantCrawl = reqHdrs.get(HEADERS.crawl);
    const cleanPath = path.split("?")[0] ?? path;

    const candidates = entries.filter((e) => e.path === cleanPath);
    if (!candidates.length) throw new TraceMissingPathError(cleanPath);

    let match = candidates[0]!;
    if (wantGrant) {
      const withGrant = candidates.find((e) => Boolean(e.reqHeaders[HEADERS.grant]));
      if (!withGrant) throw new TraceMissingPathError(cleanPath + " (with grant)");
      match = withGrant;
    } else if (wantCrawl) {
      const withCrawl = candidates.find((e) => Boolean(e.reqHeaders[HEADERS.crawl]));
      if (withCrawl) match = withCrawl;
    } else {
      const unsigned = candidates.find((e) => !e.reqHeaders[HEADERS.grant]);
      if (unsigned) match = unsigned;
    }

    return new Response(match.bodyText, {
      status: match.status,
      headers: match.resHeaders,
    });
  };

  const ctx: CheckContext = {
    specVersion: SPEC_VERSION,
    mode: "server",
    target: targetLabel,
    clock: () => Date.now(),
    fetchLive: fetchOffline,
  };
  (fetchOffline as unknown as Record<symbol, unknown>)[SKIP_POLITE_DELAY] = true;

  const checks: CheckResult[] = [];
  for (const c of ACTIVE_READONLY_CHECKS) {
    try {
      const r = await c.run(ctx);
      checks.push({ ...r, run: "static" });
    } catch (err) {
      if (err instanceof TraceMissingPathError) {
        checks.push({
          id: c.id,
          specSection: c.specSection,
          level: c.level,
          status: "skip",
          run: "static",
          reasonCode: "not-in-trace",
          evidence: { summary: "Endpoint " + err.path + " was not included in the pasted trace." },
        });
      } else {
        checks.push({
          id: c.id,
          specSection: c.specSection,
          level: c.level,
          status: "fail",
          run: "static",
          reasonCode: "invalid-response-body",
          evidence: { summary: "Trace response body could not be parsed as expected JSON." },
        });
      }
    }
  }
  for (const sc of SKIPPED_SIGNED_CHECKS) {
    checks.push({
      id: sc.id,
      specSection: sc.specSection,
      level: sc.level,
      status: "skip",
      run: "static",
      reasonCode: "trace-offline-only",
      evidence: { summary: "Live server replay/signing check; not applicable to passive trace grading." },
    });
  }

  let discoveryPayTo = "";
  let challengePayTo: string | undefined;
  const discEntry = entries.find((e) => e.path === "/.well-known/harbinger");
  if (discEntry) {
    try {
      const d = JSON.parse(discEntry.bodyText) as { payTo?: string };
      if (typeof d.payTo === "string") discoveryPayTo = d.payTo;
    } catch { /* ignore */ }
  }
  const chalEntry = entries.find((e) => e.path === "/v1/stream" && e.status === 403);
  if (chalEntry) {
    try {
      const ch = JSON.parse(chalEntry.bodyText) as { payTo?: string };
      if (typeof ch.payTo === "string") challengePayTo = ch.payTo;
    } catch { /* ignore */ }
  }

  const seenNonces = new Set<string>();
  const grantInputs: DirectGrantInput[] = [...directGrants];
  for (const e of entries) {
    const g = e.reqHeaders[HEADERS.grant];
    if (g) {
      grantInputs.push({
        grant: g,
        requestRoute: e.path,
        watchId: e.reqHeaders[HEADERS.watch],
        discoveryPayTo,
        challengePayTo,
      });
    }
  }
  for (const gi of grantInputs.slice(0, 5)) {
    const graded = await gradeGrantOffline(gi, seenNonces);
    checks.push(...graded);
  }

  return finalizeReport({
    $schema: REPORT_SCHEMA as "x403-validate-report/1",
    toolVersion: TOOL_VERSION,
    specVersion: SPEC_VERSION,
    target: targetLabel,
    mode: "trace",
    timestamp: new Date().toISOString(),
    checks,
    counts: buildCounts(checks),
  });
}

/** Run SSRF-guarded, unpaid, unsigned read-only probe against a target HTTPS endpoint. */
export async function runProbeValidation(
  rawTargetUrl: string,
  sessionOpts: SafeFetchSessionOptions & { vetted?: VettedTarget; requestDeadlineAt?: number } = {},
): Promise<{ report: ValidateReport; outboundRequests: number; targetHost: string; partialReason: "run_deadline" | "target_unreachable" | null }> {
  const { requestDeadlineAt, ...restOpts } = sessionOpts;
  const runDeadline = sessionOpts.deadlineAt ?? Date.now() + (sessionOpts.deadlineMs ?? RUN_DEADLINE_MS);
  // Stop the inner run before the outer request deadline so a partial report can still be returned (R3-2).
  const deadlineAt =
    requestDeadlineAt === undefined
      ? runDeadline
      : Math.min(runDeadline, requestDeadlineAt - REQUEST_RESPONSE_MARGIN_MS);
  // Reuse the target already vetted by the route (F1/F10); otherwise vet once here.
  const vettedBase =
    sessionOpts.vetted ??
    (await vetTargetUrl(rawTargetUrl, {
      selfHosts: sessionOpts.selfHosts,
      resolver: sessionOpts.resolver,
      dnsTimeoutMs: sessionOpts.dnsTimeoutMs,
      env: sessionOpts.env,
      deadlineAt,
    }));
  // F5: bracket IPv6 literals.
  const originHost = vettedBase.hostname.includes(":") ? "[" + vettedBase.hostname + "]" : vettedBase.hostname;
  const origin = "https://" + originHost;

  // Record cut-short fetches here, because individual checks may catch and rewrite fetch errors (R3-1).
  let partialReason: "run_deadline" | "target_unreachable" | null = null;
  const probeFetch = async (path: string, init?: RequestInit) => {
    const cleanPath = path.startsWith("/") ? path : "/" + path;
    try {
      return await session.safeFetch(origin + cleanPath, init);
    } catch (err) {
      if (
        (err instanceof SsrfError && err.code === "deadline_exceeded") ||
        Date.now() >= deadlineAt
      ) {
        if (!(err instanceof SsrfError && (err.code === "rate_limited" || err.code === "rate_limit_unavailable"))) {
          partialReason = "run_deadline";
        }
      } else if (err instanceof SsrfError && err.code === "target_unreachable" && partialReason === null) {
        partialReason = "target_unreachable";
      }
      throw err;
    }
  };
  (probeFetch as unknown as Record<symbol, unknown>)[SKIP_POLITE_DELAY] = true;

  const session = createSafeFetchSession({
    ...restOpts,
    deadlineAt,
    initialVetted: { rawUrl: rawTargetUrl, target: vettedBase },
  });
  const ctx: CheckContext = {
    specVersion: SPEC_VERSION,
    mode: "server",
    target: origin,
    clock: () => Date.now(),
    fetchLive: probeFetch,
  };

  const checks: CheckResult[] = [];
  for (const c of ACTIVE_READONLY_CHECKS) {
    try {
      const r = await c.run(ctx);
      checks.push(r);
    } catch (err) {
      // F3: redirect-hop rate-limit decisions propagate to the route (429/503).
      if (err instanceof SsrfError && (err.code === "rate_limited" || err.code === "rate_limit_unavailable")) throw err;
      if (err instanceof SsrfError) {
        checks.push({
          id: c.id,
          specSection: c.specSection,
          level: c.level,
          status: "fail",
          run: "live",
          reasonCode: err.code,
          evidence: { summary: err.message },
        });
      } else {
        checks.push({
          id: c.id,
          specSection: c.specSection,
          level: c.level,
          status: "fail",
          run: "live",
          reasonCode: "probe-error",
          evidence: { summary: "Target response could not be parsed as valid x403 JSON." },
        });
      }
    }
  }
  for (const sc of SKIPPED_SIGNED_CHECKS) {
    checks.push({
      id: sc.id,
      specSection: sc.specSection,
      level: sc.level,
      status: "skip",
      run: "live",
      reasonCode: "hosted-sandbox-read-only",
      evidence: {
        summary: "Hosted sandbox sends unpaid, unsigned read-only probes only (no signing or grant headers).",
      },
    });
  }

  const report = finalizeReport({
    $schema: REPORT_SCHEMA as "x403-validate-report/1",
    toolVersion: TOOL_VERSION,
    specVersion: SPEC_VERSION,
    target: origin,
    mode: "probe",
    timestamp: new Date().toISOString(),
    checks,
    counts: buildCounts(checks),
  });

  session.dispose();
  return {
    report,
    outboundRequests: session.getRequestCount(),
    targetHost: vettedBase.hostname,
    partialReason,
  };
}
