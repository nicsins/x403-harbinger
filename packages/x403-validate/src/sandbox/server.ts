/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 */
import { createServer, type Server } from "node:http";
import { createHmac, randomBytes } from "node:crypto";
import { USDC_BASE, NETWORK, HEADERS, HOUR_MS } from "../constants.js";
import { WIRE_PROTOCOL } from "../version.js";
import type { GrantWatch } from "../grant/hp2.js";
import { createClock, type Clock } from "./clock.js";
import { createMemoryGrantStore } from "./store.js";
import {
  createMockPaymentVerifier,
  mockPaymentForWatch,
  type PaymentVerifier,
} from "./payment-verifier.js";
import { checkGrantSandbox, type MutantDefects } from "./grant-gate.js";
import { sandboxGrantAdvert } from "./grant-advert.js";

export type SandboxWatch = GrantWatch & {
  id: string;
  name: string;
  advantageMs: number;
  windowMs: number;
};

export type SandboxOptions = {
  port?: number;
  payTo?: string;
  legacyPayTos?: string[];
  clock?: Clock;
  payments?: Map<string, import("./payment-verifier.js").MockPayment>;
  paymentVerifier?: PaymentVerifier;
  defects?: MutantDefects;
  mutantId?: string;
  /** Fast session watch for expiry tests (ms). */
  testWindowMs?: number;
};

const DEFAULT_WATCHES: SandboxWatch[] = [
  {
    id: "w_test_fast",
    name: "Fast test watch",
    advantageMs: 100,
    windowMs: 3_000,
    priceUsdc: 0.02,
    billing: "per-ping",
  },
  {
    id: "w_test_session",
    name: "Session cap watch",
    advantageMs: 50,
    windowMs: 1_000,
    priceUsdc: 0.02,
    billing: "session",
  },
  {
    id: "w_btc_10_1h",
    name: "Patrol default watch",
    advantageMs: 100,
    windowMs: 3_000,
    priceUsdc: 0.02,
    billing: "per-ping",
  },
];

export type SandboxRequestLogEntry = {
  method: string;
  path: string;
  grant: string | null;
  watch: string | null;
};

export type SandboxHandle = {
  origin: string;
  port: number;
  clock: Clock;
  server: Server;
  watches: SandboxWatch[];
  payTo: string;
  defects: MutantDefects;
  requestLog: SandboxRequestLogEntry[];
  clearRequestLog: () => void;
  payerForTx: (txHash: string) => string | null;
  registerPayment: (tx: string, payer: string, priceUsdc: number) => void;
  getBinding: (txHash: string) => Promise<import("./store.js").GrantBinding | null>;
  close: () => Promise<void>;
};

