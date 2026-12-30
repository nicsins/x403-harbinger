/**
 * Live conformance (unpaid paths only). No grants, no spends.
 * Skips only when HARBINGER_SKIP_LIVE=1. Unreachable host fails unless CONFORMANCE_ALLOW_OFFLINE=1.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";

const ORIGIN = (process.env.HARBINGER_LIVE_ORIGIN ?? "https://www.x403-harbinger.com").replace(/\/$/, "");
const SKIP = process.env.HARBINGER_SKIP_LIVE === "1";
const ALLOW_OFFLINE = process.env.CONFORMANCE_ALLOW_OFFLINE === "1";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const WATCH = "w_btc_10_1h";

async function reachable(): Promise<boolean> {
  if (SKIP) return false;
  try {
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), 12_000);
    const r = await fetch(`${ORIGIN}/v1/tape`, { signal: c.signal, headers: { accept: "application/json" } });
    clearTimeout(t);
    return r.ok;
  } catch {
    return false;
  }
}

const isCi = process.env.CI === "true" || process.env.GITHUB_ACTIONS === "true";

async function liveGuard(): Promise<"run" | "skip" | "fail"> {
  if (SKIP) return "skip";
  const ok = await reachable();
  if (!ok && (isCi || !ALLOW_OFFLINE)) return "fail";
  if (!ok) return "skip";
  return "run";
}

describe("live conformance (unpaid)", { skip: SKIP }, () => {
  test("discovery shape, payTo, hp2, USDC", async () => {
    const g = await liveGuard();
    if (g === "skip") return test.skip("live host unreachable or HARBINGER_SKIP_LIVE");
    if (g === "fail") {
      throw new Error(
        isCi
          ? `live origin unreachable (${ORIGIN})`
          : `live origin unreachable (${ORIGIN}); set CONFORMANCE_ALLOW_OFFLINE=1 to allow skip`,
      );
    }
    const r = await fetch(`${ORIGIN}/.well-known/harbinger`, { headers: { accept: "application/json" } });
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-type") ?? "", /vnd\.x403\.harbinger\+json/);
    const d = (await r.json()) as Record<string, unknown>;
    assert.equal(d.protocol, "x403-HARBINGER/1.0");
    assert.match(String(d.payTo), /^0x[0-9a-fA-F]{40}$/);
    const grant = d.grant as Record<string, unknown>;
    assert.equal(grant.scheme, "hp2");
    if (grant.preferred !== undefined) assert.equal(grant.preferred, "hp2.1");
    if (grant.schemes !== undefined) assert.deepEqual(grant.schemes, ["hp2.1", "hp2"]);
    assert.equal(String(grant.usdc).toLowerCase(), USDC.toLowerCase());
    assert.equal(String(grant.payTo).toLowerCase(), String(d.payTo).toLowerCase());
    const sig = grant.signature as Record<string, unknown>;
    assert.equal(sig.maxSkewSeconds, 300);
  });

  test("stream 403 grant-required challenge headers", async () => {
    const g = await liveGuard();
    if (g === "skip") return test.skip("live host unreachable or HARBINGER_SKIP_LIVE");
    if (g === "fail") {
      throw new Error(
        isCi
          ? `live origin unreachable (${ORIGIN})`
          : `live origin unreachable (${ORIGIN}); set CONFORMANCE_ALLOW_OFFLINE=1 to allow skip`,
      );
    }
    const disc = (await fetch(`${ORIGIN}/.well-known/harbinger`).then((x) => x.json())) as {
      payTo: string;
      notify?: { agentmail?: { status?: string } };
    };
    const r = await fetch(`${ORIGIN}/v1/stream`, {
      headers: { accept: "application/json", "X-Harbinger-Watch": WATCH },
    });
    assert.equal(r.status, 403);
    assert.equal(r.headers.get("X-Harbinger-Forbidden"), "grant-required");
    assert.equal(r.headers.get("X-Harbinger-Version"), "x403-HARBINGER/1.0");
    assert.equal(r.headers.get("X-Harbinger-Watch"), WATCH);
    assert.ok(r.headers.get("X-Harbinger-Price"));
    const deliveryHdr = r.headers.get("X-Harbinger-Delivery") ?? "";
    assert.ok(deliveryHdr.length > 0);
    const agentmailPaused = disc.notify?.agentmail?.status === "paused";
    if (agentmailPaused) {
      const b7Compliant = !/agentmail/.test(deliveryHdr);
      const prodPreB7 =
        ORIGIN === "https://www.x403-harbinger.com" && deliveryHdr.includes("agentmail");
      assert.ok(
        b7Compliant || prodPreB7,
        `when AgentMail is paused, delivery should omit agentmail (B7) or match known pre-B7 prod; got ${deliveryHdr}`,
      );
    }
    const body = (await r.json()) as Record<string, unknown>;
    assert.equal(body.forbidden, "grant-required");
    assert.equal(body.watch, WATCH);
    assert.equal(String(body.payTo).toLowerCase(), String(disc.payTo).toLowerCase());
    assert.equal(body.asset, "USDC");
    assert.ok(body.grant);
    assert.notEqual(r.status, 402);
  });

  test("watches public JSON", async () => {
    const g = await liveGuard();
    if (g === "skip") return test.skip("live host unreachable or HARBINGER_SKIP_LIVE");
    if (g === "fail") {
      throw new Error(
        isCi
          ? `live origin unreachable (${ORIGIN})`
          : `live origin unreachable (${ORIGIN}); set CONFORMANCE_ALLOW_OFFLINE=1 to allow skip`,
      );
    }
    const r = await fetch(`${ORIGIN}/v1/watches`, { headers: { accept: "application/json" } });
    assert.equal(r.status, 200);
    const body = (await r.json()) as { watches?: unknown[] };
    assert.ok(Array.isArray(body.watches) && body.watches.length > 0);
  });

  test("agentmail notify paused in discovery", async () => {
    const g = await liveGuard();
    if (g === "skip") return test.skip("live host unreachable or HARBINGER_SKIP_LIVE");
    if (g === "fail") {
      throw new Error(
        isCi
          ? `live origin unreachable (${ORIGIN})`
          : `live origin unreachable (${ORIGIN}); set CONFORMANCE_ALLOW_OFFLINE=1 to allow skip`,
      );
    }
    const d = (await fetch(`${ORIGIN}/.well-known/harbinger`).then((x) => x.json())) as {
      notify?: { agentmail?: { status?: string } };
    };
    const mail = d.notify?.agentmail;
    assert.equal(mail?.status, "paused");
  });
});