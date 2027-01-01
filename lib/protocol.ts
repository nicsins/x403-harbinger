import { WATCH_BOOK } from "@/lib/agency";
import { TREASURY_ADDRESS } from "./treasury";
import { PAID_NOTIFY_PAUSED_REASON, paidAgentmailLive, paidHooksLive, paidStreamLive } from "./paid-notify";
export { PAID_NOTIFY_PAUSED_REASON, paidAgentmailLive, paidHooksLive, paidStreamLive };

import {
  isValidGrant as _isValidGrant,
  checkGrant,
  checkSelfTestGrant,
  parseTxGrant,
  allowDemoGrant,
  verifyBaseUsdcGrant,
  MIN_GRANT_USDC,
  USDC_BASE,
  GRANT_POLICY,
  grantAdvert,
  type GrantOpts,
  type IsValidGrantOpts,
  type GrantCheck,
  type CheckGrantOpts,
} from "@/lib/grant";

export async function isValidGrant(
  raw: string | null | undefined,
  opts?: IsValidGrantOpts,
): Promise<boolean> {
  return _isValidGrant(raw, opts);
}
export { parseTxGrant, allowDemoGrant, verifyBaseUsdcGrant, MIN_GRANT_USDC, USDC_BASE, GRANT_POLICY, grantAdvert };
export type { GrantOpts, IsValidGrantOpts, GrantCheck };

export const PROTOCOL = "x403-HARBINGER/1.0";
export const DESIGNATION = "x403-HARBINGER";
export const DOCUMENT = "X403-HP-2";
export const URN = "urn:x403:harbinger:1.0";
export const MEDIA = "application/vnd.x403.harbinger+json";
export const DEMO_GRANT = "hp1.demo";
export const ASSET = "USDC";
export const NETWORK = "eip155:8453";
export const NETWORK_NAME = "base";
/** Only payTo ever advertised; env TREASURY_ADDRESS (default owner wallet). */
export const PAY_TO = TREASURY_ADDRESS;

export const H = {
  version: "X-Harbinger-Version",
  forbidden: "X-Harbinger-Forbidden",
  grant: "X-Harbinger-Grant",
  receipt: "X-Harbinger-Receipt",
  watch: "X-Harbinger-Watch",
  event: "X-Harbinger-Event",
  correlation: "X-Harbinger-Correlation",
  advantage: "X-Harbinger-Advantage-Window",
  crawl: "X-Harbinger-Crawl",
  price: "X-Harbinger-Price",
  delivery: "X-Harbinger-Delivery",
  monitor: "X-Harbinger-Monitor",
  renew: "X-Harbinger-Renew",
  signature: "X-Harbinger-Signature",
} as const;

export type DeliveryRail = "sse" | "webhook" | "agentmail";

export type Watch = {
  id: string;
  name: string;
  thesis: string;
  logic: "all" | "any";
  windowMs: number;
  advantageMs: number;
  priceUsdc: number;
  billing: "per-ping" | "session";
  conditions: { id: string; event: string; label: string; source: "market" | "agentmail" | "crawl" }[];
  deliveries: DeliveryRail[];
  hot?: boolean;
};

/** Delivery rails in challenges and fire bodies — only rails live on this edge. */
export function liveDeliveries(watch: Watch): DeliveryRail[] {
  return watch.deliveries.filter((d) => {
    if (d === "sse") return paidStreamLive();
    if (d === "webhook") return paidHooksLive();
    if (d === "agentmail") return paidAgentmailLive();
    return true;
  });
}

