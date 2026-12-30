/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 */
import { GRANT_MONITOR_GRACE_MS, HEADERS, HP1_SUNSET_MS, HOUR_MS } from "../../constants.js";
import { parseHp2Grant, usdcAtomic } from "../../grant/hp2.js";
import type { RegisteredCheck } from "../types.js";
import { loadTestKeys, signHp2, withSandbox } from "../../sandbox/helpers.js";
import { mockPaymentForWatch } from "../../sandbox/payment-verifier.js";

function skip(ctx: { sandboxOrigin?: string; mode: string }) {
  return !ctx.sandboxOrigin && ctx.mode !== "sandbox" && ctx.mode !== "client";
}

async function na(id: string, section: string): Promise<import("../types.js").CheckResult> {
  return { id, specSection: section, level: "MUST", status: "n/a", run: "sandbox", evidence: { summary: "sandbox-only" } };
}

export const sandboxExtendedChecks: RegisteredCheck[] = [
  {
    id: "sandbox.stream.sse-200",
    specSection: "§6",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-6-sse-200", "spec-6-sse-no-hold"],
    run: async (ctx) => {
      if (skip(ctx)) return na("sandbox.stream.sse-200", "§6");
      let status = 0;
      let ct = "";
      await withSandbox(ctx, async (sb) => {
        const keys = loadTestKeys();
        const tx = "0x" + "a1".repeat(32);
        sb.registerPayment(tx, keys.address, 0.02);
        const grant = await signHp2(keys.privateKey, tx, "/v1/stream", Math.floor(sb.clock.now() / 1000));
        const r = await fetch(`${sb.origin}/v1/stream`, {
          headers: {
            accept: "text/event-stream",
            [HEADERS.watch]: "w_test_fast",
            [HEADERS.grant]: grant,
          },
        });
        status = r.status;
        ct = r.headers.get("content-type") ?? "";
      });
      return {
        id: "sandbox.stream.sse-200",
        specSection: "§6",
        level: "MUST",
        status: status === 200 && ct.includes("text/event-stream") ? "pass" : "fail",
        run: "sandbox",
        evidence: { summary: `${status} ${ct}` },
      };
    },
  },
  {
    id: "sandbox.stream.json-202",
    specSection: "§6",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-6-json-202", "spec-7-header-grant", "spec-7-header-monitor"],
    run: async (ctx) => {
      if (skip(ctx)) return na("sandbox.stream.json-202", "§6");
      let status = 0;
      await withSandbox(ctx, async (sb) => {
        const keys = loadTestKeys();
        const tx = "0x" + "a2".repeat(32);
        sb.registerPayment(tx, keys.address, 0.02);
        const grant = await signHp2(keys.privateKey, tx, "/v1/stream", Math.floor(sb.clock.now() / 1000));
        const r = await fetch(`${sb.origin}/v1/stream`, {
          headers: { accept: "application/json", [HEADERS.watch]: "w_test_fast", [HEADERS.grant]: grant },
        });
        status = r.status;
      });
      return {
        id: "sandbox.stream.json-202",
        specSection: "§6",
        level: "MUST",
        status: status === 202 ? "pass" : "fail",
        run: "sandbox",
        evidence: { summary: `open ${status}` },
      };
    },
  },
  {
    id: "sandbox.watch.query-alias",
    specSection: "§7",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-7-query-watch", "spec-7-header-watch"],
    run: async (ctx) => {
      if (skip(ctx)) return na("sandbox.watch.query-alias", "§7");
      let ok = false;
      await withSandbox(ctx, async (sb) => {
        const r = await fetch(`${sb.origin}/v1/stream?watch=w_test_fast`, { headers: { accept: "application/json" } });
        ok = r.status === 403 && r.headers.get(HEADERS.forbidden) === "grant-required";
      });
      return {
        id: "sandbox.watch.query-alias",
        specSection: "§7",
        level: "MUST",
        status: ok ? "pass" : "fail",
        run: "sandbox",
        evidence: { summary: `?watch= challenge ${ok}` },
      };
    },
  },
  {
    id: "sandbox.hooks.watchid-json",
    specSection: "§7",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-7-json-watchid"],
    run: async (ctx) => {
      if (skip(ctx)) return na("sandbox.hooks.watchid-json", "§7");
      let status = 0;
      await withSandbox(ctx, async (sb) => {
        const keys = loadTestKeys();
        const tx = "0x" + "a3".repeat(32);
        sb.registerPayment(tx, keys.address, 0.02);
        const grant = await signHp2(keys.privateKey, tx, "/v1/hooks", Math.floor(sb.clock.now() / 1000));
        const r = await fetch(`${sb.origin}/v1/hooks`, {
          method: "POST",
          headers: { "content-type": "application/json", [HEADERS.grant]: grant },
          body: JSON.stringify({ callbackUrl: "https://example.com/h", watchId: "w_test_fast" }),
        });
        status = r.status;
      });
      return {
        id: "sandbox.hooks.watchid-json",
        specSection: "§7",
        level: "MUST",
        status: status === 200 ? "pass" : "fail",
        run: "sandbox",
        evidence: { summary: `register ${status}` },
      };
    },
  },
  {
    id: "sandbox.patrol.consume",
    specSection: "§5.5",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-5-5-patrol-consume", "spec-5-5-patrol-default-watch"],
    run: async (ctx) => {
      if (skip(ctx)) return na("sandbox.patrol.consume", "§5.5");
      let ok = false;
      await withSandbox(ctx, async (sb) => {
        const keys = loadTestKeys();
        const tx = "0x" + "a4".repeat(32);
        sb.registerPayment(tx, keys.address, 0.02);
        const g1 = await signHp2(keys.privateKey, tx, "/v1/patrol", Math.floor(sb.clock.now() / 1000));
        const r1 = await fetch(`${sb.origin}/v1/patrol`, { method: "POST", headers: { [HEADERS.grant]: g1 } });
        const bind = await sb.getBinding(tx);
        ok = r1.status === 200 && bind?.watchId === "w_btc_10_1h" && (bind?.used ?? 0) >= 1;
      });
      return {
        id: "sandbox.patrol.consume",
        specSection: "§5.5",
        level: "MUST",
        status: ok ? "pass" : "fail",
        run: "sandbox",
        evidence: { summary: `patrol default watch consumed ${ok}` },
      };
    },
  },
  {
    id: "sandbox.quota.per-ping-cap-10",
    specSection: "§5.5",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-5-5-perping-quota"],
    run: async (ctx) => {
      if (skip(ctx)) return na("sandbox.quota.per-ping-cap-10", "§5.5");
      let lastStatus = 0;
      let lastForbidden = "";
      await withSandbox(ctx, async (sb) => {
        const keys = loadTestKeys();
        const tx = "0x" + "a5".repeat(32);
        const paid = usdcAtomic(0.02) * BigInt(10);
        const payments = new Map();
        payments.set(tx.toLowerCase(), {
          ...mockPaymentForWatch(tx, keys.address, sb.payTo, 0.02),
          amountAtomic: paid,
        });
        const { startSandbox } = await import("../../sandbox/server.js");
        const sb2 = await startSandbox({ payments, payTo: sb.payTo, clock: sb.clock, defects: sb.defects });
        try {
          const ts = () => Math.floor(sb2.clock.now() / 1000);
          for (let i = 0; i < 10; i++) {
            const g = await signHp2(keys.privateKey, tx, "/v1/patrol", ts());
            const r = await fetch(`${sb2.origin}/v1/patrol`, { method: "POST", headers: { [HEADERS.grant]: g } });
            if (r.status !== 200) throw new Error(`patrol ${i} ${r.status}`);
            sb2.clock.advance(1000);
          }
          const g = await signHp2(keys.privateKey, tx, "/v1/patrol", ts());
          const r = await fetch(`${sb2.origin}/v1/patrol`, { method: "POST", headers: { [HEADERS.grant]: g } });
          lastStatus = r.status;
          lastForbidden = r.headers.get(HEADERS.forbidden) ?? "";
        } finally {
          await sb2.close();
        }
      });
      return {
        id: "sandbox.quota.per-ping-cap-10",
        specSection: "§5.5",
        level: "MUST",
        status: lastStatus === 403 && lastForbidden === "grant-exhausted" ? "pass" : "fail",
        run: "sandbox",
        reasonCode: lastForbidden || undefined,
        evidence: { summary: `11th patrol ${lastStatus} ${lastForbidden}` },
      };
    },
  },
  {
    id: "sandbox.quota.session-stream-hooks",
    specSection: "§5.5",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-5-5-session-quota", "spec-5-5-fire-consume"],
    run: async (ctx) => {
      if (skip(ctx)) return na("sandbox.quota.session-stream-hooks", "§5.5");
      let used = 0;
      await withSandbox(ctx, async (sb) => {
        const keys = loadTestKeys();
        const tx = "0x" + "a6".repeat(32);
        sb.registerPayment(tx, keys.address, 0.02);
        const ts = () => Math.floor(sb.clock.now() / 1000);
        const g1 = await signHp2(keys.privateKey, tx, "/v1/stream", ts());
        await fetch(`${sb.origin}/v1/stream`, {
          headers: {
            accept: "application/json",
            [HEADERS.watch]: "w_test_session",
            [HEADERS.grant]: g1,
            "x-sandbox-fire": "1",
          },
        });
        const hg = await signHp2(keys.privateKey, tx, "/v1/hooks", ts());
        await fetch(`${sb.origin}/v1/hooks`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [HEADERS.watch]: "w_test_session",
            [HEADERS.grant]: hg,
            "x-sandbox-hook-fire": "1",
          },
          body: JSON.stringify({ callbackUrl: "https://example.com/x" }),
        });
        const bind = await sb.getBinding(tx);
        used = bind?.used ?? 0;
      });
      return {
        id: "sandbox.quota.session-stream-hooks",
        specSection: "§5.5",
        level: "MUST",
        status: used === 2 ? "pass" : "fail",
        run: "sandbox",
        evidence: { summary: `used=${used} across stream+hooks` },
      };
    },
  },
  {
    id: "sandbox.binding.expiry-24h-grace",
    specSection: "§5.5",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-5-5-ttl", "errors-403-grant-expired"],
    run: async (ctx) => {
      if (skip(ctx)) return na("sandbox.binding.expiry-24h-grace", "§5.5");
      let forbidden = "";
      await withSandbox(ctx, async (sb) => {
        const keys = loadTestKeys();
        const tx = "0x" + "a7".repeat(32);
        sb.registerPayment(tx, keys.address, 0.02);
        const g0 = await signHp2(keys.privateKey, tx, "/v1/stream", Math.floor(sb.clock.now() / 1000));
        await fetch(`${sb.origin}/v1/stream`, {
          headers: { accept: "application/json", [HEADERS.watch]: "w_test_fast", [HEADERS.grant]: g0 },
        });
        sb.clock.advance(HOUR_MS * 24 + GRANT_MONITOR_GRACE_MS + 1);
        const g3 = await signHp2(keys.privateKey, tx, "/v1/stream", Math.floor(sb.clock.now() / 1000));
        const r2 = await fetch(`${sb.origin}/v1/stream`, {
          headers: { accept: "application/json", [HEADERS.watch]: "w_test_fast", [HEADERS.grant]: g3 },
        });
        forbidden = r2.headers.get(HEADERS.forbidden) ?? "";
      });
      return {
        id: "sandbox.binding.expiry-24h-grace",
        specSection: "§5.5",
        level: "MUST",
        status: forbidden === "grant-expired" ? "pass" : "fail",
        run: "sandbox",
        reasonCode: forbidden || undefined,
        evidence: { summary: `after ttl ${forbidden}` },
      };
    },
  },
  {
    id: "sandbox.renew.monitor",
    specSection: "§6.1",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-6-1-renew", "spec-7-header-renew"],
    run: async (ctx) => {
      if (skip(ctx)) return na("sandbox.renew.monitor", "§6.1");
      let newMon = false;
      await withSandbox(ctx, async (sb) => {
        const keys = loadTestKeys();
        const tx = "0x" + "a8".repeat(32);
        sb.registerPayment(tx, keys.address, 0.02);
        const ts = () => Math.floor(sb.clock.now() / 1000);
        const g = await signHp2(keys.privateKey, tx, "/v1/stream", ts());
        const open = await fetch(`${sb.origin}/v1/stream`, {
          headers: { accept: "application/json", [HEADERS.watch]: "w_test_fast", [HEADERS.grant]: g },
        });
        const openBody = (await open.json()) as { monitorId?: string };
        const monitorId =
          openBody.monitorId ?? open.headers.get(HEADERS.monitor) ?? "";
        sb.clock.advance(2_000);
        const g2 = await signHp2(keys.privateKey, tx, "/v1/stream", ts());
        await fetch(`${sb.origin}/v1/stream`, {
          headers: {
            accept: "application/json",
            [HEADERS.watch]: "w_test_fast",
            [HEADERS.grant]: g2,
            [HEADERS.monitor]: monitorId,
          },
        });
        sb.clock.advance(2_000);
        const g3 = await signHp2(keys.privateKey, tx, "/v1/stream", ts());
        const renew = await fetch(`${sb.origin}/v1/stream`, {
          headers: {
            accept: "application/json",
            [HEADERS.watch]: "w_test_fast",
            [HEADERS.grant]: g3,
            [HEADERS.monitor]: monitorId,
            [HEADERS.renew]: "1",
          },
        });
        const body = (await renew.json()) as { monitorId?: string };
        newMon = renew.status === 202 && !!body.monitorId && body.monitorId !== monitorId;
      });
      return {
        id: "sandbox.renew.monitor",
        specSection: "§6.1",
        level: "MUST",
        status: newMon ? "pass" : "fail",
        run: "sandbox",
        evidence: { summary: `renew new monitor ${newMon}` },
      };
    },
  },
  {
    id: "sandbox.renew.exhausted",
    specSection: "§6.1",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-6-1-renew-exhausted", "errors-403-grant-exhausted"],
    run: async (ctx) => {
      if (skip(ctx)) return na("sandbox.renew.exhausted", "§6.1");
      let forbidden = "";
      await withSandbox(ctx, async (sb) => {
        const keys = loadTestKeys();
        const tx = "0x" + "a9".repeat(32);
        sb.registerPayment(tx, keys.address, 0.02);
        const ts = () => Math.floor(sb.clock.now() / 1000);
        const g = await signHp2(keys.privateKey, tx, "/v1/stream", ts());
        const open = await fetch(`${sb.origin}/v1/stream`, {
          headers: {
            accept: "application/json",
            [HEADERS.watch]: "w_test_fast",
            [HEADERS.grant]: g,
            "x-sandbox-fire": "1",
          },
        });
        const openBody = (await open.json()) as { monitorId?: string };
        const monitorId =
          openBody.monitorId ?? open.headers.get(HEADERS.monitor) ?? "";
        sb.clock.advance(2_000);
        const g2 = await signHp2(keys.privateKey, tx, "/v1/stream", ts());
        const r = await fetch(`${sb.origin}/v1/stream`, {
          headers: {
            accept: "application/json",
            [HEADERS.watch]: "w_test_fast",
            [HEADERS.grant]: g2,
            [HEADERS.monitor]: monitorId,
            [HEADERS.renew]: "1",
          },
        });
        forbidden = r.headers.get(HEADERS.forbidden) ?? "";
      });
      return {
        id: "sandbox.renew.exhausted",
        specSection: "§6.1",
        level: "MUST",
        status: forbidden === "grant-exhausted" ? "pass" : "fail",
        run: "sandbox",
        reasonCode: forbidden,
        evidence: { summary: forbidden },
      };
    },
  },
  {
    id: "sandbox.grant.insufficient-payment",
    specSection: "ERRORS",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["errors-403-insufficient-payment"],
    run: async (ctx) => {
      if (skip(ctx)) return na("sandbox.grant.insufficient-payment", "ERRORS");
      let forbidden = "";
      await withSandbox(ctx, async (sb) => {
        const keys = loadTestKeys();
        const tx = "0x" + "b1".repeat(32);
        const payments = new Map();
        payments.set(tx.toLowerCase(), {
          ...mockPaymentForWatch(tx, keys.address, sb.payTo, 0.01),
          amountAtomic: usdcAtomic(0.01),
        });
        const { startSandbox } = await import("../../sandbox/server.js");
        const sb2 = await startSandbox({ payments, payTo: sb.payTo, clock: sb.clock, defects: sb.defects });
        try {
          const g = await signHp2(keys.privateKey, tx, "/v1/stream", Math.floor(sb2.clock.now() / 1000));
          const r = await fetch(`${sb2.origin}/v1/stream`, {
            headers: { accept: "application/json", [HEADERS.watch]: "w_test_fast", [HEADERS.grant]: g },
          });
          forbidden = r.headers.get(HEADERS.forbidden) ?? "";
        } finally {
          await sb2.close();
        }
      });
      return {
        id: "sandbox.grant.insufficient-payment",
        specSection: "ERRORS",
        level: "MUST",
        status: forbidden === "insufficient-payment" ? "pass" : "fail",
        run: "sandbox",
        reasonCode: forbidden,
        evidence: { summary: forbidden },
      };
    },
  },
  {
    id: "sandbox.grant.bad-signature",
    specSection: "ERRORS",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["errors-403-grant-bad-signature", "spec-5-4-bad-sig"],
    run: async (ctx) => {
      if (skip(ctx)) return na("sandbox.grant.bad-signature", "ERRORS");
      let forbidden = "";
      await withSandbox(ctx, async (sb) => {
        const keys = loadTestKeys();
        const tx = "0x" + "b2".repeat(32);
        sb.registerPayment(tx, keys.address, 0.02);
        const valid = await signHp2(keys.privateKey, tx, "/v1/stream", Math.floor(sb.clock.now() / 1000));
        const parts = valid.split(".");
        const bad = `${parts[0]}.${parts[1]}.${parts[2]}.0x${"11".repeat(65)}`;
        const r = await fetch(`${sb.origin}/v1/stream`, {
          headers: { accept: "application/json", [HEADERS.watch]: "w_test_fast", [HEADERS.grant]: bad },
        });
        forbidden = r.headers.get(HEADERS.forbidden) ?? "";
      });
      return {
        id: "sandbox.grant.bad-signature",
        specSection: "ERRORS",
        level: "MUST",
        status: forbidden === "grant-bad-signature" ? "pass" : "fail",
        run: "sandbox",
        reasonCode: forbidden,
        evidence: { summary: forbidden },
      };
    },
  },
  {
    id: "sandbox.grant.route-required",
    specSection: "ERRORS",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["errors-403-grant-route-required", "spec-5-4-route-required"],
    run: async (ctx) => {
      if (skip(ctx)) return na("sandbox.grant.route-required", "ERRORS");
      let forbidden = "";
      await withSandbox(ctx, async (sb) => {
        const keys = loadTestKeys();
        const tx = "0x" + "b3".repeat(32);
        sb.registerPayment(tx, keys.address, 0.02);
        const g = await signHp2(keys.privateKey, tx, "/v1/stream", Math.floor(sb.clock.now() / 1000));
        const r = await fetch(`${sb.origin}/v1/internal/no-route-grant`, {
          headers: { [HEADERS.grant]: g },
        });
        forbidden = r.headers.get(HEADERS.forbidden) ?? "";
      });
      return {
        id: "sandbox.grant.route-required",
        specSection: "ERRORS",
        level: "MUST",
        status: forbidden === "grant-route-required" ? "pass" : "fail",
        run: "sandbox",
        reasonCode: forbidden,
        evidence: { summary: forbidden },
      };
    },
  },
  {
    id: "sandbox.grant.hp1-deprecated",
    specSection: "§5.6",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["errors-403-grant-hp1-deprecated", "spec-5-6-hp1-sunset"],
    run: async (ctx) => {
      if (skip(ctx)) return na("sandbox.grant.hp1-deprecated", "§5.6");
      let forbidden = "";
      await withSandbox(ctx, async (sb) => {
        sb.clock.set(HP1_SUNSET_MS + 1_000);
        const tx = "0x" + "b4".repeat(32);
        sb.registerPayment(tx, loadTestKeys().address, 0.02);
        const r = await fetch(`${sb.origin}/v1/stream`, {
          headers: {
            accept: "application/json",
            [HEADERS.watch]: "w_test_fast",
            [HEADERS.grant]: `hp1.${tx}`,
          },
        });
        forbidden = r.headers.get(HEADERS.forbidden) ?? "";
      });
      return {
        id: "sandbox.grant.hp1-deprecated",
        specSection: "§5.6",
        level: "MUST",
        status: forbidden === "grant-hp1-deprecated" ? "pass" : "fail",
        run: "sandbox",
        reasonCode: forbidden,
        evidence: { summary: forbidden },
      };
    },
  },
  {
    id: "sandbox.payto.legacy-receipt",
    specSection: "§4",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-4-legacy-verify"],
    run: async (ctx) => {
      if (skip(ctx)) return na("sandbox.payto.legacy-receipt", "§4");
      let status = 0;
      await withSandbox(ctx, async (sb) => {
        const keys = loadTestKeys();
        const tx = "0x" + "b5".repeat(32);
        const legacy = "0xlegacy0000000000000000000000000000000001";
        const { startSandbox } = await import("../../sandbox/server.js");
        const payments = new Map();
        payments.set(tx.toLowerCase(), mockPaymentForWatch(tx, keys.address, legacy, 0.02));
        const sb2 = await startSandbox({
          payments,
          payTo: sb.payTo,
          legacyPayTos: [legacy],
          clock: sb.clock,
          defects: sb.defects,
        });
        try {
          const g = await signHp2(keys.privateKey, tx, "/v1/stream", Math.floor(sb2.clock.now() / 1000));
          const r = await fetch(`${sb2.origin}/v1/stream`, {
            headers: { accept: "application/json", [HEADERS.watch]: "w_test_fast", [HEADERS.grant]: g },
          });
          status = r.status;
        } finally {
          await sb2.close();
        }
      });
      return {
        id: "sandbox.payto.legacy-receipt",
        specSection: "§4",
        level: "MUST",
        status: status === 202 ? "pass" : "fail",
        run: "sandbox",
        evidence: { summary: `legacy payTo open ${status}` },
      };
    },
  },
  {
    id: "sandbox.forfeit.no-rebind",
    specSection: "§5.5",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-5-5-no-rebind", "spec-5-5-forfeit"],
    run: async (ctx) => {
      if (skip(ctx)) return na("sandbox.forfeit.no-rebind", "§5.5");
      let forbidden = "";
      await withSandbox(ctx, async (sb) => {
        const keys = loadTestKeys();
        const tx = "0x" + "b6".repeat(32);
        sb.registerPayment(tx, keys.address, 0.02);
        const ts = () => Math.floor(sb.clock.now() / 1000);
        const g1 = await signHp2(keys.privateKey, tx, "/v1/stream", ts());
        await fetch(`${sb.origin}/v1/stream`, {
          headers: { accept: "application/json", [HEADERS.watch]: "w_test_fast", [HEADERS.grant]: g1 },
        });
        sb.clock.advance(HOUR_MS * 24 + GRANT_MONITOR_GRACE_MS + 10_000);
        const g2 = await signHp2(keys.privateKey, tx, "/v1/stream", ts());
        const r = await fetch(`${sb.origin}/v1/stream`, {
          headers: { accept: "application/json", [HEADERS.watch]: "w_test_session", [HEADERS.grant]: g2 },
        });
        forbidden = r.headers.get(HEADERS.forbidden) ?? "";
      });
      return {
        id: "sandbox.forfeit.no-rebind",
        specSection: "§5.5",
        level: "MUST",
        status: forbidden === "grant-expired" || forbidden === "grant-bound-to-other-watch" ? "pass" : "fail",
        run: "sandbox",
        reasonCode: forbidden,
        evidence: { summary: forbidden },
      };
    },
  },
  {
    id: "sandbox.challenge.headers",
    specSection: "§7",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-7-header-price", "spec-7-header-advantage", "spec-7-header-forbidden"],
    run: async (ctx) => {
      if (skip(ctx)) return na("sandbox.challenge.headers", "§7");
      let ok = false;
      await withSandbox(ctx, async (sb) => {
        const r = await fetch(`${sb.origin}/v1/stream`, {
          headers: { accept: "application/json", [HEADERS.watch]: "w_test_fast" },
        });
        ok =
          r.status === 403 &&
          r.headers.get(HEADERS.forbidden) === "grant-required" &&
          !!r.headers.get(HEADERS.price) &&
          !!r.headers.get(HEADERS.advantage);
      });
      return {
        id: "sandbox.challenge.headers",
        specSection: "§7",
        level: "MUST",
        status: ok ? "pass" : "fail",
        run: "sandbox",
        evidence: { summary: `challenge headers ${ok}` },
      };
    },
  },
  {
    id: "sandbox.fire.receipt-header",
    specSection: "§7",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-7-header-receipt"],
    run: async (ctx) => {
      if (skip(ctx)) return na("sandbox.fire.receipt-header", "§7");
      let receipt = "";
      await withSandbox(ctx, async (sb) => {
        const keys = loadTestKeys();
        const tx = "0x" + "b7".repeat(32);
        sb.registerPayment(tx, keys.address, 0.02);
        const g = await signHp2(keys.privateKey, tx, "/v1/stream", Math.floor(sb.clock.now() / 1000));
        const r = await fetch(`${sb.origin}/v1/stream`, {
          headers: {
            accept: "application/json",
            [HEADERS.watch]: "w_test_fast",
            [HEADERS.grant]: g,
            "x-sandbox-fire": "1",
          },
        });
        receipt = r.headers.get(HEADERS.receipt) ?? "";
      });
      return {
        id: "sandbox.fire.receipt-header",
        specSection: "§7",
        level: "MUST",
        status: receipt.length > 0 ? "pass" : "fail",
        run: "sandbox",
        evidence: { summary: receipt },
      };
    },
  },
  {
    id: "sandbox.discovery.alias-link",
    specSection: "§8",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-8-alias-link"],
    run: async (ctx) => {
      if (skip(ctx)) return na("sandbox.discovery.alias-link", "§8");
      let ok = false;
      await withSandbox(ctx, async (sb) => {
        const r = await fetch(`${sb.origin}/.well-known/x403.json`);
        ok = r.ok && (r.headers.get("link") ?? "").includes("/.well-known/harbinger");
      });
      return {
        id: "sandbox.discovery.alias-link",
        specSection: "§8",
        level: "MUST",
        status: ok ? "pass" : "fail",
        run: "sandbox",
        evidence: { summary: `alias link ${ok}` },
      };
    },
  },
  {
    id: "sandbox.static.signature-max",
    specSection: "§5.1",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-5-signature-max"],
    run: async () => {
      const longSig = `0x${"aa".repeat(4097)}`;
      const raw = `hp2.0x${"cc".repeat(32)}.1700000000.${longSig}`;
      const ok = parseHp2Grant(raw) === null;
      return {
        id: "sandbox.static.signature-max",
        specSection: "§5.1",
        level: "MUST",
        status: ok ? "pass" : "fail",
        run: "static",
        evidence: { summary: `4097-byte sig rejected ${ok}` },
      };
    },
  },
];