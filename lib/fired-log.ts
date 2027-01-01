import { after } from "next/server";
import { INSTRUMENTS, watchBookById } from "@/lib/agency";
import { isProductionEnv } from "@/lib/env";
import { previewSelfTest, type PreviewSelfTestScope } from "@/lib/preview-selftest-context";

/**
 * Append-only history of fired watches. See docs/FIRED-WATCH-LOG.md.
 * Only catalog-derived market data is stored. No update, trim, expiry or delete.
 */
export type FiredKind = "notify" | "patrol";

export type FiredInput = {
  watchId: string;
  firedAt: string;
  symbol: string;
  sourceUrl: string;
  kind: FiredKind;
  /** All matched catalog symbols; symbol is the first one. */
  symbols: string[];
  /** Present only on synthetic preview self-test fires. */
  test?: true;
  settlement?: "self-test";
};

export type FiredRecord = FiredInput & { seq: number };

export const FIRED_INPUT_FIELDS = ["watchId", "firedAt", "symbol", "sourceUrl", "kind", "symbols"] as const;
export const FIRED_RECORD_FIELDS = [...FIRED_INPUT_FIELDS, "seq"] as const;
export const FIRED_LOG_MAX_RECORDS = 50_000;
const TIMEOUT_MS = 2_000;
const SCAN_CHUNK = 1_000;
const MAX_SCAN = 5_000;

type Env = Record<string, string | undefined>;

export function firedSourceUrl(symbol: string, kind: FiredKind): string {
  const q = kind === "notify" ? "interval=1m&range=1d" : "interval=60m&range=7d";
  return "https://query1.finance.yahoo.com/v8/finance/chart/" + encodeURIComponent(symbol) + "?" + q;
}

/** Parse a strict ISO-8601 UTC timestamp ending in Z. */
export function parseUtc(v: unknown): number | null {
  if (typeof v !== "string") return null;
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?Z$/.exec(v);
  if (!m) return null;
  const ms = Date.parse(v);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString() === m[1] + "." + (m[2] ?? "").padEnd(3, "0") + "Z" ? ms : null;
}

function exactKeys(v: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(v);
  return own.length === keys.length && keys.every((k) => Object.prototype.hasOwnProperty.call(v, k));
}

function hasTestLabel(o: Record<string, unknown>): boolean {
  return Object.prototype.hasOwnProperty.call(o, "test") || Object.prototype.hasOwnProperty.call(o, "settlement");
}

/** Reject any extra or invalid field instead of persisting it. */
export function validateFiredInput(v: unknown): FiredInput {
  const bad = () => new Error("invalid fired-watch record");
  if (!v || typeof v !== "object" || Array.isArray(v)) throw bad();
  const o = v as Record<string, unknown>;
  const labeled = hasTestLabel(o);
  if (!exactKeys(o, labeled ? [...FIRED_INPUT_FIELDS, "test", "settlement"] : FIRED_INPUT_FIELDS)) throw bad();
  if (labeled && (o.test !== true || o.settlement !== "self-test")) throw bad();
  if (typeof o.watchId !== "string" || !watchBookById(o.watchId)) throw bad();
  const ms = parseUtc(o.firedAt);
  if (ms === null || new Date(ms).toISOString() !== o.firedAt) throw bad();
  if (o.kind !== "notify" && o.kind !== "patrol") throw bad();
  if (!Array.isArray(o.symbols) || o.symbols.length === 0) throw bad();
  const watch = watchBookById(o.watchId)!;
  const allowed = new Set(
    watch.legs.map((l) => INSTRUMENTS.find((i) => i.id === l.instrumentId)?.symbol).filter(Boolean),
  );
  for (const s of o.symbols) if (typeof s !== "string" || !allowed.has(s)) throw bad();
  if (new Set(o.symbols).size !== o.symbols.length) throw bad();
  if (typeof o.symbol !== "string" || o.symbol !== o.symbols[0]) throw bad();
  if (o.sourceUrl !== firedSourceUrl(o.symbol, o.kind)) throw bad();
  return {
    watchId: o.watchId,
    firedAt: o.firedAt as string,
    symbol: o.symbol,
    sourceUrl: o.sourceUrl as string,
    kind: o.kind,
    symbols: [...(o.symbols as string[])],
    ...(labeled ? { test: true as const, settlement: "self-test" as const } : {}),
  };
}

