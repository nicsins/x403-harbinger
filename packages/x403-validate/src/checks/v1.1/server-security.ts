/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 */
import { HEADERS } from "../../constants.js";
import type { RegisteredCheck } from "../types.js";
import { loadTestKeys } from "../../sandbox/helpers.js";
import { malleateSignatureHighS, signHp21Offline, signHp2Offline } from "../../grant/crypto.js";

const RATE_MS = 500;
let lastFetch = 0;

async function politeFetch(
  ctx: { fetchLive?: (path: string, init?: RequestInit) => Promise<Response> },
  path: string,
  init?: RequestInit,
) {
  const now = Date.now();
  const wait = Math.max(0, RATE_MS - (now - lastFetch));
  if (wait) await new Promise((r) => setTimeout(r, wait));
  lastFetch = Date.now();
  if (!ctx.fetchLive) throw new Error("no live fetch");
  const headers = new Headers(init?.headers);
  if (!headers.has("accept")) headers.set("accept", "application/vnd.x403.harbinger+json");
  return ctx.fetchLive(path, { ...init, headers });
}

function skipLive(ctx: { mode: string }) {
  return ctx.mode !== "server";
}

function replaceGrantSignature(grant: string, newSig: string): string {
  const lastDot = grant.lastIndexOf(".");
  if (lastDot < 0) return grant;
  const sigWire = newSig.startsWith("0x") ? newSig : `0x${newSig}`;
  return `${grant.slice(0, lastDot + 1)}${sigWire}`;
}

export const serverSecurityChecks: RegisteredCheck[] = [
  {
    id: "server.grant.malleable-sig-once",
    specSection: "§5.4",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-5-4-signature-canonical"],
    run: async (ctx) => {
      if (skipLive(ctx)) {
        return {
          id: "server.grant.malleable-sig-once",
          specSection: "§5.4",
          level: "MUST",
          status: "n/a",
          run: "live",
          evidence: { summary: "live-only" },
        };
      }
      const keys = loadTestKeys();
      const tx = "0x" + "f3".repeat(32);
      const ts = Math.floor(Date.now() / 1000);
      const grant = signHp21Offline(keys.privateKey, tx, "/v1/stream", "w_btc_10_1h", ts);
      const sig = grant.split(".").pop()!;
      const mal = malleateSignatureHighS(sig.startsWith("0x") ? sig : `0x${sig}`);
      if (!mal) {
        return {
          id: "server.grant.malleable-sig-once",
          specSection: "§5.4",
          level: "MUST",
          status: "skip",
          run: "live",
          evidence: { summary: "could not malleate fixture signature" },
        };
      }
      const malleated = replaceGrantSignature(grant, mal);
      const baseHdrs = {
        [HEADERS.watch]: "w_btc_10_1h",
        [HEADERS.grant]: grant,
      };
      const r1 = await politeFetch(ctx, "/v1/stream", { headers: baseHdrs });
      const r1Forbidden = r1.headers.get(HEADERS.forbidden) ?? "";
      if (r1.status !== 202 && r1.status !== 200) {
        return {
          id: "server.grant.malleable-sig-once",
          specSection: "§5.4",
          level: "MUST",
          status: "skip",
          run: "live",
          evidence: {
            summary: `unpaid live: nonce replay needs on-chain payment (use sandbox.grant.malleable-sig-once); first ${r1.status} ${r1Forbidden}`,
          },
        };
      }
      const r2 = await politeFetch(ctx, "/v1/stream", {
        headers: { ...baseHdrs, [HEADERS.grant]: malleated },
      });
      const forbidden = r2.headers.get(HEADERS.forbidden);
      const ok = r2.status === 403 && forbidden === "grant-replayed";
      return {
        id: "server.grant.malleable-sig-once",
        specSection: "§5.4",
        level: "MUST",
        status: ok ? "pass" : "fail",
        run: "live",
        evidence: { summary: `malleable second redeem ${r2.status} ${forbidden ?? ""}` },
      };
    },
  },
  {
    id: "server.crawl.grant-signature-gate",
    specSection: "§7",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-7-crawl-grant-gate"],
    run: async (ctx) => {
      if (skipLive(ctx)) {
        return {
          id: "server.crawl.grant-signature-gate",
          specSection: "§7",
          level: "MUST",
          status: "n/a",
          run: "live",
          evidence: { summary: "live-only" },
        };
      }
      const keys = loadTestKeys();
      const tx = "0x" + "f4".repeat(32);
      const ts = Math.floor(Date.now() / 1000);
      const bad = signHp2Offline(keys.privateKey, tx, "/v1/patrol", ts);
      const crawl = { [HEADERS.crawl]: "1" };
      const noGrant = await politeFetch(ctx, "/v1/watches", { headers: crawl });
      const badSig = await politeFetch(ctx, "/v1/watches", {
        headers: { ...crawl, [HEADERS.grant]: bad, [HEADERS.watch]: "w_btc_10_1h" },
      });
      const ok = noGrant.status === 403 && badSig.status === 403;
      return {
        id: "server.crawl.grant-signature-gate",
        specSection: "§7",
        level: "MUST",
        status: ok ? "pass" : "fail",
        run: "live",
        evidence: { summary: `crawl gate ${noGrant.status}/${badSig.status}` },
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
      if (skipLive(ctx)) {
        return {
          id: "server.cache.grant-no-store",
          specSection: "§7",
          level: "MUST",
          status: "n/a",
          run: "live",
          evidence: { summary: "live-only" },
        };
      }
      const challenge = await politeFetch(ctx, "/v1/stream", { headers: { [HEADERS.watch]: "w_btc_10_1h" } });
      const c = (challenge.headers.get("cache-control") ?? "").toLowerCase();
      const ok = challenge.status === 403 && c.includes("no-store");
      return {
        id: "server.cache.grant-no-store",
        specSection: "§7",
        level: "MUST",
        status: ok ? "pass" : "fail",
        run: "live",
        evidence: { summary: `403 cache-control ${challenge.headers.get("cache-control") ?? "missing"}` },
      };
    },
  },
];