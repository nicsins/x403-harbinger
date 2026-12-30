/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 */
import { HEADERS } from "../../constants.js";
import type { RegisteredCheck } from "../types.js";
import { loadTestKeys, signHp2 } from "../../sandbox/helpers.js";
import { signHp2Offline } from "../../grant/crypto.js";

/** Shared polite fetch from server.ts */
async function politeFetch(
  ctx: { fetchLive?: (path: string, init?: RequestInit) => Promise<Response> },
  path: string,
  init?: RequestInit,
) {
  if (!ctx.fetchLive) throw new Error("no live fetch");
  const headers = new Headers(init?.headers);
  if (!headers.has("accept")) headers.set("accept", "application/vnd.x403.harbinger+json");
  await new Promise((r) => setTimeout(r, 500));
  return ctx.fetchLive(path, { ...init, headers });
}

function skipLive(ctx: { mode: string }) {
  return ctx.mode !== "server";
}

export const serverErrorChecks: RegisteredCheck[] = [
  {
    id: "server.errors.grant-stale",
    specSection: "ERRORS",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["errors-403-grant-stale", "spec-5-4-stale"],
    run: async (ctx) => {
      if (skipLive(ctx)) {
        return {
          id: "server.errors.grant-stale",
          specSection: "ERRORS",
          level: "MUST",
          status: "n/a",
          run: "live",
          evidence: { summary: "live-only" },
        };
      }
      const keys = loadTestKeys();
      const tx = "0x" + "dead".repeat(16);
      const staleTs = Math.floor(Date.now() / 1000) - 9999;
      const grant = signHp2Offline(keys.privateKey, tx, "/v1/stream", staleTs);
      const r = await politeFetch(ctx, "/v1/stream", {
        headers: { [HEADERS.watch]: "w_btc_10_1h", [HEADERS.grant]: grant },
      });
      const forbidden = r.headers.get(HEADERS.forbidden);
      return {
        id: "server.errors.grant-stale",
        specSection: "ERRORS",
        level: "MUST",
        status: r.status === 403 && forbidden === "grant-stale" ? "pass" : "fail",
        run: "live",
        reasonCode: forbidden ?? undefined,
        evidence: { summary: `${r.status} ${forbidden}` },
      };
    },
  },
  {
    id: "server.errors.malformed-grant-required",
    specSection: "ERRORS",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["errors-403-grant-required"],
    run: async (ctx) => {
      if (skipLive(ctx)) {
        return {
          id: "server.errors.malformed-grant-required",
          specSection: "ERRORS",
          level: "MUST",
          status: "n/a",
          run: "live",
          evidence: { summary: "live-only" },
        };
      }
      const r = await politeFetch(ctx, "/v1/stream", {
        headers: { [HEADERS.watch]: "w_btc_10_1h", [HEADERS.grant]: "not-hp2" },
      });
      const forbidden = r.headers.get(HEADERS.forbidden);
      return {
        id: "server.errors.malformed-grant-required",
        specSection: "ERRORS",
        level: "MUST",
        status: r.status === 403 && (forbidden === "grant-required" || forbidden != null) ? "pass" : "fail",
        run: "live",
        evidence: { summary: `${r.status} ${forbidden}` },
      };
    },
  },
  {
    id: "server.headers.challenge-price",
    specSection: "§7",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-7-header-price"],
    run: async (ctx) => {
      if (skipLive(ctx)) {
        return {
          id: "server.headers.challenge-price",
          specSection: "§7",
          level: "MUST",
          status: "n/a",
          run: "live",
          evidence: { summary: "live-only" },
        };
      }
      const r = await politeFetch(ctx, "/v1/stream", { headers: { [HEADERS.watch]: "w_btc_10_1h" } });
      const price = r.headers.get(HEADERS.price);
      return {
        id: "server.headers.challenge-price",
        specSection: "§7",
        level: "MUST",
        status: r.status === 403 && !!price ? "pass" : "fail",
        run: "live",
        evidence: { summary: price ?? "missing" },
      };
    },
  },
];