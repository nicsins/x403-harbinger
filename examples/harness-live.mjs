#!/usr/bin/env node
/**
 * (a) Live unpaid flow from IMPLEMENTER-GUIDE §1–§3 — one command, no spends.
 *
 *   HARBINGER_LIVE_ORIGIN=https://your-preview.vercel.app npm run test:examples:live
 *   HARBINGER_LIVE_ORIGIN=https://www.x403-harbinger.com npm run test:examples:live
 */
import assert from "node:assert/strict";
import { liveGetJson } from "./live-fetch.mjs";

const ORIGIN = (process.env.HARBINGER_LIVE_ORIGIN ?? "https://www.x403-harbinger.com").replace(/\/$/, "");
const WATCH = process.env.HARBINGER_LIVE_WATCH ?? "w_btc_10_1h";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

let failed = 0;
const ok = (name) => console.log(`OK ${name}`);
const fail = (name, err) => {
  console.error(`FAIL ${name}:`, err);
  failed++;
};

async function getJson(path, headers = {}) {
  return liveGetJson(ORIGIN, path, headers);
}

console.log(`live examples harness origin=${ORIGIN} watch=${WATCH}`);

try {
  const { r: discR, body: disc } = await getJson("/.well-known/harbinger");
  assert.equal(discR.status, 200);
  assert.match(discR.headers.get("content-type") ?? "", /vnd\.x403\.harbinger\+json/);
  assert.equal(disc.protocol, "x403-HARBINGER/1.0");
  assert.match(String(disc.payTo), /^0x[0-9a-fA-F]{40}$/);
  const grant = disc.grant;
  assert.equal(grant.scheme, "hp2");
  const strict = process.env.HARBINGER_LIVE_STRICT === "1";
  if (strict) {
    assert.equal(grant.preferred, "hp2.1");
    assert.deepEqual(grant.schemes, ["hp2.1", "hp2"]);
    assert.equal(grant.hp21?.scheme, "hp2.1");
    assert.ok(grant.transition?.hp2?.note);
  }
  assert.equal(String(grant.usdc).toLowerCase(), USDC.toLowerCase());
  if (strict) assert.match(String(disc.citation), /X403-HP-2/);
  ok(strict ? "discovery shape (scheme hp2 + additive hp2.1) + citation" : "discovery shape (scheme hp2) + citation");
} catch (e) {
  fail("discovery", e);
}

try {
  const { r, body } = await getJson("/v1/stream", { "X-Harbinger-Watch": WATCH });
  assert.equal(r.status, 403);
  assert.equal(r.headers.get("X-Harbinger-Forbidden"), "grant-required");
  assert.equal(r.headers.get("X-Harbinger-Version"), "x403-HARBINGER/1.0");
  assert.ok(r.headers.get("X-Harbinger-Watch"));
  assert.ok(r.headers.get("X-Harbinger-Price"));
  assert.equal(body.forbidden, "grant-required");
  assert.equal(body.asset, "USDC");
  assert.ok(body.grant);
  assert.notEqual(r.status, 402);
  ok("stream 403 challenge (curl §2)");
} catch (e) {
  fail("stream 403", e);
}

try {
  const discPay = (await getJson("/.well-known/harbinger")).body.payTo;
  const chalPay = (
    await getJson("/v1/stream", { "X-Harbinger-Watch": WATCH })
  ).body.payTo;
  assert.equal(String(discPay).toLowerCase(), String(chalPay).toLowerCase());
  ok("payTo matches discovery vs challenge (§3)");
} catch (e) {
  fail("payTo match", e);
}

try {
  const { r, body } = await getJson("/v1/watches");
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(body.watches) && body.watches.length > 0);
  ok("watches public JSON");
} catch (e) {
  fail("watches", e);
}

if (failed) {
  console.error(`\n${failed} live check(s) failed`);
  process.exit(1);
}
console.log("\nAll live unpaid example checks passed.");