function readRecord(raw: unknown, index: number): FiredRecord {
  if (typeof raw !== "string") throw new Error("invalid stored fired-watch record");
  const o = JSON.parse(raw) as Record<string, unknown>;
  const labeled = Boolean(o && typeof o === "object" && hasTestLabel(o));
  if (!o || typeof o !== "object" || Array.isArray(o) || !exactKeys(o, labeled ? [...FIRED_RECORD_FIELDS, "test", "settlement"] : FIRED_RECORD_FIELDS) || (labeled && (o.test !== true || o.settlement !== "self-test"))) {
    throw new Error("invalid stored fired-watch record");
  }
  if (
    o.seq !== index + 1 ||
    typeof o.watchId !== "string" ||
    !/^w_[a-z0-9_]+$/.test(o.watchId) ||
    parseUtc(o.firedAt) === null ||
    (o.kind !== "notify" && o.kind !== "patrol") ||
    !Array.isArray(o.symbols) ||
    !o.symbols.length ||
    !o.symbols.every((s) => typeof s === "string" && INSTRUMENTS.some((i) => i.symbol === s)) ||
    typeof o.symbol !== "string" ||
    o.symbol !== o.symbols[0] ||
    o.sourceUrl !== firedSourceUrl(o.symbol, o.kind)
  ) {
    throw new Error("invalid stored fired-watch record");
  }
  const symbols = Object.freeze([...(o.symbols as string[])]) as unknown as string[];
  return Object.freeze({
    seq: o.seq as number,
    watchId: o.watchId,
    firedAt: o.firedAt as string,
    symbol: o.symbol,
    sourceUrl: o.sourceUrl as string,
    kind: o.kind,
    symbols,
    ...(labeled ? { test: true as const, settlement: "self-test" as const } : {}),
  });
}

export interface FiredLogStore {
  readonly kind: "memory" | "upstash";
  append(records: readonly FiredInput[]): Promise<void>;
  length(): Promise<number>;
  /** Inclusive zero-based range. */
  range(start: number, end: number): Promise<FiredRecord[]>;
}

export class MemoryFiredLogStore implements FiredLogStore {
  readonly kind = "memory" as const;
  #rows: string[] = [];

  async append(records: readonly FiredInput[]): Promise<void> {
    const clean = records.map(validateFiredInput);
    if (this.#rows.length + clean.length > FIRED_LOG_MAX_RECORDS) throw new Error("fired log capacity reached");
    for (const r of clean) this.#rows.push(JSON.stringify({ seq: this.#rows.length + 1, ...r }));
  }
  async length(): Promise<number> {
    return this.#rows.length;
  }
  async range(start: number, end: number): Promise<FiredRecord[]> {
    return this.#rows.slice(start, end + 1).map((r, i) => readRecord(r, start + i));
  }
}

/** Records arrive as pre-serialized JSON objects, so Lua does not rewrite their contents. */
export const FIRED_APPEND_LUA = [
  "local records = cjson.decode(ARGV[1])",
  "local len = redis.call('LLEN', KEYS[1])",
  "if len + #records > tonumber(ARGV[2]) then return -1 end",
  "for i, raw in ipairs(records) do",
  "  redis.call('RPUSH', KEYS[1], '{\"seq\":' .. tostring(len + i) .. ',' .. string.sub(raw, 2))",
  "end",
  "return #records",
].join("\n");

export class UpstashFiredLogStore implements FiredLogStore {
  readonly kind = "upstash" as const;
  readonly #url: string;
  readonly #token: string;
  readonly #key: string;

  constructor(url: string, token: string, key: string) {
    this.#url = url.replace(/\/+$/, "");
    this.#token = token;
    this.#key = key;
  }

