/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 */
import { HEADERS, HOUR_MS } from "../../constants.js";
import type { RegisteredCheck } from "../types.js";
import { shouldRunSandboxCheck, sandboxUnavailableResult } from "../applicability.js";
import { loadTestKeys, signHp2, signHp21, withSandbox } from "../../sandbox/helpers.js";
import { malleateSignatureHighS } from "../../grant/crypto.js";

function guard(ctx: Parameters<RegisteredCheck["run"]>[0], c: RegisteredCheck) {
  if (!shouldRunSandboxCheck(ctx, c)) return sandboxUnavailableResult(c, "not applicable in this context");
  return null;
}

function upperWireGrant(grant: string): string {
  return grant.replace(/^(hp2(?:\.1)?\.)(0x)([a-fA-F0-9]{64})(\.)/, (_m, p, prefix, hash, dot) => {
    return `${p}${prefix}${hash.toUpperCase()}${dot}`;
  });
}

function replaceGrantSignature(grant: string, newSig: string): string {
  const lastDot = grant.lastIndexOf(".");
  if (lastDot < 0) return grant;
  const sigWire = newSig.startsWith("0x") ? newSig : `0x${newSig}`;
  return `${grant.slice(0, lastDot + 1)}${sigWire}`;
}

export const sandboxSecurityChecks: RegisteredCheck[] = [
  {
    id: "sandbox.grant.wire-tx-lowercase",
    specSection: "§5.2",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-5-2-personal-sign"],
    applicability: { referenceSandbox: true, mutantSandbox: true, liveServer: false, staticOnly: false },
    run: async (ctx) => {
      const self = sandboxSecurityChecks[0]!;
      const skip = guard(ctx, self);
      if (skip) return skip;
      let status = 0;
      await withSandbox(ctx, async (sb) => {
        const keys = loadTestKeys();
        const tx = "0x" + "e1".repeat(32);
        sb.registerPayment(tx, keys.address, 0.02);
        const ts = Math.floor(sb.clock.now() / 1000);
        const grant = upperWireGrant(await signHp2(keys.privateKey, tx, "/v1/stream", ts));
        const r = await fetch(`${sb.origin}/v1/stream`, {
          headers: { accept: "application/json", [HEADERS.watch]: "w_test_fast", [HEADERS.grant]: grant },
        });
        status = r.status;
      });
      return {
        id: self.id,
        specSection: self.specSection,
        level: self.level,
        status: status === 403 ? "pass" : "fail",
        run: "sandbox",
        evidence: { summary: `uppercase wire tx -> ${status}` },
      };
    },
  },
  {
    id: "sandbox.discovery.payto-consistency",
    specSection: "§4",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-4-payto-discovery", "spec-4-new-payto", "spec-4-payto-compare"],
    applicability: { referenceSandbox: true, mutantSandbox: true, liveServer: false, staticOnly: false },
    run: async (ctx) => {
      const self = sandboxSecurityChecks[1]!;
      const skip = guard(ctx, self);
      if (skip) return skip;
      let ok = false;
      await withSandbox(ctx, async (sb) => {
        const disc = await fetch(`${sb.origin}/.well-known/harbinger`);
        const d = (await disc.json()) as { payTo?: string };
        const ch = await fetch(`${sb.origin}/v1/stream`, {
          headers: { accept: "application/json", [HEADERS.watch]: "w_test_fast" },
        });
        const c = (await ch.json()) as { payTo?: string };
        ok =
          !!d.payTo &&
          !!c.payTo &&
          d.payTo.toLowerCase() === c.payTo.toLowerCase() &&
          ch.status === 403;
      });
      return {
        id: self.id,
        specSection: self.specSection,
        level: self.level,
        status: ok ? "pass" : "fail",
        run: "sandbox",
        evidence: { summary: `sandbox payTo match ${ok}` },
      };
    },
  },
  {
    id: "sandbox.binding.ttl-survives-hour",
    specSection: "§5.5",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-5-5-ttl"],
    applicability: { referenceSandbox: true, mutantSandbox: true, liveServer: false, staticOnly: false },
    run: async (ctx) => {
      const self = sandboxSecurityChecks[2]!;
      const skip = guard(ctx, self);
      if (skip) return skip;
      let status = 0;
      await withSandbox(ctx, async (sb) => {
        const keys = loadTestKeys();
        const tx = "0x" + "e2".repeat(32);
        sb.registerPayment(tx, keys.address, 0.02);
        const ts = () => Math.floor(sb.clock.now() / 1000);
        const g1 = await signHp2(keys.privateKey, tx, "/v1/stream", ts());
        await fetch(`${sb.origin}/v1/stream`, {
          headers: { accept: "application/json", [HEADERS.watch]: "w_test_fast", [HEADERS.grant]: g1 },
        });
        sb.clock.advance(30 * 60 * 1000);
        const g2 = await signHp2(keys.privateKey, tx, "/v1/stream", ts());
        const r = await fetch(`${sb.origin}/v1/stream`, {
          headers: { accept: "application/json", [HEADERS.watch]: "w_test_fast", [HEADERS.grant]: g2 },
        });
        status = r.status;
      });
      return {
        id: self.id,
        specSection: self.specSection,
        level: self.level,
        status: status === 202 ? "pass" : "fail",
        run: "sandbox",
        evidence: { summary: `after 30m re-open ${status}` },
      };
    },
  },
  {
    id: "sandbox.grant.malleable-sig-once",
    specSection: "§5.4",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-5-4-replay", "spec-5-4-signature-canonical"],
    applicability: { referenceSandbox: true, mutantSandbox: true, liveServer: false, staticOnly: false },
    run: async (ctx) => {
      const self = sandboxSecurityChecks[3]!;
      const skip = guard(ctx, self);
      if (skip) return skip;
      let ok = false;
      let detail = "";
      await withSandbox(ctx, async (sb) => {
        const keys = loadTestKeys();
        const tx = "0x" + "e3".repeat(32);
        sb.registerPayment(tx, keys.address, 0.02);
        const ts = Math.floor(sb.clock.now() / 1000);
        const grant = await signHp21(keys.privateKey, tx, "/v1/stream", "w_test_fast", ts);
        const sig = grant.slice(grant.lastIndexOf(".") + 1);
        const mal = malleateSignatureHighS(sig.startsWith("0x") ? sig : `0x${sig}`);
        if (!mal) return;
        const malleated = replaceGrantSignature(grant, mal);
        const h = {
          accept: "application/json",
          [HEADERS.watch]: "w_test_fast",
          [HEADERS.grant]: grant,
        };
        const r1 = await fetch(`${sb.origin}/v1/stream`, { headers: h });
        const r2 = await fetch(`${sb.origin}/v1/stream`, {
          headers: { ...h, [HEADERS.grant]: malleated },
        });
        const forbidden = r2.headers.get(HEADERS.forbidden);
        ok = r1.status === 202 && r2.status === 403 && forbidden === "grant-replayed";
        if (!ok) detail = `r1=${r1.status} r2=${r2.status} forbidden=${forbidden ?? "none"}`;
      });
      return {
        id: self.id,
        specSection: self.specSection,
        level: self.level,
        status: ok ? "pass" : "fail",
        run: "sandbox",
        evidence: { summary: ok ? "malleable sig blocked" : detail || "malleable sig not blocked" },
      };
    },
  },
  {
    id: "sandbox.crawl.grant-signature-gate",
    specSection: "§7",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-7-crawl-grant-gate"],
    applicability: { referenceSandbox: true, mutantSandbox: true, liveServer: false, staticOnly: false },
    run: async (ctx) => {
      const self = sandboxSecurityChecks[4]!;
      const skip = guard(ctx, self);
      if (skip) return skip;
      let ok = false;
      await withSandbox(ctx, async (sb) => {
        const keys = loadTestKeys();
        const tx = "0x" + "e4".repeat(32);
        sb.registerPayment(tx, keys.address, 0.02);
        const ts = Math.floor(sb.clock.now() / 1000);
        const good = await signHp21(keys.privateKey, tx, "/v1/watches", "w_test_fast", ts);
        const bad = await signHp21(keys.privateKey, tx, "/v1/patrol", "w_test_fast", ts);
        const crawl = { [HEADERS.crawl]: "1", accept: "application/json" };
        const noGrant = await fetch(`${sb.origin}/v1/watches`, { headers: crawl });
        const badSig = await fetch(`${sb.origin}/v1/watches`, {
          headers: { ...crawl, [HEADERS.grant]: bad, [HEADERS.watch]: "w_test_fast" },
        });
        const goodSig = await fetch(`${sb.origin}/v1/watches`, {
          headers: { ...crawl, [HEADERS.grant]: good, [HEADERS.watch]: "w_test_fast" },
        });
        ok =
          noGrant.status === 403 &&
          badSig.status === 403 &&
          goodSig.status === 200 &&
          goodSig.headers.get(HEADERS.forbidden) == null;
      });
      return {
        id: self.id,
        specSection: self.specSection,
        level: self.level,
        status: ok ? "pass" : "fail",
        run: "sandbox",
        evidence: { summary: `crawl grant gate ${ok}` },
      };
    },
  },
  {
    id: "sandbox.monitor.terminal-no-extend",
    specSection: "§5.5",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-5-5-no-move-used", "spec-5-5-terminal-no-extend"],
    applicability: { referenceSandbox: true, mutantSandbox: true, liveServer: false, staticOnly: false },
    run: async (ctx) => {
      const self = sandboxSecurityChecks[5]!;
      const skip = guard(ctx, self);
      if (skip) return skip;
      let status = 0;
      let forbidden = "";
      await withSandbox(ctx, async (sb) => {
        const keys = loadTestKeys();
        const tx = "0x" + "e5".repeat(32);
        sb.registerPayment(tx, keys.address, 0.02);
        const ts = () => Math.floor(sb.clock.now() / 1000);
        const g1 = await signHp2(keys.privateKey, tx, "/v1/stream", ts());
        const open = await fetch(`${sb.origin}/v1/stream`, {
          headers: { accept: "application/json", [HEADERS.watch]: "w_test_fast", [HEADERS.grant]: g1 },
        });
        const body = (await open.json()) as { monitorId?: string };
        const mon = body.monitorId!;
        sb.clock.advance(5_000);
        const gPoll = await signHp2(keys.privateKey, tx, "/v1/stream", ts());
        const pollRes = await fetch(`${sb.origin}/v1/stream`, {
          headers: {
            accept: "application/json",
            [HEADERS.watch]: "w_test_fast",
            [HEADERS.grant]: gPoll,
            [HEADERS.monitor]: mon,
          },
        });
        await pollRes.json();
        sb.clock.advance(HOUR_MS * 26);
        const g2 = await signHp2(keys.privateKey, tx, "/v1/stream", ts());
        const r = await fetch(`${sb.origin}/v1/stream`, {
          headers: { accept: "application/json", [HEADERS.watch]: "w_test_fast", [HEADERS.grant]: g2 },
        });
        status = r.status;
        forbidden = r.headers.get(HEADERS.forbidden) ?? "";
      });
      return {
        id: self.id,
        specSection: self.specSection,
        level: self.level,
        status: status === 403 && (forbidden === "grant-expired" || forbidden === "grant-bound-to-other-watch")
          ? "pass"
          : "fail",
        run: "sandbox",
        reasonCode: forbidden || undefined,
        evidence: { summary: `post no-move reopen ${status} ${forbidden}` },
      };
    },
  },
  {
    id: "sandbox.cache.grant-no-store",
    specSection: "§7",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-7-cache-no-store"],
    applicability: { referenceSandbox: true, mutantSandbox: true, liveServer: false, staticOnly: false },
    run: async (ctx) => {
      const self = sandboxSecurityChecks[6]!;
      const skip = guard(ctx, self);
      if (skip) return skip;
      let ok = false;
      await withSandbox(ctx, async (sb) => {
        const keys = loadTestKeys();
        const tx = "0x" + "e6".repeat(32);
        sb.registerPayment(tx, keys.address, 0.02);
        const ts = Math.floor(sb.clock.now() / 1000);
        const grant = await signHp2(keys.privateKey, tx, "/v1/stream", ts);
        const challenge = await fetch(`${sb.origin}/v1/stream`, {
          headers: { accept: "application/json", [HEADERS.watch]: "w_test_fast" },
        });
        const paid = await fetch(`${sb.origin}/v1/stream`, {
          headers: { accept: "application/json", [HEADERS.watch]: "w_test_fast", [HEADERS.grant]: grant },
        });
        const c1 = (challenge.headers.get("cache-control") ?? "").toLowerCase();
        const c2 = (paid.headers.get("cache-control") ?? "").toLowerCase();
        ok = challenge.status === 403 && c1.includes("no-store") && paid.status === 202 && c2.includes("no-store");
      });
      return {
        id: self.id,
        specSection: self.specSection,
        level: self.level,
        status: ok ? "pass" : "fail",
        run: "sandbox",
        evidence: { summary: `cache-control no-store ${ok}` },
      };
    },
  },
];