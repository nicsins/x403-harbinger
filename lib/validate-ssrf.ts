/**
 * Central SSRF guard and pinned-IP HTTPS fetcher for /api/validate.
 *
 * Defenses:
 * 1. Parse URL once with WHATWG URL; reject userinfo, control chars, CR/LF, non-https, non-443.
 * 2. Resolve DNS once (with DNS timeout) and connect to the vetted IP via custom lookup.
 * 3. Keep original hostname for TLS SNI + certificate verification; never disable cert checks.
 * 4. Allow global unicast only; unwrap IPv4-mapped/compatible/translated; block NAT64, 6to4, Teredo.
 * 5. Normalize hostnames: lowercase, strip trailing dot, punycode via WHATWG URL.
 * 6. Disable auto-redirects; manually follow max 2 hops, re-vetting every hop.
 * 7. Enforce DNS, connect/TLS/idle, and total timeouts; cap compressed & decompressed bytes at 256 KB.
 * 8. Fixed minimal outbound header allowlist; no cookies; never forward caller headers.
 * 9. Block own hosts, *.vercel.app, and team domains on first hop and every redirect.
 * 10. Test-only override (setDnsLookupForTests + VALIDATE_TEST_ALLOW_HOSTS) impossible on Vercel or NODE_ENV=production.
 */
import dns from "node:dns/promises";
import https from "node:https";
import tls from "node:tls";
import net from "node:net";
import zlib from "node:zlib";

export const MAX_OUTBOUND_REQUESTS = 8;
export const MAX_REDIRECTS = 2;
export const DNS_TIMEOUT_MS = 2_500;
export const REQUEST_TIMEOUT_MS = 5_000;
export const MAX_RESPONSE_BYTES = 256 * 1024; // 256 KB (compressed & decompressed)
export const MAX_HEADER_BYTES = 16 * 1024; // 16 KB response headers
export const LOOP_BREAKER_HEADER = "x-x403-validate-probe";
/** Whole-run deadline for one probe run (F1, R2-1). */
export const RUN_DEADLINE_MS = 12_000;
/** Total deadline for one POST /api/validate request, including rate limits and initial DNS (R2-1). */
export const REQUEST_DEADLINE_MS = 20_000;
/** Time reserved after the inner probe run to serialize and return a partial report (R3-2). */
export const REQUEST_RESPONSE_MARGIN_MS = 250;
/** Stop contacting a target after this many timeouts/network errors in one run (F1). */
export const MAX_TARGET_FAILURES = 2;

export const ALLOWED_REQUEST_HEADERS = new Set([
  "accept",
  "user-agent",
  "accept-encoding",
  "x-harbinger-watch",
  "x-harbinger-crawl",
  LOOP_BREAKER_HEADER,
]);

export const ALLOWED_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
  "metadata",
]);

const BLOCKED_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".localdomain",
  ".home.arpa",
];

/** Own hosts, *.vercel.app aliases, and team domains blocked on first hop and every redirect. */
export const OWNED_AND_PLATFORM_DOMAINS = [
  "x403-harbinger.com",
  "x402-micro-pay.com",
  "grokzilla.shop",
  "grokzilla.site",
  "dragonandpanda.com",
  "omega-utopia.com",
  "nicsins.com",
  "vercel.app",
  // F4: Cloudflare Workers / Pages hosts (includes nicsins.workers.dev and team workers)
  "workers.dev",
  "pages.dev",
];

export type DnsRecord = { address: string; family: 4 | 6 };
export type DnsResolver = (hostname: string) => Promise<DnsRecord[]>;

export class SsrfError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "SsrfError";
    this.code = code;
  }
}

/** Test-only overrides are impossible on Vercel (prod or preview) or when NODE_ENV=production. */
export function isTestOverrideAllowed(env: Record<string, string | undefined> = process.env): boolean {
  if (env.NODE_ENV === "production") return false;
  if (env.VERCEL === "1" || env.VERCEL === "true") return false;
  if (env.VERCEL_ENV === "production" || env.VERCEL_ENV === "preview") return false;
  return true;
}

