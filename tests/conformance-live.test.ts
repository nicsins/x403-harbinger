/**
 * Live conformance (unpaid paths only). No grants, no spends.
 * Skip: HARBINGER_SKIP_LIVE=1 or unreachable HARBINGER_LIVE_ORIGIN.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";

const ORIGIN = (process.env.HARBINGER_LIVE_ORIGIN ?? "https://www.x403-harbinger.com").replace(/\/$/, "");
const SKIP = process.env.HARBINGER_SKIP_LIVE === "1";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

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

describe("live conformance (unpaid)", { skip: SKIP }, () => {
  test("discovery shape, payTo, hp2, USDC", async () => {
    if (!(await reachable())) return test.skip("live origin unreachable from this runner");
    const r = await fetch(`${ORIGIN}/.well-known/harbinger`, { headers: { accept: "application/json" } });
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-type") ?? "", /vnd\.x403\.harbinger\+json/);
    const d = (await r.json()) as Record<string, unknown>;
    assert.equal(d.protocol, "x403-HARBINGER/1.0");
    assert.match(String(d.payTo), /^0x[0-9a-fA-F]{40}$/);
    const grant = d.grant as Record<string, unknown>;
    assert.equal(grant.scheme, "hp2");
    assert.equal(String(grant.usdc).toLowerCase(), USDC.toLowerCase());
    assert.equal(String(grant.payTo).toLowerCase(), String(d.payTo).toLowerCase());
    const sig = grant.signature as Record<string, unknown>;
    assert.equal(sig.maxSkewSeconds, 300);
  });

  test("stream 403 grant-required challenge headers", async () => {
    if (!(await reachable())) return test.skip("live origin unreachable from this runner");
    const r = await fetch(`${ORIGIN}/v1/stream`, {
      headers: { accept: "application/json", "X-Harbinger-Watch": "w_btc_10_1h" },
    });
    assert.equal(r.status, 403);
    assert.equal(r.headers.get("X-Harbinger-Forbidden"), "grant-required");
    assert.equal(r.headers.get("X-Harbinger-Version"), "x403-HARBINGER/1.0");
    assert.ok(r.headers.get("X-Harbinger-Watch"));
    assert.ok(r.headers.get("X-Harbinger-Price"));
    const body = (await r.json()) as Record<string, unknown>;
    assert.equal(body.forbidden, "grant-required");
    assert.equal(String(body.payTo).toLowerCase(), String(body.payTo).toLowerCase());
    assert.equal(body.asset, "USDC");
    assert.ok(body.grant);
    assert.notEqual(r.status, 402);
  });

  test("watches public JSON", async () => {
    if (!(await reachable())) return test.skip("live origin unreachable from this runner");
    const r = await fetch(`${ORIGIN}/v1/watches`, { headers: { accept: "application/json" } });
    assert.equal(r.status, 200);
    const body = (await r.json()) as { watches?: unknown[] };
    assert.ok(Array.isArray(body.watches) && body.watches.length > 0);
  });

  test("agentmail notify paused in discovery", async () => {
    if (!(await reachable())) return test.skip("live origin unreachable from this runner");
    const d = (await fetch(`${ORIGIN}/.well-known/harbinger`).then((x) => x.json())) as {
      notify?: { agentmail?: { status?: string } };
    };
    const mail = d.notify?.agentmail;
    assert.equal(mail?.status, "paused");
  });
});