export const MAIL_WATCHES: Watch[] = [
  {
    id: "w_eth_funding",
    name: "ETH funding spike",
    thesis: "Perp funding prints above 0.08% while spot volume is quiet - lagging books still pricing last hour.",
    logic: "all",
    windowMs: 12_000,
    advantageMs: 840,
    priceUsdc: 0.08,
    billing: "per-ping",
    hot: true,
    deliveries: ["sse", "agentmail"],
    conditions: [
      { id: "c_fund", event: "perp.funding.spike", label: "Funding > 0.08%", source: "market" },
      { id: "c_spot_quiet", event: "spot.volume.quiet", label: "Spot volume lag", source: "market" },
    ],
  },
  {
    id: "w_btc_whale",
    name: "BTC whale + volume",
    thesis: "A whale transfer with confirming spot volume within 8s. The join is the edge.",
    logic: "all",
    windowMs: 8_000,
    advantageMs: 620,
    priceUsdc: 0.14,
    billing: "per-ping",
    deliveries: ["sse", "webhook", "agentmail"],
    conditions: [
      { id: "c_whale", event: "chain.whale.btc", label: "Whale transfer", source: "market" },
      { id: "c_vol", event: "spot.volume.spike", label: "Spot volume spike", source: "market" },
    ],
  },
  {
    id: "w_sec_mail",
    name: "8-K in mail AND gap",
    thesis: "An 8-K lands in the agent's inbox and the name gaps. Mail is the source. The book is the confirm.",
    logic: "all",
    windowMs: 90_000,
    advantageMs: 4_200,
    priceUsdc: 0.22,
    billing: "session",
    deliveries: ["sse", "agentmail"],
    conditions: [
      { id: "c_8k", event: "mail.received.8k", label: "8-K via AgentMail", source: "agentmail" },
      { id: "c_gap", event: "spot.gap", label: "Opening gap", source: "market" },
    ],
  },
  {
    id: "w_mail_otp",
    name: "Inbound agent mail",
    thesis: "Any authenticated message into the Harbinger inbox. Used as correlation fuel, billed per ping.",
    logic: "any",
    windowMs: 5_000,
    advantageMs: 180,
    priceUsdc: 0.02,
    billing: "per-ping",
    deliveries: ["sse", "agentmail"],
    conditions: [{ id: "c_mail", event: "mail.received", label: "AgentMail inbound", source: "agentmail" }],
  },
];

const AGENCY_WATCHES: Watch[] = WATCH_BOOK.map((w) => ({
  id: w.id,
  name: w.name,
  thesis: w.thesis,
  logic: w.logic,
  windowMs: w.windowMinutes * 60_000,
  advantageMs: w.advantageMs,
  priceUsdc: w.priceUsdc,
  billing: w.billing,
  deliveries: w.deliveries,
  hot: w.hot,
  conditions: w.legs.map((l) => ({
    id: l.id,
    event: l.event,
    label: l.label,
    source: "market" as const,
  })),
}));

export const WATCHES: Watch[] = [...AGENCY_WATCHES, ...MAIL_WATCHES];

export const SERVICES = [
  {
    id: "svc_harbinger",
    name: "Harbinger notify desk",
    host: "this-edge",
    path: "/v1/stream",
    kind: "notify",
    price: "0.02-0.22 USDC",
    note: "Grant-required event stream. 403 until grant.",
  },
  {
    id: "svc_agency",
    name: "Agency catalog",
    host: "this-edge",
    path: "/v1/agency",
    kind: "catalog",
    price: "discovery free / patrol grant-required",
    note: "Persistent watch book. Crypto, FX, equity. Correlation is the product.",
  },
  {
    id: "svc_tape",
    name: "Free tape",
    host: "this-edge",
    path: "/v1/tape",
    kind: "desk",
    price: "free last print",
    note: "Public movers. Hot coins, G10, Tesla. No grant.",
  },
  {
    id: "svc_grokzilla",
    name: "Grokzilla.shop",
    host: "grokzilla.shop",
    path: "/",
    kind: "crawler",
    price: "listed",
    note: "Listed crawler target. Pay-per-index.",
  },
  {
    id: "svc_dnp",
    name: "Dragon and Panda",
    host: "dragonandpanda.life",
    path: "/",
    kind: "network",
    price: "listed",
    note: "Creative network. The other shop window.",
  },
  {
    id: "svc_agentmail",
    name: "AgentMail rail",
    host: "this-edge",
    path: "/v1/rails/agentmail",
    kind: "rail",
    price: "paused",
    note: "AgentMail send stays paused. Do not pay for it.",
  },
];

/** Services safe to list. Stream and AgentMail are listed only while that rail is live. */
export function publicServices() {
  return SERVICES.filter((x) => {
    if (x.id === "svc_harbinger") return paidStreamLive();
    if (x.id === "svc_agentmail") return paidAgentmailLive();
    return true;
  });
}