let testDnsLookupOverride: DnsResolver | null = null;

/** Injectable DNS lookup hook for local tests (ignored in production / on Vercel). */
export function setDnsLookupForTests(fn: DnsResolver | null): void {
  testDnsLookupOverride = fn;
}

function matchesTestAllowHost(hostname: string, env: Record<string, string | undefined> = process.env): boolean {
  if (!isTestOverrideAllowed(env)) return false;
  const raw = env.VALIDATE_TEST_ALLOW_HOSTS;
  if (!raw) return false;
  const norm = normalizeHostname(hostname);
  for (const item of raw.split(",")) {
    const pat = normalizeHostname(item);
    if (!pat) continue;
    if (pat.startsWith("*.")) {
      const suffix = pat.slice(1); // ".t.local"
      if (norm.endsWith(suffix) && norm.length > suffix.length) return true;
    } else if (norm === pat) {
      return true;
    }
  }
  return false;
}

export function normalizeHostname(host: string): string {
  return host.trim().toLowerCase().replace(/\.+$/, "");
}

function parseIpv4Part(part: string): number | null {
  if (!part) return null;
  if (/^0[xX][0-9a-fA-F]+$/.test(part)) {
    const v = Number.parseInt(part.slice(2), 16);
    return Number.isSafeInteger(v) && v >= 0 ? v : null;
  }
  if (/^0[0-7]+$/.test(part)) {
    const v = Number.parseInt(part, 8);
    return Number.isSafeInteger(v) && v >= 0 ? v : null;
  }
  if (/^(0|[1-9][0-9]*)$/.test(part)) {
    const v = Number.parseInt(part, 10);
    return Number.isSafeInteger(v) && v >= 0 ? v : null;
  }
  return null;
}

export function parseIpv4LiteralToUint32(rawHost: string): number | null {
  const host = rawHost.trim().replace(/\.$/, "");
  if (!host) return null;
  const parts = host.split(".");
  if (parts.length < 1 || parts.length > 4) return null;

  const nums: number[] = [];
  for (const p of parts) {
    const n = parseIpv4Part(p);
    if (n === null) return null;
    nums.push(n);
  }

  if (nums.length === 1) {
    const a = nums[0]!;
    if (a > 0xffffffff) return null;
    return a >>> 0;
  }
  if (nums.length === 2) {
    const [a, b] = nums as [number, number];
    if (a > 0xff || b > 0xffffff) return null;
    return ((a << 24) | b) >>> 0;
  }
  if (nums.length === 3) {
    const [a, b, c] = nums as [number, number, number];
    if (a > 0xff || b > 0xff || c > 0xffff) return null;
    return ((a << 24) | (b << 16) | c) >>> 0;
  }
  const [a, b, c, d] = nums as [number, number, number, number];
  if (a > 0xff || b > 0xff || c > 0xff || d > 0xff) return null;
  return ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
}

export function uint32ToIpv4(n: number): string {
  return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff].join(".");
}

export function parseIpv6ToBigInt(raw: string): bigint | null {
  let s = raw.trim();
  if (s.startsWith("[") && s.endsWith("]")) s = s.slice(1, -1);
  if (s.includes("%")) return null;
  if (!s.includes(":")) return null;

  const lastColon = s.lastIndexOf(":");
  const tail = s.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = parseIpv4LiteralToUint32(tail);
    if (v4 === null) return null;
    const hi = ((v4 >>> 16) & 0xffff).toString(16);
    const lo = (v4 & 0xffff).toString(16);
    s = s.slice(0, lastColon + 1) + hi + ":" + lo;
  }

  const dbl = s.split("::");
  if (dbl.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const groups = side.split(":");
    const out: number[] = [];
    for (const g of groups) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
      out.push(Number.parseInt(g, 16));
    }
    return out;
  };

  let groups: number[];
  if (dbl.length === 2) {
    const left = parseSide(dbl[0]!);
    const right = parseSide(dbl[1]!);
    if (!left || !right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    groups = [...left, ...Array<number>(missing).fill(0), ...right];
  } else {
    const all = parseSide(s);
    if (!all || all.length !== 8) return null;
    groups = all;
  }

  let acc = 0n;
  for (const g of groups) {
    acc = (acc << 16n) | BigInt(g);
  }
  return acc;
}

