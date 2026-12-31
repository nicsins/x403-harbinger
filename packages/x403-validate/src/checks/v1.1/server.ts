/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 */
import { HEADERS, USDC_BASE, NETWORK } from "../../constants.js";
import { WIRE_PROTOCOL } from "../../version.js";
import type { RegisteredCheck } from "../types.js";

const RATE_MS = 500;

/** fetchLive implementations may set this to opt out of CLI pacing (hosted sandbox, F7). */
export const SKIP_POLITE_DELAY = Symbol.for("x403.validate.skipPoliteDelay");

async function politeFetch(
  ctx: { fetchLive?: (path: string, init?: RequestInit) => Promise<Response> },
  path: string,
  init?: RequestInit,
) {
  if (!ctx.fetchLive) throw new Error("no live fetch");
  // Per-call delay with no shared module state, so concurrent runs never pace each other.
  if (!(ctx.fetchLive as unknown as Record<symbol, unknown>)[SKIP_POLITE_DELAY]) {
    await new Promise((r) => setTimeout(r, RATE_MS));
  }
  const headers = new Headers(init?.headers);
  if (!headers.has("accept")) headers.set("accept", "application/vnd.x403.harbinger+json");
  return ctx.fetchLive(path, { ...init, headers });
}

function skipLive(ctx: { mode: string }): boolean {
  return ctx.mode !== "server";
}