export async function startSandbox(opts: SandboxOptions = {}): Promise<SandboxHandle> {
  const clock = opts.clock ?? createClock(1_700_000_000_000);
  const defects = opts.defects ?? {};

  function json(
    data: unknown,
    status = 200,
    extraHeaders: Record<string, string> = {},
    grantGated = false,
  ): Response {
    const cache =
      defects.omitNoStoreCache && grantGated
        ? "public, max-age=60"
        : status === 403 || grantGated
          ? "no-store"
          : undefined;
    return new Response(JSON.stringify(data), {
      status,
      headers: {
        "content-type": "application/vnd.x403.harbinger+json",
        [HEADERS.version]: WIRE_PROTOCOL,
        "access-control-allow-origin": "*",
        ...(cache ? { "cache-control": cache } : {}),
        ...extraHeaders,
      },
    });
  }
  const canonicalPayTo = (opts.payTo ?? "0x000000000000000000000000000000000000dEaD").toLowerCase();
  /** Mutant defect: wrong address advertised only in discovery, not on stream/patrol challenges. */
  const discoveryPayTo = (defects.wrongPayToInDiscovery ?? canonicalPayTo).toLowerCase();
  const payments = opts.payments ?? new Map();
  const legacyPayTos = defects.ignoreLegacyPayTos ? [] : opts.legacyPayTos;
  const payer =
    opts.paymentVerifier ??
    createMockPaymentVerifier(payments, { legacyPayTos });
  const store = createMemoryGrantStore(clock);
  const watches = DEFAULT_WATCHES.map((w) =>
    opts.testWindowMs ? { ...w, windowMs: opts.testWindowMs } : w,
  );
  const monitors = new Map<
    string,
    { watchId: string; txHash: string; deadlineAt: number; fired: boolean; noMove: boolean }
  >();
  const hooks = new Map<string, { secret: string; callback: string; watchId: string }>();
  const requestLog: SandboxRequestLogEntry[] = [];

  const grantAdvert = defects.stripHp21Discovery
    ? {
        scheme: "hp2",
        form: "hp2.<BaseTxHash>.<unixSeconds>.<eip191Signature>",
        payTo: discoveryPayTo,
        usdc: USDC_BASE,
      }
    : sandboxGrantAdvert(discoveryPayTo);

  function watchById(id: string | null): SandboxWatch | null {
    return watches.find((w) => w.id === id) ?? null;
  }

  function resolveWatchId(req: Request, url: URL, bodyWatch?: string): string | null {
    const fromQuery = defects.skipWatchQueryParam ? null : url.searchParams.get("watch")?.trim();
    const fromBody = defects.hooksIgnoreBodyWatch ? null : bodyWatch?.trim();
    return req.headers.get(HEADERS.watch)?.trim() || fromQuery || fromBody || null;
  }

  function wantsSse(req: Request): boolean {
    const a = req.headers.get("accept") ?? "";
    return a.includes("text/event-stream");
  }

  function sseOnce(data: object, status = 200, extra: Record<string, string> = {}): Response {
    const payload = `event: message\ndata: ${JSON.stringify(data)}\n\n`;
    return new Response(payload, {
      status,
      headers: {
        "content-type": "text/event-stream",
        [HEADERS.version]: WIRE_PROTOCOL,
        "access-control-allow-origin": "*",
        ...extra,
      },
    });
  }

  const handler = async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    const path = url.pathname;
    requestLog.push({
      method: req.method,
      path,
      grant: req.headers.get(HEADERS.grant)?.trim() || null,
      watch: req.headers.get(HEADERS.watch)?.trim() || null,
    });

    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: { "access-control-allow-origin": "*" } });
    }

    if (path === "/.well-known/harbinger" && req.method === "GET") {
      return json({
        protocol: WIRE_PROTOCOL,
        designation: "x403-HARBINGER",
        document: "X403-HP-2",
        documentRevision: "1.1",
        payTo: discoveryPayTo,
        asset: "USDC",
        network: NETWORK,
        grant: grantAdvert,
        notify: { sse: "/v1/stream", webhook: "/v1/hooks" },
      });
    }

    if (path === "/v1/watches" && req.method === "GET") {
      if (req.headers.get(HEADERS.crawl) === "1") {
        const grantRaw = req.headers.get(HEADERS.grant);
        const crawlWatch = watches[0]!;
        if (!grantRaw?.trim()) {
          return json({ forbidden: "grant-required" }, 403, { [HEADERS.forbidden]: "grant-required" }, true);
        }
        if (defects.crawlSkipsSignature) {
          return json({ watches }, 200, {}, true);
        }
        const crawlGrant = await checkGrantSandbox(
          grantRaw,
          crawlWatch.id,
          crawlWatch,
          "/v1/watches",
          clock.now(),
          store,
          payer,
          canonicalPayTo,
          false,
          defects,
        );
        if (!crawlGrant.ok) {
          return json(
            { forbidden: crawlGrant.reason },
            crawlGrant.status,
            { [HEADERS.forbidden]: crawlGrant.reason },
            true,
          );
        }
      }
      return json({ watches });
    }

    if (path === "/v1/stream" && req.method === "GET") {
      const watchId = resolveWatchId(req, url);
      const watch = watchById(watchId);
      const grantRaw = req.headers.get(HEADERS.grant);
      let activeMonitorId = req.headers.get(HEADERS.monitor);
      const route = "/v1/stream";

      if (!grantRaw) {
        if (defects.requireWatchHeader && !req.headers.get(HEADERS.watch)?.trim()) {
          return json({ error: "watch-required" }, 400, { [HEADERS.forbidden]: "watch-required" });
        }
        if (defects.allowUnpaidAccess) {
          return json({ status: "pending", monitorId: "mutant_unpaid", pollAfter: 1 }, 202);
        }
        const w = watch ?? watches[0]!;
        const challengeHdrs: Record<string, string> = { [HEADERS.forbidden]: "grant-required" };
        if (!defects.omitChallengeHeaders) {
          challengeHdrs[HEADERS.price] = `${w.priceUsdc} USDC`;
          challengeHdrs[HEADERS.advantage] = String(w.advantageMs);
          if (!defects.omitChallengeDelivery) challengeHdrs[HEADERS.delivery] = "sse";
        }
        return json(
          {
            forbidden: "grant-required",
            watch: w.id,
            price: `${w.priceUsdc} USDC`,
            payTo: canonicalPayTo,
            asset: "USDC",
            grant: grantAdvert,
            ...(defects.omitChallengeDelivery ? {} : { delivery: ["sse"] }),
          },
          403,
          challengeHdrs,
        );
      }

      const g = await checkGrantSandbox(
        grantRaw,
        watchId,
        watch,
        route,
        clock.now(),
        store,
        payer,
        canonicalPayTo,
        false,
        defects,
      );
      if (!g.ok) {
        return json(
          { forbidden: g.reason, payTo: canonicalPayTo, asset: "USDC" },
          g.status,
          { [HEADERS.forbidden]: g.reason },
          true,
        );
      }

      const renew = req.headers.get(HEADERS.renew) === "1";
      if (renew && activeMonitorId) {
        const bind = await store.get(g.txHash);
        if (bind && bind.used >= bind.quota && !defects.renewIgnoresExhausted) {
          return json({ forbidden: "grant-exhausted" }, 403, { [HEADERS.forbidden]: "grant-exhausted" });
        }
        if (!defects.noRenewSpawn) {
          const priorId = activeMonitorId;
          const id = `mon_${randomBytes(4).toString("hex")}`;
          const nextMon = {
            watchId: watch!.id,
            txHash: g.txHash,
            deadlineAt: clock.now() + watch!.windowMs,
            fired: false,
            noMove: false,
          };
          monitors.set(id, nextMon);
          const openBody = { status: "pending" as const, monitorId: id, pollAfter: 1, renewedFrom: priorId };
          if (wantsSse(req) && !defects.sseUses202) {
            return sseOnce(openBody, 200, { [HEADERS.monitor]: id });
          }
          return json(openBody, 202, { [HEADERS.monitor]: id }, true);
        }
      }

      let mon = activeMonitorId ? monitors.get(activeMonitorId) : undefined;
      const immediateFire = req.headers.get("x-sandbox-fire") === "1";
      if (!mon) {
        const id = `mon_${randomBytes(4).toString("hex")}`;
        mon = {
          watchId: watch!.id,
          txHash: g.txHash,
          deadlineAt: clock.now() + watch!.windowMs,
          fired: false,
          noMove: false,
        };
        monitors.set(id, mon);
        activeMonitorId = id;
        if (!immediateFire) {
          const openBody = { status: "pending", monitorId: id, pollAfter: 1 };
          if (wantsSse(req) && !defects.sseUses202) {
            return sseOnce(openBody, 200, { [HEADERS.monitor]: id });
          }
          const jsonStatus = defects.jsonOpenUses200 ? 200 : 202;
          if (wantsSse(req) && defects.sseUses202) {
            return json(openBody, 202, { [HEADERS.monitor]: id }, true);
          }
          return json(openBody, jsonStatus, { [HEADERS.monitor]: id }, true);
        }
      }

      if (clock.now() >= mon.deadlineAt && !defects.neverNoMove) {
        mon.noMove = true;
        if (defects.extendBindingOnTerminalPoll && g.ok && g.txHash) {
          await store.coverUntil(g.txHash, watch!.id, clock.now() + 7 * 24 * HOUR_MS);
        }
        const body = { status: "no-move", firedAt: null, consumed: false };
        if (wantsSse(req)) return sseOnce(body, 200, { [HEADERS.correlation]: "n/a" });
        return json(body, 200, { [HEADERS.correlation]: "n/a" }, true);
      }

      if (immediateFire) {
        mon.fired = true;
        const burn = await store.redeem(g.txHash, watch!.id, clock.now(), true);
        if (!burn.ok) {
          const reason = burn.reason === "exhausted" ? "grant-exhausted" : "grant-required";
          return json({ forbidden: reason }, 403, { [HEADERS.forbidden]: reason });
        }
        const body = {
          status: "fired",
          consumed: true,
          receipt: `rcpt.${watch!.id}.test`,
          monitorId: activeMonitorId ?? undefined,
        };
        const hdrs: Record<string, string> = {
          [HEADERS.correlation]: "n/a",
          [HEADERS.advantage]: String(watch!.advantageMs),
        };
        if (!defects.omitFireReceipt) hdrs[HEADERS.receipt] = body.receipt;
        if (wantsSse(req)) return sseOnce(body, 200, hdrs);
        return json(body, 200, hdrs);
      }

      const pending = { status: "pending", monitorId: activeMonitorId, pollAfter: 1 };
      if (wantsSse(req)) return sseOnce(pending, 200, { [HEADERS.monitor]: activeMonitorId! });
      return json(pending, 202, { [HEADERS.monitor]: activeMonitorId! }, true);
    }

    if (path === "/v1/patrol" && req.method === "POST") {
      const watchId = resolveWatchId(req, url) ?? "w_btc_10_1h";
      const watch = watchById(watchId);
      const grantRaw = req.headers.get(HEADERS.grant);
      const route = "/v1/patrol";
      const g = await checkGrantSandbox(
        grantRaw,
        watchId,
        watch,
        route,
        clock.now(),
        store,
        payer,
        canonicalPayTo,
        !defects.patrolSkipsConsume,
        defects,
      );
      if (!g.ok) {
        return json(
          { forbidden: g.reason, payTo: canonicalPayTo, asset: "USDC" },
          g.status,
          { [HEADERS.forbidden]: g.reason },
        );
      }
      return json({ status: "patrolled", consumed: !defects.patrolSkipsConsume, watchId: watch!.id }, 200, {
        [HEADERS.receipt]: `patrol.${watch!.id}`,
      });
    }

    if (path === "/v1/hooks" && req.method === "GET") {
      const watchId = resolveWatchId(req, url);
      if (!watchId) return json({ error: "watch-required" }, 400);
      return json({ hooks: [...hooks.keys()], watchId }, 200);
    }

    if (path === "/v1/hooks" && req.method === "POST") {
      const bodyJson = await req
        .clone()
        .json()
        .catch(() => ({})) as { callbackUrl?: string; watchId?: string };
      const watchId = resolveWatchId(req, url, bodyJson.watchId);
      const watch = watchById(watchId);
      const grantRaw = req.headers.get(HEADERS.grant);
      const route = "/v1/hooks";
      const g = await checkGrantSandbox(
        grantRaw,
        watchId,
        watch,
        route,
        clock.now(),
        store,
        payer,
        canonicalPayTo,
        false,
        defects,
      );
      if (!g.ok) {
        return json({ forbidden: g.reason }, g.status, { [HEADERS.forbidden]: g.reason });
      }
      const secret = randomBytes(32).toString("hex");
      const hookId = `hook_${randomBytes(4).toString("hex")}`;
      hooks.set(hookId, { secret, callback: bodyJson.callbackUrl ?? "", watchId: watch!.id });
      if (req.headers.get("x-sandbox-hook-fire") === "1" && !defects.hooksSkipConsume) {
        const burn = await store.redeem(g.txHash, watch!.id, clock.now(), true);
        if (!burn.ok) {
          const reason = burn.reason === "exhausted" ? "grant-exhausted" : "grant-required";
          return json({ forbidden: reason }, burn.reason === "exhausted" ? 403 : 403, {
            [HEADERS.forbidden]: reason,
          });
        }
      }
      return json({ hookId, hookSecret: secret, route: "/v1/hooks" }, 200);
    }

    if (path === "/.well-known/x403.json" && req.method === "GET") {
      const aliasHeaders: Record<string, string> = { "content-type": "application/json" };
      if (!defects.omitDiscoveryAlias) {
        aliasHeaders.link = '</.well-known/harbinger>; rel="canonical"';
      }
      return new Response(JSON.stringify({ alias: true }), { status: 200, headers: aliasHeaders });
    }

    if (path === "/v1/internal/no-route-grant" && req.method === "GET") {
      const grantRaw = req.headers.get(HEADERS.grant);
      const watch = watches[0]!;
      const g = await checkGrantSandbox(
        grantRaw,
        watch.id,
        watch,
        "",
        clock.now(),
        store,
        payer,
        canonicalPayTo,
        false,
        defects,
      );
      if (!g.ok) {
        return json({ forbidden: g.reason }, g.status, { [HEADERS.forbidden]: g.reason });
      }
      return json({ ok: true }, 200);
    }

    if (path === "/v1/hooks/test-deliver" && req.method === "POST") {
      const hookId = url.searchParams.get("hookId") ?? "";
      const hook = hooks.get(hookId);
      if (!hook) return json({ error: "no hook" }, 404);
      const payload = JSON.stringify({ status: "fired", test: true });
      const mac = createHmac("sha256", hook.secret).update(payload).digest("hex");
      const sig = defects.badWebhookHmac ? `sha256=${"00".repeat(32)}` : `sha256=${mac}`;
      return json({ payload, signature: sig, deliveryId: hookId }, 200, { [HEADERS.signature]: sig });
    }

    return json({ error: "not-found" }, 404);
  };

  const server = createServer(async (nodeReq, nodeRes) => {
    const chunks: Buffer[] = [];
    for await (const c of nodeReq) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    const req = new Request(`http://127.0.0.1${nodeReq.url}`, {
      method: nodeReq.method,
      headers: nodeReq.headers as HeadersInit,
      body: nodeReq.method === "GET" || nodeReq.method === "HEAD" ? undefined : body,
    });
    const res = await handler(req);
    nodeRes.writeHead(res.status, Object.fromEntries(res.headers.entries()));
    nodeRes.end(Buffer.from(await res.arrayBuffer()));
  });

  await new Promise<void>((resolve) => server.listen(opts.port ?? 0, "127.0.0.1", resolve));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : opts.port ?? 0;

  return {
    origin: `http://127.0.0.1:${port}`,
    port,
    clock,
    server,
    watches,
    payTo: canonicalPayTo,
    defects,
    requestLog,
    clearRequestLog() {
      requestLog.length = 0;
    },
    payerForTx(txHash: string) {
      return payments.get(txHash.toLowerCase())?.payer.toLowerCase() ?? null;
    },
    registerPayment(tx, payerAddr, priceUsdc) {
      payments.set(tx.toLowerCase(), mockPaymentForWatch(tx, payerAddr, canonicalPayTo, priceUsdc));
    },
    getBinding: (txHash) => store.get(txHash),
    close: () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}