export function notifyDiscovery() {
  const stream = paidStreamLive();
  const hooks = paidHooksLive();
  const mail = paidAgentmailLive();
  if (!stream && !hooks && !mail) {
    return {
      status: "paused" as const,
      reason: PAID_NOTIFY_PAUSED_REASON,
      note: "Paid notify is paused. Do not pay for it.",
    };
  }
  return {
    ...(stream
      ? {
          sse: "/v1/stream",
          sseNote:
            "Poll until a post-start threshold move fires one ping, or the window ends as no-move. no-move does not consume the grant. One-leg correlation is null.",
        }
      : { sse: { status: "paused" as const, reason: PAID_NOTIFY_PAUSED_REASON } }),
    ...(hooks
      ? {
          webhook: "/v1/hooks",
          webhookNote:
            "Registration does not consume. The pump POSTs one signed body when the watch fires. Retries do not double-charge. no-move does not deliver.",
        }
      : { webhook: { status: "paused" as const, reason: PAID_NOTIFY_PAUSED_REASON } }),
    agentmail: mail
      ? {
          rail: "agentmail",
          webhook: "/v1/rails/agentmail",
          note: "Durable copy for sleeping agents. Not the hot path. Not x402.",
        }
      : {
          status: "paused" as const,
          reason: PAID_NOTIFY_PAUSED_REASON,
          note: "AgentMail send stays paused.",
        },
  };
}

export function watchById(id: string | null | undefined): Watch {
  return WATCHES.find((w) => w.id === id) ?? WATCHES[0]!;
}

/** Strict lookup: null when missing or unknown (no default watch). */
export function findWatch(id: string | null | undefined): Watch | null {
  if (!id) return null;
  return WATCHES.find((w) => w.id === id.trim()) ?? null;
}

export type GrantGate =
  | { ok: true; watch: Watch; check: Extract<GrantCheck, { ok: true }> }
  | { ok: false; response: Response };

/**
 * Watch-bound grant gate for stream / hooks / patrol / agentmail send.
 * No or invalid grant -> 403 challenge (for the named watch, or the default
 * watch when none/unknown, as before). Valid-form grant + missing/unknown watch -> 400.
 */
export function gateSelfTest(grantKey: string, watchIdRaw: string | null | undefined): GrantGate {
  const watch = findWatch(watchIdRaw);
  const check = checkSelfTestGrant(grantKey, watchIdRaw, watch);
  if (check.ok) return { ok: true, watch: watch!, check };
  return { ok: false, response: grantDeniedResponse(check, watch ?? watchById(null), watchIdRaw) };
}

export async function gateGrant(
  grant: string | null | undefined,
  watchIdRaw: string | null | undefined,
  opts: CheckGrantOpts,
): Promise<GrantGate> {
  const watch = findWatch(watchIdRaw);
  const check = await checkGrant(grant, watchIdRaw, watch, opts);
  if (check.ok) return { ok: true, watch: watch!, check };
  return { ok: false, response: grantDeniedResponse(check, watch ?? watchById(null), watchIdRaw) };
}

export function grantDeniedResponse(
  check: Extract<GrantCheck, { ok: false }>,
  watch: Watch,
  watchIdRaw?: string | null,
): Response {
  if (check.status === 403) return challengeResponse(watch, check.reason, check.binding);
  const body =
    check.status === 400
      ? {
          protocol: PROTOCOL,
          status: 400,
          error: check.reason,
          meaning:
            check.reason === "watch-required"
              ? `Send ${H.watch} with a watch id from /v1/watches.`
              : `Unknown watch id. See /v1/watches.`,
          ...(watchIdRaw ? { watch: watchIdRaw.slice(0, 64) } : {}),
        }
      : {
          protocol: PROTOCOL,
          status: 503,
          error: check.reason,
          meaning: "Grant binding store unavailable; refusing to accept tx grants without replay protection.",
        };
  return new Response(JSON.stringify(body, null, 2), {
    status: check.status,
    headers: { "content-type": MEDIA, ...corsHeaders(), [H.version]: PROTOCOL, "cache-control": "no-store" },
  });
}

export function mintReceipt(watchId: string, txRef?: string | null): string {
  const short = txRef ? `.${txRef.replace(/^0x/i, "").slice(0, 8)}` : "";
  return `rcpt.${watchId}${short}.${Math.random().toString(16).slice(2, 10)}`;
}