export const serverChecks: RegisteredCheck[] = [
  {
    id: "server.discovery.shape",
    specSection: "§8",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-8-discovery-media"],
    run: async (ctx) => {
      if (skipLive(ctx)) {
        return {
          id: "server.discovery.shape",
          specSection: "§8",
          level: "MUST",
          status: "n/a",
          run: "live",
          evidence: { summary: "live-only; run server mode" },
        };
      }
      const r = await politeFetch(ctx, "/.well-known/harbinger");
      const ct = r.headers.get("content-type") ?? "";
      const body = (await r.json()) as Record<string, unknown>;
      const ok =
        r.ok &&
        ct.includes("json") &&
        body.protocol === WIRE_PROTOCOL &&
        typeof body.payTo === "string" &&
        body.asset === "USDC";
      return {
        id: "server.discovery.shape",
        specSection: "§8",
        level: "MUST",
        status: ok ? "pass" : "fail",
        run: "live",
        evidence: {
          summary: `discovery ${r.status}`,
          response: JSON.stringify({ protocol: body.protocol, payTo: body.payTo }).slice(0, 200),
        },
      };
    },
  },
  {
    id: "server.discovery.payto-consistency",
    specSection: "§4",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-4-payto-discovery", "spec-4-new-payto", "spec-4-payto-compare"],
    run: async (ctx) => {
      if (skipLive(ctx)) {
        return {
          id: "server.discovery.payto-consistency",
          specSection: "§4",
          level: "MUST",
          status: "n/a",
          run: "live",
          evidence: { summary: "live-only" },
        };
      }
      const disc = await politeFetch(ctx, "/.well-known/harbinger");
      const d = (await disc.json()) as { payTo?: string; grant?: { payTo?: string; usdc?: string } };
      const ch = await politeFetch(ctx, "/v1/stream", {
        headers: { [HEADERS.watch]: "w_btc_10_1h" },
      });
      const c = (await ch.json()) as { payTo?: string };
      const ok =
        d.payTo &&
        c.payTo &&
        d.payTo.toLowerCase() === c.payTo.toLowerCase() &&
        d.grant?.usdc?.toLowerCase() === USDC_BASE.toLowerCase();
      return {
        id: "server.discovery.payto-consistency",
        specSection: "§4",
        level: "MUST",
        status: ch.status === 403 && ok ? "pass" : "fail",
        run: "live",
        reasonCode: ok ? undefined : "payto-mismatch",
        evidence: { summary: `disc ${d.payTo} chal ${c.payTo}` },
      };
    },
  },
  {
    id: "server.discovery.x403-alias-link",
    specSection: "§8",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-8-alias-link"],
    run: async (ctx) => {
      if (skipLive(ctx)) {
        return {
          id: "server.discovery.x403-alias-link",
          specSection: "§8",
          level: "MUST",
          status: "n/a",
          run: "live",
          evidence: { summary: "live-only" },
        };
      }
      const r = await politeFetch(ctx, "/.well-known/x403.json");
      const link = r.headers.get("link") ?? r.headers.get("Link") ?? "";
      const ok =
        r.ok &&
        /rel="canonical"/i.test(link) &&
        (link.includes("/.well-known/harbinger") || link.includes("harbinger"));
      return {
        id: "server.discovery.x403-alias-link",
        specSection: "§8",
        level: "MUST",
        status: ok ? "pass" : "fail",
        run: "live",
        evidence: { summary: `link: ${link.slice(0, 120)}` },
      };
    },
  },
  {
    id: "server.challenge.403-grant-required",
    specSection: "§3",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-6-challenge-403", "errors-403-grant-required"],
    run: async (ctx) => {
      if (skipLive(ctx)) {
        return {
          id: "server.challenge.403-grant-required",
          specSection: "§3",
          level: "MUST",
          status: "n/a",
          run: "live",
          evidence: { summary: "live-only" },
        };
      }
      const r = await politeFetch(ctx, "/v1/stream", {
        headers: { [HEADERS.watch]: "w_btc_10_1h" },
      } as unknown as RequestInit);
      const forbidden = r.headers.get(HEADERS.forbidden);
      return {
        id: "server.challenge.403-grant-required",
        specSection: "§3",
        level: "MUST",
        status: r.status === 403 && forbidden === "grant-required" ? "pass" : "fail",
        run: "live",
        reasonCode: r.status === 403 ? undefined : "wrong-status",
        evidence: { summary: `${r.status} ${forbidden}` },
      };
    },
  },
  {
    id: "server.discovery.hp21-preferred",
    specSection: "§8",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["hp21-discovery-preferred"],
    run: async (ctx) => {
      if (skipLive(ctx)) {
        return {
          id: "server.discovery.hp21-preferred",
          specSection: "§8",
          level: "MUST",
          status: "n/a",
          run: "live",
          evidence: { summary: "live-only" },
        };
      }
      const r = await politeFetch(ctx, "/.well-known/harbinger");
      const body = (await r.json()) as { grant?: { preferred?: string; hp21?: { scheme?: string } } };
      const ok =
        r.ok && body.grant?.preferred === "hp2.1" && body.grant?.hp21?.scheme === "hp2.1";
      return {
        id: "server.discovery.hp21-preferred",
        specSection: "§8",
        level: "MUST",
        status: ok ? "pass" : "fail",
        run: "live",
        evidence: { summary: `preferred=${body.grant?.preferred}` },
      };
    },
  },
  {
    id: "server.challenge.stream-shape",
    specSection: "§6",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["hp21-challenge-stream", "spec-6-challenge-delivery"],
    run: async (ctx) => {
      if (skipLive(ctx)) {
        return {
          id: "server.challenge.stream-shape",
          specSection: "§6",
          level: "MUST",
          status: "n/a",
          run: "live",
          evidence: { summary: "live-only" },
        };
      }
      const r = await politeFetch(ctx, "/v1/stream", {
        headers: { [HEADERS.watch]: "w_btc_10_1h" },
      } as unknown as RequestInit);
      const body = (await r.json()) as {
        grant?: { preferred?: string; hp21?: unknown };
        delivery?: string[];
      };
      const deliveryHdr = r.headers.get(HEADERS.delivery) ?? "";
      const ok =
        r.status === 403 &&
        Array.isArray(body.delivery) &&
        body.delivery.length > 0 &&
        deliveryHdr.length > 0 &&
        body.grant?.preferred === "hp2.1" &&
        body.grant?.hp21 != null;
      return {
        id: "server.challenge.stream-shape",
        specSection: "§6",
        level: "MUST",
        status: ok ? "pass" : "fail",
        run: "live",
        evidence: { summary: `delivery=${deliveryHdr} preferred=${body.grant?.preferred}` },
      };
    },
  },
  {
    id: "server.headers.version",
    specSection: "§7",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-1-version-header", "spec-7-header-version"],
    run: async (ctx) => {
      if (skipLive(ctx)) {
        return {
          id: "server.headers.version",
          specSection: "§7",
          level: "MUST",
          status: "n/a",
          run: "live",
          evidence: { summary: "live-only" },
        };
      }
      const r = await politeFetch(ctx, "/v1/stream", {
        headers: { [HEADERS.watch]: "w_btc_10_1h" },
      } as unknown as RequestInit);
      const v = r.headers.get(HEADERS.version);
      return {
        id: "server.headers.version",
        specSection: "§7",
        level: "MUST",
        status: v === WIRE_PROTOCOL ? "pass" : "fail",
        run: "live",
        evidence: { summary: v ?? "missing" },
      };
    },
  },
  {
    id: "server.no-402",
    specSection: "§3",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-3-no-402"],
    run: async (ctx) => {
      if (skipLive(ctx)) {
        return {
          id: "server.no-402",
          specSection: "§3",
          level: "MUST",
          status: "n/a",
          run: "live",
          evidence: { summary: "live-only" },
        };
      }
      const r = await politeFetch(ctx, "/v1/stream", {
        headers: { [HEADERS.watch]: "w_btc_10_1h" },
      } as unknown as RequestInit);
      return {
        id: "server.no-402",
        specSection: "§3",
        level: "MUST",
        status: r.status !== 402 ? "pass" : "fail",
        run: "live",
        evidence: { summary: `status ${r.status}` },
      };
    },
  },
  {
    id: "server.malformed-grant",
    specSection: "§5",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["errors-403-grant-required"],
    run: async (ctx) => {
      if (skipLive(ctx)) {
        return {
          id: "server.malformed-grant",
          specSection: "§5",
          level: "MUST",
          status: "n/a",
          run: "live",
          evidence: { summary: "live-only unpaid rejection" },
        };
      }
      const r = await politeFetch(ctx, "/v1/stream", {
        headers: {
          [HEADERS.watch]: "w_btc_10_1h",
          [HEADERS.grant]: "hp2.not-a-tx",
        },
      } as unknown as RequestInit);
      return {
        id: "server.malformed-grant",
        specSection: "§5",
        level: "MUST",
        status: r.status === 403 ? "pass" : "fail",
        run: "live",
        evidence: { summary: `malformed -> ${r.status}` },
      };
    },
  },
  {
    id: "server.citation",
    specSection: "SPEC",
    level: "SHOULD",
    specVersions: ["1.1"],
    covers: [],
    run: async (ctx) => {
      if (skipLive(ctx)) {
        return {
          id: "server.citation",
          specSection: "SPEC",
          level: "SHOULD",
          status: "n/a",
          run: "live",
          evidence: { summary: "manual citation check" },
        };
      }
      const r = await politeFetch(ctx, "/.well-known/harbinger");
      const b = (await r.json()) as { document?: string; designation?: string };
      const ok = b.document === "X403-HP-2" && b.designation === "x403-HARBINGER";
      return {
        id: "server.citation",
        specSection: "SPEC",
        level: "SHOULD",
        status: ok ? "pass" : "fail",
        run: "live",
        evidence: { summary: JSON.stringify(b) },
      };
    },
  },
  {
    id: "server.network.asset",
    specSection: "§4",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-12-payto-verify"],
    run: async (ctx) => {
      if (skipLive(ctx)) {
        return {
          id: "server.network.asset",
          specSection: "§4",
          level: "MUST",
          status: "n/a",
          run: "live",
          evidence: { summary: "live-only" },
        };
      }
      const r = await politeFetch(ctx, "/.well-known/harbinger");
      const b = (await r.json()) as { network?: string; asset?: string; grant?: { usdc?: string } };
      const ok = b.network === NETWORK || b.network === "base" || b.network === NETWORK;
      return {
        id: "server.network.asset",
        specSection: "§4",
        level: "MUST",
        status: ok && b.asset === "USDC" ? "pass" : "fail",
        run: "live",
        evidence: { summary: `${b.network} ${b.asset}` },
      };
    },
  },
];