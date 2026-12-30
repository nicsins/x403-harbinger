#!/usr/bin/env node
/**
 * Compare unpaid discovery (+ stream 403 grant block) between two origins.
 * Expect identical payloads after removing citation and hp2.1 transition fields.
 *
 *   node examples/harness-diff-unpaid.mjs <previewOrigin> <prodOrigin>
 */
import assert from "node:assert/strict";
import { liveGetJson } from "./live-fetch.mjs";

const [previewOrigin, prodOrigin] = process.argv.slice(2);
if (!previewOrigin || !prodOrigin) {
  console.error("Usage: node examples/harness-diff-unpaid.mjs <preview> <prod>");
  process.exit(2);
}

async function discovery(origin) {
  const { r, body } = await liveGetJson(origin, "/.well-known/harbinger");
  assert.equal(r.status, 200);
  return body;
}

async function streamChallenge(origin) {
  const { r, body } = await liveGetJson(origin, "/v1/stream", { "X-Harbinger-Watch": "w_btc_10_1h" });
  assert.equal(r.status, 403);
  return { body, deliveryHeader: r.headers.get("x-harbinger-delivery") };
}

function stripGrantCompat(grant) {
  if (!grant || typeof grant !== "object") return grant;
  const g = structuredClone(grant);
  delete g.schemes;
  delete g.preferred;
  delete g.hp21;
  delete g.transition;
  return g;
}

function stripDiscCompat(d) {
  const o = structuredClone(d);
  delete o.citation;
  delete o.spec;
  o.grant = stripGrantCompat(o.grant);
  return o;
}

const [prevD, prodD] = await Promise.all([discovery(previewOrigin), discovery(prodOrigin)]);
const [prevC, prodC] = await Promise.all([streamChallenge(previewOrigin), streamChallenge(prodOrigin)]);

assert.deepEqual(stripDiscCompat(prevD), stripDiscCompat(prodD), "discovery differs beyond citation/grant transition fields");
assert.deepEqual(
  stripGrantCompat(prevC.body.grant),
  stripGrantCompat(prodC.body.grant),
  "stream 403 grant block differs beyond transition fields",
);

const citationDiff = prevD.citation !== prodD.citation;
const deliveryHeaderDiff = prevC.deliveryHeader !== prodC.deliveryHeader;
const agentmailPaused =
  prevD.notify?.agentmail?.status === "paused" || prodD.notify?.agentmail?.status === "paused";
console.log(JSON.stringify({
  ok: true,
  preview: previewOrigin,
  prod: prodOrigin,
  citationChanged: citationDiff,
  previewCitation: prevD.citation,
  prodCitation: prodD.citation,
  deliveryHeader: {
    preview: prevC.deliveryHeader,
    prod: prodC.deliveryHeader,
    changed: deliveryHeaderDiff,
    expectedWhenAgentmailPaused: agentmailPaused,
    previewOmitsAgentmail: prevC.deliveryHeader ? !prevC.deliveryHeader.includes("agentmail") : null,
  },
  previewGrantAdditive: {
    schemes: prevD.grant?.schemes,
    preferred: prevD.grant?.preferred,
    hasHp21: Boolean(prevD.grant?.hp21),
    transitionNote: prevD.grant?.transition?.hp2?.note?.slice(0, 80),
  },
  prodGrantScheme: prodD.grant?.scheme,
}, null, 2));