export function isBlockedIpv4Uint32(ip: number): boolean {
  const u = ip >>> 0;
  const a = (u >>> 24) & 0xff;
  const b = (u >>> 16) & 0xff;
  const c = (u >>> 8) & 0xff;

  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24 6to4 relay
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

export function isBlockedIpv6BigInt(v: bigint): boolean {
  if (v === 0n) return true; // ::/128
  if (v === 1n) return true; // ::1/128
  // F8: ::ffff:0:0/96 (IPv4-mapped) and ::ffff:0:0:0/96 (IPv4-translated) blocked outright,
  // even when the embedded IPv4 is public.
  if ((v >> 32n) === 0xffffn) return true;
  if ((v >> 32n) === 0xffff0000n) return true;
  // ::/96 (deprecated IPv4-compatible IPv6) -> unwrap (and always block ::0.x.x.x)
  if ((v >> 32n) === 0n) {
    return true;
  }
  // 64:ff9b::/96 and 64:ff9b:1::/48 (NAT64) -> block outright
  if ((v >> 32n) === 0x0064ff9b0000000000000000n) return true;
  if ((v >> 80n) === 0x0064ff9b0001n) return true;
  // 100::/64 (discard-only)
  if ((v >> 64n) === 0x0100000000000000n) return true;

  const top16 = Number((v >> 112n) & 0xffffn);
  const next16 = Number((v >> 96n) & 0xffffn);
  // 2001::/23 (IETF protocol, Teredo 2001::/32, benchmarking)
  if (top16 === 0x2001 && (next16 & 0xfe00) === 0) return true;
  // 2001:db8::/32 (documentation)
  if (top16 === 0x2001 && next16 === 0x0db8) return true;
  // 2002::/16 (6to4) -> block outright
  if (top16 === 0x2002) return true;
  // fc00::/7 (ULA, includes AWS metadata fd00:ec2::254)
  if ((top16 & 0xfe00) === 0xfc00) return true;
  // fe80::/10 (link-local)
  if ((top16 & 0xffc0) === 0xfe80) return true;
  // fec0::/10 (deprecated site-local)
  if ((top16 & 0xffc0) === 0xfec0) return true;
  // ff00::/8 (multicast)
  if ((top16 & 0xff00) === 0xff00) return true;
  // Allow Global Unicast (2000::/3) only
  if ((top16 & 0xe000) !== 0x2000) return true;
  return false;
}

export function isBlockedIp(raw: string): boolean {
  const s = raw.trim();
  if (!s) return true;
  if (s.includes(":")) {
    const v6 = parseIpv6ToBigInt(s);
    if (v6 === null) return true;
    return isBlockedIpv6BigInt(v6);
  }
  const v4 = parseIpv4LiteralToUint32(s);
  if (v4 === null) return true;
  return isBlockedIpv4Uint32(v4);
}

export function isOwnedOrPlatformHost(hostname: string, extraSelfHosts?: string[]): boolean {
  const norm = normalizeHostname(hostname);
  for (const dom of OWNED_AND_PLATFORM_DOMAINS) {
    if (norm === dom || norm.endsWith("." + dom)) return true;
  }
  if (extraSelfHosts?.length) {
    const stripWww = norm.replace(/^www\./, "");
    for (const sh of extraSelfHosts) {
      if (!sh) continue;
      const sNorm = normalizeHostname(sh.replace(/:\d+$/, ""));
      if (!sNorm) continue;
      if (norm === sNorm || stripWww === sNorm.replace(/^www\./, "")) return true;
    }
  }
  return false;
}

function extractRawHost(rawUrl: string): string | null {
  const m = rawUrl.trim().match(/^https?:\/\/(?:[^/@]*@)?(\[[^\]]+\]|[^/:?#]+)/i);
  return m ? m[1]! : null;
}

export type VetUrlOptions = {
  selfHosts?: string[];
  resolver?: DnsResolver;
  dnsTimeoutMs?: number;
  env?: Record<string, string | undefined>;
  /** Absolute epoch ms after which the whole run must stop (F1). */
  deadlineAt?: number;
};

export type VettedTarget = {
  url: URL;
  hostname: string;
  ip: string;
  family: 4 | 6;
};

export async function defaultDnsResolver(hostname: string): Promise<DnsRecord[]> {
  const results = await dns.lookup(hostname, { all: true, verbatim: true });
  return results.map((r) => ({
    address: r.address,
    family: r.family === 6 ? 6 : 4,
  }));
}

async function resolveWithTimeout(resolver: DnsResolver, hostname: string, timeoutMs: number): Promise<DnsRecord[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      resolver(hostname),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new SsrfError("dns_timeout", "DNS resolution timed out.")), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function vetTargetUrl(rawUrl: string, opts: VetUrlOptions = {}): Promise<VettedTarget> {
  const env = opts.env ?? process.env;
  if (typeof rawUrl !== "string" || !rawUrl.trim() || rawUrl.length > 2048) {
    throw new SsrfError("invalid_url", "URL must be a non-empty string under 2048 characters.");
  }
  if (/[\u0000-\u001f\u007f]/.test(rawUrl) || /%0[ad]/i.test(rawUrl)) {
    throw new SsrfError("invalid_url", "URL contains disallowed control or newline characters.");
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new SsrfError("invalid_url", "Invalid URL syntax.");
  }

  if (parsed.protocol !== "https:") {
    throw new SsrfError("scheme_not_allowed", "Only https:// URLs are allowed.");
  }
  if (parsed.username || parsed.password) {
    throw new SsrfError("credentials_not_allowed", "Credentials in URLs are not allowed.");
  }
  if (parsed.port !== "" && parsed.port !== "443") {
    throw new SsrfError("port_not_allowed", "Only default HTTPS port 443 is allowed.");
  }

  const hostname = normalizeHostname(parsed.hostname);
  if (!hostname) {
    throw new SsrfError("invalid_host", "Missing hostname.");
  }

  const testAllowed = matchesTestAllowHost(hostname, env);

  // Catch obfuscated IP literals before URL normalization
  const rawHost = extractRawHost(rawUrl);
  if (rawHost && !testAllowed) {
    const rawNoBrackets = rawHost.startsWith("[") && rawHost.endsWith("]") ? rawHost.slice(1, -1) : rawHost;
    const rawV4 = parseIpv4LiteralToUint32(rawNoBrackets);
    if (rawV4 !== null && isBlockedIpv4Uint32(rawV4)) {
      throw new SsrfError("blocked_ip", "Target address is not allowed.");
    }
    if (rawNoBrackets.includes(":")) {
      const rawV6 = parseIpv6ToBigInt(rawNoBrackets);
      if (rawV6 === null || isBlockedIpv6BigInt(rawV6)) {
        throw new SsrfError("blocked_ip", "Target address is not allowed.");
      }
    }
  }

  if (!testAllowed) {
    if (
      BLOCKED_HOSTNAMES.has(hostname) ||
      BLOCKED_HOST_SUFFIXES.some((sfx) => hostname.endsWith(sfx))
    ) {
      throw new SsrfError("blocked_host", "Local or internal hostnames are not allowed.");
    }
    if (isOwnedOrPlatformHost(hostname, opts.selfHosts)) {
      throw new SsrfError("self_host_blocked", "Probing owned or platform hosts is not allowed.");
    }
  }

  const bareHost = hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
  const ipKind = net.isIP(bareHost);
  if (ipKind === 4 || ipKind === 6) {
    if (!testAllowed && isBlockedIp(bareHost)) {
      throw new SsrfError("blocked_ip", "Target address is not allowed.");
    }
    return { url: parsed, hostname: bareHost, ip: bareHost, family: ipKind };
  }

  if (!hostname.includes(".")) {
    throw new SsrfError("invalid_host", "Single-label hostnames are not allowed.");
  }

  const activeResolver =
    opts.resolver ??
    (isTestOverrideAllowed(env) && testDnsLookupOverride ? testDnsLookupOverride : defaultDnsResolver);
  let dnsTimeoutMs = opts.dnsTimeoutMs ?? DNS_TIMEOUT_MS;
  if (opts.deadlineAt !== undefined) {
    const remaining = opts.deadlineAt - Date.now();
    if (remaining <= 0) throw new SsrfError("deadline_exceeded", "Validation run exceeded its time budget.");
    dnsTimeoutMs = Math.min(dnsTimeoutMs, remaining);
  }

  let records: DnsRecord[];
  try {
    records = await resolveWithTimeout(activeResolver, hostname, dnsTimeoutMs);
  } catch (err) {
    if (err instanceof SsrfError) throw err;
    throw new SsrfError("dns_failed", "Target host could not be resolved.");
  }
  if (!records.length) {
    throw new SsrfError("dns_empty", "Target host could not be resolved.");
  }

  if (!testAllowed) {
    for (const rec of records) {
      if (isBlockedIp(rec.address)) {
        throw new SsrfError("blocked_ip", "Target address is not allowed.");
      }
    }
  }

  const chosen = records[0]!;
  return {
    url: parsed,
    hostname,
    ip: chosen.address,
    family: chosen.family,
  };
}

export function sanitizeOutboundHeaders(input?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {
    "user-agent": "x403-validate-sandbox/1.0 (+https://www.x403-harbinger.com/validate)",
    "accept-encoding": "identity",
    [LOOP_BREAKER_HEADER]: "1",
  };
  if (!input) return out;
  const hdrs = new Headers(input);
  hdrs.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (!ALLOWED_REQUEST_HEADERS.has(lower) || lower === "accept-encoding") return;
    const clean = value.replace(/[\r\n]+/g, " ").slice(0, 512);
    out[lower] = clean;
  });
  return out;
}

export type PinnedTransportFn = (params: {
  target: VettedTarget;
  method: string;
  headers: Record<string, string>;
  timeoutMs: number;
  maxBytes: number;
  /** Aborted when the per-request timeout or the whole-run deadline fires (F1). */
  signal?: AbortSignal;
}) => Promise<{ status: number; headers: Record<string, string>; body: Buffer }>;

/** Read and optionally single-stage decompress a response stream with a hard byte cap on BOTH wire and decoded bytes. */
function readBoundedStream(
  res: NodeJS.ReadableStream & { destroy: () => void },
  encoding: string | undefined,
  maxBytes: number,
  onAbort: () => void,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (err: Error | null, buf?: Buffer) => {
      if (settled) return;
      settled = true;
      if (err) {
        onAbort();
        reject(err);
      } else {
        resolve(buf!);
      }
    };

    const enc = (encoding ?? "").trim().toLowerCase();
    // Reject nested/multiple encodings (e.g. "gzip, gzip") to prevent decompression bombs
    if (enc.includes(",")) {
      done(new SsrfError("unsupported_encoding", "Nested content-encoding is not supported."));
      return;
    }

    let wireBytes = 0;
    let outBytes = 0;
    const chunks: Buffer[] = [];

    let decoder: zlib.Gunzip | zlib.Inflate | zlib.BrotliDecompress | null = null;
    if (enc === "gzip" || enc === "x-gzip") {
      decoder = zlib.createGunzip({ maxOutputLength: maxBytes + 1 });
    } else if (enc === "deflate") {
      decoder = zlib.createInflate({ maxOutputLength: maxBytes + 1 });
    } else if (enc === "br") {
      decoder = zlib.createBrotliDecompress({ maxOutputLength: maxBytes + 1 });
    } else if (enc !== "" && enc !== "identity") {
      done(new SsrfError("unsupported_encoding", "Unsupported content-encoding."));
      return;
    }

    const collect = (chunk: Buffer) => {
      outBytes += chunk.length;
      if (outBytes > maxBytes) {
        decoder?.destroy();
        res.destroy();
        done(new SsrfError("response_too_large", "Response exceeded maximum size cap."));
        return;
      }
      chunks.push(chunk);
    };

    if (decoder) {
      res.on("data", (chunk: Buffer) => {
        wireBytes += chunk.length;
        if (wireBytes > maxBytes) {
          decoder!.destroy();
          res.destroy();
          done(new SsrfError("response_too_large", "Response exceeded maximum size cap."));
          return;
        }
        decoder!.write(chunk);
      });
      res.on("end", () => decoder!.end());
      res.on("error", () => done(new SsrfError("network_error", "Response stream error.")));
      decoder.on("data", collect);
      decoder.on("end", () => done(null, Buffer.concat(chunks, outBytes)));
      decoder.on("error", (err: NodeJS.ErrnoException) => {
        const isLimit = err.code === "ERR_BUFFER_TOO_LARGE" || /maxOutputLength/i.test(err.message);
        done(new SsrfError(isLimit ? "response_too_large" : "decode_error", isLimit ? "Decompressed response exceeded maximum size cap." : "Response decompression failed."));
      });
    } else {
      res.on("data", collect);
      res.on("end", () => done(null, Buffer.concat(chunks, outBytes)));
      res.on("error", () => done(new SsrfError("network_error", "Response stream error.")));
    }
  });
}