export function corsHeaders() {
  const expose = Object.values(H).join(", ");
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-headers": `${expose}, content-type, authorization, x-harbinger-test-user`,
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-expose-headers": expose,
  };
}

export function wellKnown(origin: string) {
  return {
    protocol: PROTOCOL,
    name: "Harbinger",
    designation: DESIGNATION,
    document: DOCUMENT,
    urn: URN,
    status: 403,
    meaning: "Forbidden until grant",
    media_type: MEDIA,
    published: "2026-09-02",
    editors: ["nicsins"],
    asset: ASSET,
    network: NETWORK_NAME,
    chain: NETWORK,
    payTo: PAY_TO,
    discovery: "/.well-known/harbinger",
    index: "/v1/index",
    watches: "/v1/watches",
    agency: "/v1/agency",
    patrol: "/v1/patrol",
    tape: "/v1/tape",
    desk: "/desk",
    llms: "/llms.txt",
    brand: "/brand/MARK.md",
    avatar: "/brand/harbinger-avatar.jpg",
    context: "/v1/context",
    catalog: "/v1/catalog/cards",
    notify: notifyDiscovery(),
    headers: H,
    grant: grantAdvert(H.grant),
    spec: `${origin}/spec`,
    citation:
      'nicsins, "Harbinger: Agent Grant and Notification Protocol", X403-HP-2 (v1.1), x403-HARBINGER/1.0, December 2026.',
  };
}

export function challengeResponse(
  watch: Watch,
  forbidden: string = "grant-required",
  binding?: { watchId: string; quota: number; used: number; expiresAt: number },
): Response {
  const event = watch.conditions.map((c) => c.event).join(watch.logic === "all" ? " AND " : " OR ");
  const body = {
    protocol: PROTOCOL,
    document: DOCUMENT,
    urn: URN,
    status: 403,
    forbidden,
    meaning: "Forbidden from this event stream until a Harbinger grant is presented.",
    ...(binding
      ? {
          grantBinding: {
            watchId: binding.watchId,
            used: binding.used,
            quota: binding.quota,
            expiresAt: new Date(binding.expiresAt).toISOString(),
          },
        }
      : {}),
    watch: watch.id,
    event,
    price: `${watch.priceUsdc} ${ASSET}`,
    billing: watch.billing,
    advantageWindow: `${watch.advantageMs}ms`,
    asset: ASSET,
    network: NETWORK,
    payTo: PAY_TO,
    grant: grantAdvert(H.grant),
    delivery: liveDeliveries(watch),
  };
  const activeDelivery = liveDeliveries(watch).join(",");
  return new Response(JSON.stringify(body, null, 2), {
    status: 403,
    headers: {
      "content-type": MEDIA,
      ...corsHeaders(),
      [H.version]: PROTOCOL,
      [H.forbidden]: forbidden,
      [H.watch]: watch.id,
      [H.event]: event,
      [H.price]: body.price,
      [H.advantage]: String(watch.advantageMs),
      [H.delivery]: activeDelivery,
      "cache-control": "no-store",
    },
  });
}

/** 503 for a paused paid-notify endpoint. No payTo, price, or grant advert. No grant is read. */
export function paidNotifyPausedResponse(rail: "stream" | "hooks" | "agentmail" = "stream"): Response {
  const meaning =
    rail === "agentmail"
      ? "AgentMail send stays paused. No grant is accepted or consumed here."
      : rail === "hooks"
        ? "Webhook registration is paused. No grant is accepted or consumed here."
        : "The paid stream is paused. No grant is accepted or consumed here.";
  const body = {
    protocol: PROTOCOL,
    status: 503,
    error: PAID_NOTIFY_PAUSED_REASON,
    rail,
    meaning,
    free: ["/v1/tape", "/v1/watches", "/v1/agency", "/v1/index", "/v1/catalog/cards", "/edge", "/desk"],
  };
  return new Response(JSON.stringify(body, null, 2), {
    status: 503,
    headers: {
      "content-type": MEDIA,
      ...corsHeaders(),
      [H.version]: PROTOCOL,
      "retry-after": "86400",
      "cache-control": "no-store",
    },
  });
}