  async #cmd(args: (string | number)[]): Promise<unknown> {
    const res = await fetch(this.#url, {
      method: "POST",
      headers: { authorization: "Bearer " + this.#token, "content-type": "application/json" },
      body: JSON.stringify(args.map(String)),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error("fired log store HTTP " + res.status);
    const body = (await res.json()) as { result?: unknown; error?: string };
    if (!body || body.error || !("result" in body)) throw new Error("fired log store error");
    return body.result;
  }

  async append(records: readonly FiredInput[]): Promise<void> {
    if (!records.length) return;
    const clean = records.map((r) => JSON.stringify(validateFiredInput(r)));
    const n = await this.#cmd(["EVAL", FIRED_APPEND_LUA, 1, this.#key, JSON.stringify(clean), FIRED_LOG_MAX_RECORDS]);
    if (n === -1) throw new Error("fired log capacity reached");
    if (n !== clean.length) throw new Error("fired log store: bad append result");
  }

  async length(): Promise<number> {
    const n = await this.#cmd(["LLEN", this.#key]);
    if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) throw new Error("fired log store: bad length");
    return n;
  }

  async range(start: number, end: number): Promise<FiredRecord[]> {
    if (end < start) return [];
    const rows = await this.#cmd(["LRANGE", this.#key, start, end]);
    if (!Array.isArray(rows) || rows.length !== end - start + 1) throw new Error("fired log store: bad range");
    return rows.map((r, i) => readRecord(r, start + i));
  }
}

const g = globalThis as unknown as { __harbingerFiredLog?: MemoryFiredLogStore };

function sharedMemory(): MemoryFiredLogStore {
  if (!g.__harbingerFiredLog) g.__harbingerFiredLog = new MemoryFiredLogStore();
  return g.__harbingerFiredLog;
}

export function firedLogEnabled(env: Env = process.env): boolean {
  return env.FIRED_LOG_ENABLED !== "false";
}

const normalizeUrl = (u: string) => u.replace(/\/+$/, "").toLowerCase();

/**
 * Production: the existing Upstash database used by grants and monitors.
 * Non-production: memory, unless a separate preview-only database is configured.
 * This keeps preview writes out of production storage.
 */
export function firedLogFromEnv(env: Env = process.env): FiredLogStore | null {
  if (isProductionEnv(env)) {
    const kv = env.KV_REST_API_URL && env.KV_REST_API_TOKEN;
    const url = kv ? env.KV_REST_API_URL : env.UPSTASH_REDIS_REST_URL;
    const token = kv ? env.KV_REST_API_TOKEN : env.UPSTASH_REDIS_REST_TOKEN;
    if (url && token) return new UpstashFiredLogStore(url, token, "harbinger:fired:v1:production");
    // Same explicit opt-in as the monitor store (used by local tests).
    if (env.GRANT_STORE === "memory") return sharedMemory();
    return null;
  }
  const url = env.FIRED_LOG_PREVIEW_KV_REST_API_URL;
  const token = env.FIRED_LOG_PREVIEW_KV_REST_API_TOKEN;
  if (url || token) {
    if (!url || !token) return null;
    const shared = [env.KV_REST_API_URL, env.UPSTASH_REDIS_REST_URL].filter((x): x is string => Boolean(x));
    if (shared.some((x) => normalizeUrl(x) === normalizeUrl(url))) return null;
    return new UpstashFiredLogStore(url, token, env.VERCEL_ENV === "preview" ? "harbinger:fired:v1:preview" : "harbinger:fired:v1:local");
  }
  return sharedMemory();
}

let override: FiredLogStore | null = null;

/** Tests only. */
export function setFiredLogForTests(store: FiredLogStore | null): void {
  override = store;
}

export function getFiredLog(): FiredLogStore | null {
  return override ?? firedLogFromEnv();
}

const pending = new Set<Promise<void>>();

/** Tests only: wait for background writes started in this process. */
export async function flushFiredLogForTests(): Promise<void> {
  while (pending.size) await Promise.all([...pending]);
}

export function resetFiredLogForTests(): void {
  override = null;
  g.__harbingerFiredLog = undefined;
}

/** Preview self-test always writes to the process-local preview memory log. */
export function previewSelfTestLog(scope: Omit<PreviewSelfTestScope, "log">): PreviewSelfTestScope {
  const memory = sharedMemory();
  const log: FiredLogStore = {
    kind: "memory",
    async append(records) {
      const clean = records.map(validateFiredInput);
      // Both memory operations complete synchronously before the next task runs.
      const appending = memory.append(clean);
      const ending = memory.length();
      await appending;
      const end = await ending;
      clean.forEach((r, i) => scope.written.push({ seq: end - clean.length + i + 1, ...r }));
    },
    length: () => memory.length(),
    range: (start, end) => memory.range(start, end),
  };
  return { ...scope, log };
}

/** Build a record solely from catalog definitions and matched instrument ids. */
export function makeFiredInput(watchId: string, firedAtMs: number, matchedInstrumentIds: readonly string[], kind: FiredKind): FiredInput {
  const watch = watchBookById(watchId);
  if (!watch) throw new Error("unknown catalog watch");
  const symbols: string[] = [];
  for (const leg of watch.legs) {
    if (!matchedInstrumentIds.includes(leg.instrumentId)) continue;
    const inst = INSTRUMENTS.find((i) => i.id === leg.instrumentId);
    if (inst && !symbols.includes(inst.symbol)) symbols.push(inst.symbol);
  }
  if (!symbols.length) throw new Error("no matched catalog symbol");
  return validateFiredInput({
    watchId: watch.id,
    firedAt: new Date(firedAtMs).toISOString(),
    symbol: symbols[0]!,
    sourceUrl: firedSourceUrl(symbols[0]!, kind),
    kind,
    symbols,
  });
}

/**
 * Schedule a background append. Never throws and never delays the caller.
 * The lazy builder keeps validation failures inside the same safety boundary.
 */
export function recordFired(build: () => FiredInput[], opts: { test?: boolean } = {}): void {
  try {
    if (!firedLogEnabled()) return;
    const synthetic = previewSelfTest.getStore();
    const store = synthetic ? synthetic.log : getFiredLog();
    const task = Promise.resolve()
      .then(async () => {
        let records = build();
        if (synthetic || opts.test) records = records.map((r) => ({ ...r, test: true as const, settlement: "self-test" as const }));
        if (!records.length) return;
        if (!store) throw new Error("fired log store unavailable");
        await store.append(records);
      })
      .catch(() => {
        console.warn("harbinger: fired-watch log write failed");
      });
    pending.add(task);
    synthetic?.writes.push(task);
    void task.then(() => pending.delete(task));
    try {
      after(task);
    } catch {
      // Outside a Next request (unit tests or scripts): the promise still runs.
    }
  } catch {
    try {
      console.warn("harbinger: fired-watch log write failed");
    } catch {
      // Logging must not affect firing.
    }
  }
}

export type FiredQuery = {
  since: number | null;
  until: number | null;
  symbol: string | null;
  watchId: string | null;
  kind: FiredKind | null;
  limit: number;
  cursor: { position: number; snapshot: number } | null;
};

export class FiredQueryError extends Error {}

function encodeCursor(position: number, snapshot: number): string {
  return Buffer.from("v1:" + position + ":" + snapshot, "utf8").toString("base64url");
}

export function parseFiredQuery(params: URLSearchParams): FiredQuery {
  const allowed = new Set(["since", "until", "symbol", "watchId", "kind", "limit", "cursor"]);
  for (const k of params.keys()) {
    if (!allowed.has(k)) throw new FiredQueryError("unknown query parameter");
    if (params.getAll(k).length !== 1) throw new FiredQueryError("duplicate query parameter: " + k);
  }
  const time = (k: string): number | null => {
    if (!params.has(k)) return null;
    const t = parseUtc(params.get(k));
    if (t === null) throw new FiredQueryError(k + " must be an ISO-8601 UTC timestamp ending in Z");
    return t;
  };
  const since = time("since");
  const until = time("until");
  if (since !== null && until !== null && since >= until) throw new FiredQueryError("since must be before until");

  let limit = 50;
  if (params.has("limit")) {
    const raw = params.get("limit")!;
    if (!/^[1-9]\d{0,2}$/.test(raw) || Number(raw) > 200) throw new FiredQueryError("limit must be an integer from 1 to 200");
    limit = Number(raw);
  }
  let symbol: string | null = null;
  if (params.has("symbol")) {
    const raw = params.get("symbol")!;
    const inst = INSTRUMENTS.find((i) => i.symbol.toUpperCase() === raw.toUpperCase());
    if (!inst) throw new FiredQueryError("unknown symbol");
    symbol = inst.symbol;
  }
  let watchId: string | null = null;
  if (params.has("watchId")) {
    watchId = params.get("watchId")!;
    if (!/^w_[a-z0-9_]{1,100}$/.test(watchId)) throw new FiredQueryError("invalid watchId");
  }
  let kind: FiredKind | null = null;
  if (params.has("kind")) {
    const raw = params.get("kind");
    if (raw !== "notify" && raw !== "patrol") throw new FiredQueryError("kind must be notify or patrol");
    kind = raw;
  }
  let cursor: FiredQuery["cursor"] = null;
  if (params.has("cursor")) {
    const raw = params.get("cursor")!;
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(raw)) throw new FiredQueryError("invalid cursor");
    const m = /^v1:(0|[1-9]\d{0,9}):(0|[1-9]\d{0,9})$/.exec(Buffer.from(raw, "base64url").toString("utf8"));
    if (!m) throw new FiredQueryError("invalid cursor");
    const position = Number(m[1]);
    const snapshot = Number(m[2]);
    if (position > snapshot || encodeCursor(position, snapshot) !== raw) throw new FiredQueryError("invalid cursor");
    cursor = { position, snapshot };
  }
  return { since, until, symbol, watchId, kind, limit, cursor };
}