export function pinnedHttpsRequest(params: {
  target: VettedTarget;
  method: string;
  headers: Record<string, string>;
  timeoutMs: number;
  maxBytes: number;
  signal?: AbortSignal;
}): Promise<{ status: number; headers: Record<string, string>; body: Buffer }> {
  const { target, method, headers, timeoutMs, maxBytes, signal } = params;
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err: Error | null, val?: { status: number; headers: Record<string, string>; body: Buffer }) => {
      if (settled) return;
      settled = true;
      clearTimeout(totalTimer);
      if (err) reject(err);
      else resolve(val!);
    };

    if (signal?.aborted) {
      clearTimeout(undefined);
      reject(new SsrfError("deadline_exceeded", "Validation run exceeded its time budget."));
      return;
    }

    const req = https.request(
      {
        signal,
        hostname: target.hostname,
        port: 443,
        path: target.url.pathname + target.url.search,
        method,
        timeout: timeoutMs,
        maxHeaderSize: MAX_HEADER_BYTES,
        headers: {
          ...headers,
          host: target.hostname,
        },
        servername: net.isIP(target.hostname) ? undefined : target.hostname,
        rejectUnauthorized: true,
        checkServerIdentity: (_host, cert) => tls.checkServerIdentity(target.hostname, cert),
        lookup: ((_h: string, _opts: unknown, cb: (err: NodeJS.ErrnoException | null, addr: unknown, fam?: number) => void) => {
          const all = typeof _opts === "object" && _opts !== null && (_opts as { all?: boolean }).all;
          if (all) cb(null, [{ address: target.ip, family: target.family }]);
          else cb(null, target.ip, target.family);
        }) as unknown as typeof import("node:dns").lookup,
      },
      (res) => {
        const resHeaders: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.headers)) {
          const lk = k.toLowerCase();
          if (lk === "set-cookie") continue; // never retain target cookies
          if (typeof v === "string") resHeaders[lk] = v;
          else if (Array.isArray(v)) resHeaders[lk] = v.join(", ");
        }

        const declaredLen = resHeaders["content-length"] ? Number(resHeaders["content-length"]) : NaN;
        if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
          res.destroy();
          req.destroy();
          finish(new SsrfError("response_too_large", "Response exceeded maximum size cap."));
          return;
        }

        readBoundedStream(res, resHeaders["content-encoding"], maxBytes, () => {
          res.destroy();
          req.destroy();
        }).then(
          (body) => finish(null, { status: res.statusCode ?? 0, headers: resHeaders, body }),
          (err) => finish(err instanceof Error ? err : new SsrfError("network_error", "Response read failed.")),
        );
      },
    );

    const totalTimer = setTimeout(() => {
      req.destroy();
      finish(new SsrfError("timeout", "Outbound request timed out."));
    }, timeoutMs);

    req.on("timeout", () => {
      req.destroy();
      finish(new SsrfError("timeout", "Outbound request timed out."));
    });

    req.on("error", () => {
      finish(
        signal?.aborted
          ? new SsrfError("deadline_exceeded", "Validation run exceeded its time budget.")
          : new SsrfError("network_error", "Outbound request failed."),
      );
    });

    req.end();
  });
}

