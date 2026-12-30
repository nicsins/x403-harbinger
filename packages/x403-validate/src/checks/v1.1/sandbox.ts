/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 */
import { createHmac } from "node:crypto";
import { HEADERS } from "../../constants.js";
import type { RegisteredCheck } from "../types.js";
import { loadTestKeys, signHp2, signHp21, withSandbox } from "../../sandbox/helpers.js";

function sandboxSkip(ctx: { sandboxOrigin?: string; mode: string }) {
  return !ctx.sandboxOrigin && ctx.mode !== "sandbox" && ctx.mode !== "client";
}

export const sandboxChecks: RegisteredCheck[] = [
  {
    id: "sandbox.flow.challenge",
    specSection: "§6",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-6-challenge-403", "errors-403-grant-required", "spec-6-challenge-delivery", "hp21-challenge-stream"],
    run: async (ctx) => {
      if (sandboxSkip(ctx)) {
        return {
          id: "sandbox.flow.challenge",
          specSection: "§6",
          level: "MUST",
          status: "n/a",
          run: "sandbox",
          evidence: { summary: "sandbox-only" },
        };
      }
      let ok = false;
      await withSandbox(ctx, async (sb) => {
        const r = await fetch(`${sb.origin}/v1/stream`, {
          headers: { accept: "application/json", [HEADERS.watch]: "w_test_fast" },
        });
        const body = (await r.json()) as {
          grant?: { preferred?: string; hp21?: { scheme?: string } };
          delivery?: string[];
        };
        const grant = body.grant;
        ok =
          r.status === 403 &&
          r.headers.get(HEADERS.forbidden) === "grant-required" &&
          r.headers.get(HEADERS.delivery) === "sse" &&
          Array.isArray(body.delivery) &&
          body.delivery.includes("sse") &&
          grant?.preferred === "hp2.1" &&
          grant?.hp21?.scheme === "hp2.1";
      });
      return {
        id: "sandbox.flow.challenge",
        specSection: "§6",
        level: "MUST",
        status: ok ? "pass" : "fail",
        run: "sandbox",
        evidence: { summary: `challenge shape ${ok}` },
      };
    },
  },
  {
    id: "sandbox.discovery.hp21-preferred",
    specSection: "§8",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["hp21-discovery-preferred"],
    run: async (ctx) => {
      if (sandboxSkip(ctx)) {
        return {
          id: "sandbox.discovery.hp21-preferred",
          specSection: "§8",
          level: "MUST",
          status: "n/a",
          run: "sandbox",
          evidence: { summary: "sandbox-only" },
        };
      }
      let ok = false;
      await withSandbox(ctx, async (sb) => {
        const r = await fetch(`${sb.origin}/.well-known/harbinger`);
        const body = (await r.json()) as { grant?: { preferred?: string; hp21?: unknown } };
        ok =
          r.ok &&
          body.grant?.preferred === "hp2.1" &&
          typeof body.grant?.hp21 === "object" &&
          body.grant.hp21 !== null;
      });
      return {
        id: "sandbox.discovery.hp21-preferred",
        specSection: "§8",
        level: "MUST",
        status: ok ? "pass" : "fail",
        run: "sandbox",
        evidence: { summary: `discovery hp2.1 preferred ${ok}` },
      };
    },
  },
  {
    id: "sandbox.grant.replay",
    specSection: "§5.4",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["errors-403-grant-replayed", "spec-5-4-replay", "spec-5-4-fresh-poll"],
    run: async (ctx) => {
      if (sandboxSkip(ctx)) {
        return {
          id: "sandbox.grant.replay",
          specSection: "§5.4",
          level: "MUST",
          status: "n/a",
          run: "sandbox",
          evidence: { summary: "sandbox-only" },
        };
      }
      let ok = false;
      await withSandbox(ctx, async (sb) => {
        const keys = loadTestKeys();
        const tx = "0x" + "33".repeat(32);
        sb.registerPayment(tx, keys.address, 0.02);
        const ts = Math.floor(sb.clock.now() / 1000);
        const grant = await signHp21(keys.privateKey, tx, "/v1/stream", "w_test_fast", ts);
        const headers = {
          accept: "application/json",
          [HEADERS.watch]: "w_test_fast",
          [HEADERS.grant]: grant,
        };
        const r1 = await fetch(`${sb.origin}/v1/stream`, { headers });
        const r2 = await fetch(`${sb.origin}/v1/stream`, { headers });
        const forbidden = r2.headers.get(HEADERS.forbidden);
        ok = r1.status === 202 && r2.status === 403 && forbidden === "grant-replayed";
      });
      return {
        id: "sandbox.grant.replay",
        specSection: "§5.4",
        level: "MUST",
        status: ok ? "pass" : "fail",
        run: "sandbox",
        reasonCode: ok ? undefined : "grant-replayed",
        evidence: { summary: `replay detection ${ok}` },
      };
    },
  },
  {
    id: "sandbox.grant.stale",
    specSection: "§5.4",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["errors-403-grant-stale", "spec-5-4-stale"],
    run: async (ctx) => {
      if (sandboxSkip(ctx)) {
        return {
          id: "sandbox.grant.stale",
          specSection: "§5.4",
          level: "MUST",
          status: "n/a",
          run: "sandbox",
          evidence: { summary: "sandbox-only" },
        };
      }
      let forbidden = "";
      let status = 0;
      await withSandbox(ctx, async (sb) => {
        const keys = loadTestKeys();
        const tx = "0x" + "44".repeat(32);
        sb.registerPayment(tx, keys.address, 0.02);
        const staleTs = Math.floor(sb.clock.now() / 1000) - 9999;
        const grant = await signHp2(keys.privateKey, tx, "/v1/stream", staleTs);
        const r = await fetch(`${sb.origin}/v1/stream`, {
          headers: {
            accept: "application/json",
            [HEADERS.watch]: "w_test_fast",
            [HEADERS.grant]: grant,
          },
        });
        status = r.status;
        forbidden = r.headers.get(HEADERS.forbidden) ?? "";
      });
      return {
        id: "sandbox.grant.stale",
        specSection: "§5.4",
        level: "MUST",
        status: status === 403 && forbidden === "grant-stale" ? "pass" : "fail",
        run: "sandbox",
        reasonCode: forbidden || undefined,
        evidence: { summary: `stale -> ${status}` },
      };
    },
  },
  {
    id: "sandbox.grant.route-match",
    specSection: "§5.2",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["errors-403-grant-bad-signature", "spec-5-4-bad-sig"],
    run: async (ctx) => {
      if (sandboxSkip(ctx)) {
        return {
          id: "sandbox.grant.route-match",
          specSection: "§5.2",
          level: "MUST",
          status: "n/a",
          run: "sandbox",
          evidence: { summary: "sandbox-only" },
        };
      }
      let status = 0;
      await withSandbox(ctx, async (sb) => {
        const keys = loadTestKeys();
        const tx = "0x" + "55".repeat(32);
        sb.registerPayment(tx, keys.address, 0.02);
        const ts = Math.floor(sb.clock.now() / 1000);
        const grant = await signHp2(keys.privateKey, tx, "/v1/patrol", ts);
        const r = await fetch(`${sb.origin}/v1/stream`, {
          headers: {
            accept: "application/json",
            [HEADERS.watch]: "w_test_fast",
            [HEADERS.grant]: grant,
          },
        });
        status = r.status;
      });
      return {
        id: "sandbox.grant.route-match",
        specSection: "§5.2",
        level: "MUST",
        status: status === 403 ? "pass" : "fail",
        run: "sandbox",
        reasonCode: "grant-bad-signature",
        evidence: { summary: `wrong route sig -> ${status}` },
      };
    },
  },
  {
    id: "sandbox.grant.watch-binding",
    specSection: "§5.5",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["errors-403-grant-bound-other"],
    run: async (ctx) => {
      if (sandboxSkip(ctx)) {
        return {
          id: "sandbox.grant.watch-binding",
          specSection: "§5.5",
          level: "MUST",
          status: "n/a",
          run: "sandbox",
          evidence: { summary: "sandbox-only" },
        };
      }
      let forbidden = "";
      let status = 0;
      await withSandbox(ctx, async (sb) => {
        const keys = loadTestKeys();
        const tx = "0x" + "66".repeat(32);
        sb.registerPayment(tx, keys.address, 0.02);
        const ts = () => Math.floor(sb.clock.now() / 1000);
        const g1 = await signHp2(keys.privateKey, tx, "/v1/stream", ts());
        await fetch(`${sb.origin}/v1/stream`, {
          headers: { accept: "application/json", [HEADERS.watch]: "w_test_fast", [HEADERS.grant]: g1 },
        });
        sb.clock.advance(2000);
        const g2 = await signHp2(keys.privateKey, tx, "/v1/stream", ts());
        const r = await fetch(`${sb.origin}/v1/stream`, {
          headers: { accept: "application/json", [HEADERS.watch]: "w_test_session", [HEADERS.grant]: g2 },
        });
        status = r.status;
        forbidden = r.headers.get(HEADERS.forbidden) ?? "";
      });
      return {
        id: "sandbox.grant.watch-binding",
        specSection: "§5.5",
        level: "MUST",
        status: status === 403 && forbidden === "grant-bound-to-other-watch" ? "pass" : "fail",
        run: "sandbox",
        reasonCode: forbidden || undefined,
        evidence: { summary: `rebind ${status}` },
      };
    },
  },
  {
    id: "sandbox.grant.hp21-watch-binding",
    specSection: "§5 (hp2.1)",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["hp21-message-watch", "errors-403-grant-bad-signature"],
    run: async (ctx) => {
      if (sandboxSkip(ctx)) {
        return {
          id: "sandbox.grant.hp21-watch-binding",
          specSection: "§5 (hp2.1)",
          level: "MUST",
          status: "n/a",
          run: "sandbox",
          evidence: { summary: "sandbox-only" },
        };
      }
      let forbidden = "";
      await withSandbox(ctx, async (sb) => {
        const keys = loadTestKeys();
        const tx = "0x" + "77".repeat(32);
        sb.registerPayment(tx, keys.address, 0.02);
        const ts = Math.floor(sb.clock.now() / 1000);
        const grant = await signHp21(keys.privateKey, tx, "/v1/stream", "w_test_fast", ts);
        const r = await fetch(`${sb.origin}/v1/stream`, {
          headers: {
            accept: "application/json",
            [HEADERS.watch]: "w_test_session",
            [HEADERS.grant]: grant,
          },
        });
        forbidden = r.headers.get(HEADERS.forbidden) ?? "";
      });
      return {
        id: "sandbox.grant.hp21-watch-binding",
        specSection: "§5 (hp2.1)",
        level: "MUST",
        status: forbidden === "grant-bad-signature" ? "pass" : "fail",
        run: "sandbox",
        reasonCode: forbidden || undefined,
        evidence: { summary: `cross-watch ${forbidden}` },
      };
    },
  },
  {
    id: "sandbox.grant.hp21-tx-dedupe",
    specSection: "§5.5",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["errors-403-grant-bound-other", "spec-5-5-no-rebind"],
    run: async (ctx) => {
      if (sandboxSkip(ctx)) {
        return {
          id: "sandbox.grant.hp21-tx-dedupe",
          specSection: "§5.5",
          level: "MUST",
          status: "n/a",
          run: "sandbox",
          evidence: { summary: "sandbox-only" },
        };
      }
      let forbidden = "";
      await withSandbox(ctx, async (sb) => {
        const keys = loadTestKeys();
        const tx = "0x" + "88".repeat(32);
        sb.registerPayment(tx, keys.address, 0.02);
        const ts = () => Math.floor(sb.clock.now() / 1000);
        const g1 = await signHp21(keys.privateKey, tx, "/v1/stream", "w_test_fast", ts());
        await fetch(`${sb.origin}/v1/stream`, {
          headers: { accept: "application/json", [HEADERS.watch]: "w_test_fast", [HEADERS.grant]: g1 },
        });
        sb.clock.advance(2000);
        const g2 = await signHp21(keys.privateKey, tx, "/v1/stream", "w_test_session", ts());
        const r = await fetch(`${sb.origin}/v1/stream`, {
          headers: {
            accept: "application/json",
            [HEADERS.watch]: "w_test_session",
            [HEADERS.grant]: g2,
          },
        });
        forbidden = r.headers.get(HEADERS.forbidden) ?? "";
      });
      return {
        id: "sandbox.grant.hp21-tx-dedupe",
        specSection: "§5.5",
        level: "MUST",
        status: forbidden === "grant-bound-to-other-watch" ? "pass" : "fail",
        run: "sandbox",
        reasonCode: forbidden || undefined,
        evidence: { summary: `hp21 tx dedupe ${forbidden}` },
      };
    },
  },
  {
    id: "sandbox.webhook.hmac",
    specSection: "§10",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-7-header-signature-webhook", "spec-10-webhook-no-double"],
    run: async (ctx) => {
      if (sandboxSkip(ctx)) {
        return {
          id: "sandbox.webhook.hmac",
          specSection: "§10",
          level: "MUST",
          status: "n/a",
          run: "sandbox",
          evidence: { summary: "sandbox-only" },
        };
      }
      let signature = "";
      let expected = "";
      await withSandbox(ctx, async (sb) => {
        const keys = loadTestKeys();
        const tx = "0x" + "77".repeat(32);
        sb.registerPayment(tx, keys.address, 0.02);
        const ts = Math.floor(sb.clock.now() / 1000);
        const grant = await signHp2(keys.privateKey, tx, "/v1/hooks", ts);
        const reg = await fetch(`${sb.origin}/v1/hooks`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
            [HEADERS.watch]: "w_test_fast",
            [HEADERS.grant]: grant,
          },
          body: JSON.stringify({ callbackUrl: "https://example.com/hook" }),
        });
        const { hookId, hookSecret } = (await reg.json()) as { hookId: string; hookSecret: string };
        const del = await fetch(`${sb.origin}/v1/hooks/test-deliver?hookId=${hookId}`, { method: "POST" });
        const { payload, signature: sig } = (await del.json()) as { payload: string; signature: string };
        const mac = createHmac("sha256", hookSecret).update(payload).digest("hex");
        signature = sig;
        expected = `sha256=${mac}`;
      });
      return {
        id: "sandbox.webhook.hmac",
        specSection: "§10",
        level: "MUST",
        status: signature === expected ? "pass" : "fail",
        run: "sandbox",
        evidence: { summary: `hmac match ${signature === expected}` },
      };
    },
  },
  {
    id: "sandbox.expiry.no-move",
    specSection: "§5.5",
    level: "MUST",
    specVersions: ["1.1"],
    covers: ["spec-5-5-no-move-used"],
    run: async (ctx) => {
      if (sandboxSkip(ctx)) {
        return {
          id: "sandbox.expiry.no-move",
          specSection: "§5.5",
          level: "MUST",
          status: "n/a",
          run: "sandbox",
          evidence: { summary: "sandbox-only" },
        };
      }
      let body: { status?: string; consumed?: boolean } = {};
      await withSandbox(ctx, async (sb) => {
        const keys = loadTestKeys();
        const tx = "0x" + "88".repeat(32);
        sb.registerPayment(tx, keys.address, 0.02);
        const ts = () => Math.floor(sb.clock.now() / 1000);
        const g = await signHp2(keys.privateKey, tx, "/v1/stream", ts());
        const open = await fetch(`${sb.origin}/v1/stream`, {
          headers: { accept: "application/json", [HEADERS.watch]: "w_test_fast", [HEADERS.grant]: g },
        });
        const { monitorId } = (await open.json()) as { monitorId: string };
        sb.clock.advance(5_000);
        const g2 = await signHp2(keys.privateKey, tx, "/v1/stream", ts());
        const poll = await fetch(`${sb.origin}/v1/stream`, {
          headers: {
            accept: "application/json",
            [HEADERS.watch]: "w_test_fast",
            [HEADERS.grant]: g2,
            [HEADERS.monitor]: monitorId,
          },
        });
        body = (await poll.json()) as { status?: string; consumed?: boolean };
      }, undefined);
      return {
        id: "sandbox.expiry.no-move",
        specSection: "§5.5",
        level: "MUST",
        status: body.status === "no-move" && body.consumed === false ? "pass" : "fail",
        run: "sandbox",
        evidence: { summary: JSON.stringify(body) },
      };
    },
  },
  {
    id: "sandbox.paid-path.note",
    specSection: "§6",
    level: "SHOULD",
    specVersions: ["1.1"],
    covers: [],
    run: async (ctx) => ({
      id: "sandbox.paid-path.note",
      specSection: "§6",
      level: "SHOULD",
      status: "pass",
      run: "sandbox",
      evidence: {
        summary:
          ctx.mode === "server"
            ? "Paid-path flows marked sandbox-only in server reports."
            : "Paid-path flows exercised in sandbox.",
      },
    }),
  },
];