/** Shared read path for GET /v1/fired and the preview self-test. */
export async function readFiredLog(store: FiredLogStore, params: URLSearchParams, atSeq?: number) {
  const query = new URLSearchParams(params);
  const parsed = parseFiredQuery(query);
  if (atSeq !== undefined) {
    const snapshot = await store.length();
    if (!Number.isSafeInteger(atSeq) || atSeq < 1 || atSeq > snapshot) throw new FiredQueryError("invalid cursor");
    query.set("cursor", encodeCursor(atSeq - 1, snapshot));
    return queryFired(store, parseFiredQuery(query));
  }
  return queryFired(store, parsed);
}

export async function queryFired(store: FiredLogStore, q: FiredQuery): Promise<{ records: FiredRecord[]; nextCursor: string | null }> {
  let snapshot: number;
  let position: number;
  if (q.cursor) {
    snapshot = q.cursor.snapshot;
    position = q.cursor.position;
    const len = await store.length();
    if (snapshot > len) throw new FiredQueryError("invalid cursor");
  } else {
    snapshot = await store.length();
    position = 0;
  }
  const records: FiredRecord[] = [];
  let scanned = 0;
  while (position < snapshot && records.length < q.limit && scanned < MAX_SCAN) {
    const end = Math.min(snapshot, position + SCAN_CHUNK, position + (MAX_SCAN - scanned)) - 1;
    const rows = await store.range(position, end);
    for (const r of rows) {
      position++;
      scanned++;
      const t = Date.parse(r.firedAt);
      if (q.since !== null && t < q.since) continue;
      if (q.until !== null && t >= q.until) continue;
      if (q.symbol !== null && !r.symbols.includes(q.symbol)) continue;
      if (q.watchId !== null && r.watchId !== q.watchId) continue;
      if (q.kind !== null && r.kind !== q.kind) continue;
      records.push(r);
      if (records.length >= q.limit) break;
    }
  }
  return { records, nextCursor: position < snapshot ? encodeCursor(position, snapshot) : null };
}