export type SafeFetchSessionOptions = {
  maxRequests?: number;
  maxRedirects?: number;
  timeoutMs?: number;
  dnsTimeoutMs?: number;
  maxBytes?: number;
  selfHosts?: string[];
  resolver?: DnsResolver;
  transport?: PinnedTransportFn;
  env?: Record<string, string | undefined>;
  /** Whole-run budget in ms (default RUN_DEADLINE_MS). */
  deadlineMs?: number;
  /** Absolute epoch ms deadline; overrides deadlineMs when given. */
  deadlineAt?: number;
  /** Result of vetting the initial target earlier in the same request; reused for hop 0 (F1/F10). */
  initialVetted?: { rawUrl: string; target: VettedTarget };
  /** Called with the vetted hostname of every redirect hop whose host differs from the previous hop (F3). */
  onRedirectHost?: (hostname: string) => Promise<void>;
};

type CachedOutcome =
  | { ok: true; status: number; headers: Record<string, string>; body: Buffer }
  | { ok: false; error: SsrfError };

export function createSafeFetchSession(opts: SafeFetchSessionOptions = {}) {
  const maxRequests = opts.maxRequests ?? MAX_OUTBOUND_REQUESTS;
  const maxRedirects = opts.maxRedirects ?? MAX_REDIRECTS;
  const timeoutMs = opts.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? MAX_RESPONSE_BYTES;
  const transport = opts.transport ?? pinnedHttpsRequest;
  const deadlineAt = opts.deadlineAt ?? Date.now() + (opts.deadlineMs ?? RUN_DEADLINE_MS);
  const controller = new AbortController();
  const deadlineTimer = setTimeout(() => controller.abort(), Math.max(0, deadlineAt - Date.now()));
  deadlineTimer.unref?.();

  let requestCount = 0;
  let failureCount = 0;
  const cache = new Map<string, CachedOutcome>();
  const vettedByHost = new Map<string, VettedTarget>();
  if (opts.initialVetted) {
    vettedByHost.set(opts.initialVetted.target.hostname, opts.initialVetted.target);
  }

  const remaining = () => deadlineAt - Date.now();
  const deadlineError = () => new SsrfError("deadline_exceeded", "Validation run exceeded its time budget.");

  async function untilAborted<T>(promise: Promise<T>): Promise<T> {
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(deadlineError());
      if (controller.signal.aborted) onAbort();
      else controller.signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      return await Promise.race([promise, aborted]);
    } finally {
      if (onAbort) controller.signal.removeEventListener("abort", onAbort);
      // The losing promise may reject later; Promise.race already attaches a handler to both.
    }
  }

  function toResponse(hit: CachedOutcome): Response {
    if (!hit.ok) throw hit.error;
    return new Response(new Uint8Array(hit.body), { status: hit.status, headers: hit.headers });
  }

  /** Vet a hop, reusing an earlier vetting of the same hostname within this run (one DNS lookup per host). */
  async function vetHop(url: string): Promise<VettedTarget> {
    let parsed: URL | null = null;
    try {
      parsed = new URL(url.trim());
    } catch {
      parsed = null;
    }
    if (parsed && parsed.protocol === "https:" && !parsed.username && !parsed.password && (parsed.port === "" || parsed.port === "443")) {
      const host = normalizeHostname(parsed.hostname);
      const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
      const prev = vettedByHost.get(bare);
      // Control characters are still rejected by the full vet path below.
      if (prev && !/[\u0000-\u001f\u007f]/.test(url) && !/%0[ad]/i.test(url)) {
        return { ...prev, url: parsed };
      }
    }
    const vetted = await vetTargetUrl(url, {
      selfHosts: opts.selfHosts,
      resolver: opts.resolver,
      dnsTimeoutMs: opts.dnsTimeoutMs,
      env: opts.env,
      deadlineAt,
    });
    vettedByHost.set(vetted.hostname, vetted);
    return vetted;
  }

  async function safeFetch(rawUrl: string, init?: RequestInit): Promise<Response> {
    const method = (init?.method ?? "GET").toUpperCase();
    if (!ALLOWED_METHODS.has(method)) {
      throw new SsrfError("method_not_allowed", "Only read-only methods (GET, HEAD, OPTIONS) are allowed.");
    }

    const headers = sanitizeOutboundHeaders(init?.headers);
    const cacheKey = method + " " + rawUrl + " " + JSON.stringify(Object.entries(headers).sort());
    const cached = cache.get(cacheKey);
    if (cached) return toResponse(cached);

    if (remaining() <= 0 || controller.signal.aborted) throw deadlineError();
    if (failureCount >= MAX_TARGET_FAILURES) {
      throw new SsrfError("target_unreachable", "Target failed repeatedly; no further probes sent in this run.");
    }

    try {
      let currentUrl = rawUrl;
      let prevHost: string | null = null;
      for (let hop = 0; hop <= maxRedirects; hop++) {
        if (requestCount >= maxRequests) {
          throw new SsrfError("request_cap_exceeded", "Exceeded maximum outbound requests per run.");
        }
        if (remaining() <= 0) throw deadlineError();

        const vetted = await vetHop(currentUrl);
        if (hop > 0 && opts.onRedirectHost && vetted.hostname !== prevHost) {
          await untilAborted(opts.onRedirectHost(vetted.hostname));
        }
        prevHost = vetted.hostname;
        if (remaining() <= 0) throw deadlineError();

        requestCount++;
        const res = await untilAborted(transport({
          target: vetted,
          method,
          headers,
          timeoutMs: Math.max(1, Math.min(timeoutMs, remaining())),
          maxBytes,
          signal: controller.signal,
        }));

        const isRedirect = res.status === 301 || res.status === 302 || res.status === 303 || res.status === 307 || res.status === 308;
        if (isRedirect && res.headers["location"]) {
          if (hop >= maxRedirects) {
            throw new SsrfError("too_many_redirects", "Exceeded maximum redirect hops.");
          }
          try {
            currentUrl = new URL(res.headers["location"], vetted.url).toString();
          } catch {
            throw new SsrfError("invalid_redirect", "Invalid redirect location.");
          }
          continue;
        }

        const outcome: CachedOutcome = { ok: true, status: res.status, headers: res.headers, body: res.body };
        cache.set(cacheKey, outcome);
        return toResponse(outcome);
      }
      throw new SsrfError("too_many_redirects", "Exceeded maximum redirect hops.");
    } catch (err) {
      const e = err instanceof SsrfError ? err : new SsrfError("network_error", "Outbound request failed.");
      if (e.code === "timeout" || e.code === "network_error" || e.code === "deadline_exceeded" || e.code === "dns_timeout") {
        failureCount++;
      }
      // Cache failures too, so later checks for the same request do not retry a stalled target (F1).
      if (e.code !== "target_unreachable") cache.set(cacheKey, { ok: false, error: e });
      throw e;
    }
  }

  return {
    safeFetch,
    getRequestCount: () => requestCount,
    getDeadlineAt: () => deadlineAt,
    dispose: () => clearTimeout(deadlineTimer),
  };
}
