import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  MemoryNotifyStore,
  handleConfirm,
  handleNotify,
  handleStubOutbox,
  handleSubscribe,
  handleUnsubscribe,
  setFacilitatorForTests,
  setNotifyStoreForTests,
  type Facilitator,
} from "../lib/notify-human";

const ORIGIN = "https://preview.example";
const SECRET = "s".repeat(40);
const previewEnv = { VERCEL_ENV: "preview", NOTIFY_HUMAN_SIGNING_SECRET: SECRET, HARBINGER_TEST_TOKEN: "t".repeat(24) };
const saved: Record<string, string | undefined> = {};
for (const k of ["VERCEL_ENV", "NOTIFY_HUMAN_SIGNING_SECRET", "HARBINGER_TEST_TOKEN", "NOTIFY_HUMAN_PROD_ENABLED"]) saved[k] = process.env[k];

let calls = { verify: 0, settle: 0 };
function fakeFacilitator(ok = true): Facilitator {
  return {
    async verify() {
      calls.verify++;
      return { isValid: ok, invalidReason: ok ? undefined : "bad-signature" };
    },
    async settle() {
      calls.settle++;
      return { success: ok, transaction: "0x" + "ab".repeat(32), payer: "0x" + "11".repeat(20), network: "eip155:8453" };
    },
  };
}

beforeEach(() => {
  delete process.env.RESEND_API_KEY;
  Object.assign(process.env, previewEnv);
  delete process.env.NOTIFY_HUMAN_PROD_ENABLED;
  setNotifyStoreForTests(new MemoryNotifyStore());
  calls = { verify: 0, settle: 0 };
  setFacilitatorForTests(fakeFacilitator());
});

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(ORIGIN + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });

async function outbox(to?: string) {
  const r = await handleStubOutbox(new Request(ORIGIN + "/v1/notify-human/stub-outbox" + (to ? "?to=" + encodeURIComponent(to) : ""), { headers: { authorization: "Bearer " + previewEnv.HARBINGER_TEST_TOKEN } }));
  assert.equal(r.status, 200);
  return ((await r.json()) as { messages: { kind: string; to: string; text: string; channel: string }[] }).messages;
}

function tokenFrom(text: string, path: string): string {
  const m = text.match(new RegExp(path + "\\?token=([A-Za-z0-9_.-]+)"));
  assert.ok(m, "token link missing");
  return m![1]!;
}

async function optIn(email: string, now = Date.now()) {
  const s = await handleSubscribe(post("/v1/notify-human/recipients", { email }), process.env, now);
  assert.equal(s.status, 202);
  const msgs = await outbox(email);
  const confirm = msgs.filter((m) => m.kind === "confirm").pop()!;
  const token = tokenFrom(confirm.text, "/v1/notify-human/confirm");
  const g = await handleConfirm(new Request(ORIGIN + "/v1/notify-human/confirm?token=" + token), process.env, now);
  assert.equal(g.status, 200);
  const c = await handleConfirm(new Request(ORIGIN + "/v1/notify-human/confirm?token=" + token, { method: "POST" }), process.env, now);
  assert.equal(c.status, 200);
  return token;
}

const payHeader = (nonce: string) =>
  Buffer.from(JSON.stringify({ x402Version: 2, accepted: { network: "eip155:8453", amount: "10000", payTo: "0xc22f9CAEBAc37fE72D5142f35f21f6696Ea9Ef69", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" }, payload: { authorization: { nonce, from: "0x" + "11".repeat(20) } } })).toString("base64");

let n = 0;
const paid = () => ({ "payment-signature": payHeader("nonce-" + ++n) });

test("unverified recipient: 403, no charge, no payment requested, nothing delivered", async () => {
  const r = await handleNotify(post("/v1/notify-human", { recipient: "stranger@example.com", message: "hi" }, paid()));
  assert.equal(r.status, 403);
  const j = (await r.json()) as { error: string; charged: boolean };
  assert.equal(j.error, "recipient-not-verified");
  assert.equal(j.charged, false);
  assert.equal(calls.verify + calls.settle, 0);
  assert.equal((await outbox()).length, 0);
});

test("pending (not yet confirmed) recipient is refused", async () => {
  await handleSubscribe(post("/v1/notify-human/recipients", { email: "pending@example.com" }));
  const r = await handleNotify(post("/v1/notify-human", { recipient: "pending@example.com", message: "hi" }));
  assert.equal(r.status, 403);
  assert.equal((await outbox("pending@example.com")).filter((m) => m.kind !== "confirm").length, 0);
});

test("GET confirm link alone does not opt in (mail scanners); POST does", async () => {
  await handleSubscribe(post("/v1/notify-human/recipients", { email: "scan@example.com" }));
  const token = tokenFrom((await outbox("scan@example.com"))[0]!.text, "/v1/notify-human/confirm");
  await handleConfirm(new Request(ORIGIN + "/v1/notify-human/confirm?token=" + token));
  const r = await handleNotify(post("/v1/notify-human", { recipient: "scan@example.com", message: "hi" }));
  assert.equal(r.status, 403);
});

test("tampered or wrong-purpose token is rejected", async () => {
  await handleSubscribe(post("/v1/notify-human/recipients", { email: "tamper@example.com" }));
  const token = tokenFrom((await outbox("tamper@example.com"))[0]!.text, "/v1/notify-human/confirm");
  const bad = token.slice(0, -2) + (token.endsWith("AA") ? "BB" : "AA");
  const r = await handleConfirm(new Request(ORIGIN + "/v1/notify-human/confirm?token=" + bad, { method: "POST" }));
  assert.equal(r.status, 400);
  const w = await handleUnsubscribe(new Request(ORIGIN + "/v1/notify-human/unsubscribe?token=" + token, { method: "POST" }));
  assert.equal(w.status, 400);
});

test("expired confirm token is rejected", async () => {
  const now = Date.now();
  await handleSubscribe(post("/v1/notify-human/recipients", { email: "exp@example.com" }), process.env, now);
  const token = tokenFrom((await outbox("exp@example.com"))[0]!.text, "/v1/notify-human/confirm");
  const r = await handleConfirm(new Request(ORIGIN + "/v1/notify-human/confirm?token=" + token, { method: "POST" }), process.env, now + 25 * 3600_000);
  assert.equal(r.status, 400);
});

test("verified recipient, unpaid: x402 v2 402 with payment requirements (body + PAYMENT-REQUIRED)", async () => {
  await optIn("ok@example.com");
  const r = await handleNotify(post("/v1/notify-human", { recipient: "ok@example.com", message: "disk 95%" }));
  assert.equal(r.status, 402);
  const j = (await r.json()) as { x402Version: number; accepts: Record<string, string>[] };
  assert.equal(j.x402Version, 2);
  const a = j.accepts[0]!;
  assert.equal(a.scheme, "exact");
  assert.equal(a.network, "eip155:8453");
  assert.equal(a.asset, "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
  assert.equal(a.payTo, "0xc22f9CAEBAc37fE72D5142f35f21f6696Ea9Ef69");
  assert.equal(a.amount, "10000");
  const h = r.headers.get("payment-required");
  assert.ok(h);
  assert.deepEqual(JSON.parse(Buffer.from(h!, "base64").toString()), j);
  assert.equal(calls.settle, 0);
});

test("paid alert is settled once and stub-delivered; payment replay refused", async () => {
  await optIn("paid@example.com");
  const hdr = paid();
  const r = await handleNotify(post("/v1/notify-human", { recipient: "paid@example.com", title: "Disk", message: "disk 95%", key: "disk" }, hdr));
  assert.equal(r.status, 200);
  const j = (await r.json()) as { delivered: boolean; charged: boolean; delivery: string };
  assert.equal(j.delivered, true);
  assert.equal(j.charged, true);
  assert.equal(j.delivery, "stubbed-preview");
  assert.ok(r.headers.get("payment-response"));
  assert.equal(calls.settle, 1);
  const alerts = (await outbox("paid@example.com")).filter((m) => m.kind === "alert");
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0]!.channel, "stub");
  assert.match(alerts[0]!.text, /unsubscribe\?token=/);
  // Same payment again for a different key: replay refused, nothing settled.
  const again = await handleNotify(post("/v1/notify-human", { recipient: "paid@example.com", message: "other", key: "other" }, hdr));
  assert.equal(again.status, 402);
  assert.equal(calls.settle, 1);
});

test("invalid payment: 402, nothing delivered", async () => {
  await optIn("bad@example.com");
  setFacilitatorForTests(fakeFacilitator(false));
  const r = await handleNotify(post("/v1/notify-human", { recipient: "bad@example.com", message: "x" }, paid()));
  assert.equal(r.status, 402);
  assert.equal((await outbox("bad@example.com")).filter((m) => m.kind === "alert").length, 0);
});

test("payment for a different payTo is refused before verify", async () => {
  await optIn("payto@example.com");
  const h = Buffer.from(JSON.stringify({ x402Version: 2, accepted: { payTo: "0x" + "22".repeat(20) }, payload: { authorization: { nonce: "z" } } })).toString("base64");
  const r = await handleNotify(post("/v1/notify-human", { recipient: "payto@example.com", message: "x" }, { "payment-signature": h }));
  assert.equal(r.status, 402);
  assert.equal(calls.verify, 0);
});

test("dedupe: repeat while active is suppressed and not charged; escalation delivers", async () => {
  await optIn("dd@example.com");
  assert.equal((await handleNotify(post("/v1/notify-human", { recipient: "dd@example.com", message: "down", key: "svc", severity: "warning" }, paid()))).status, 200);
  const rep = await handleNotify(post("/v1/notify-human", { recipient: "dd@example.com", message: "still down", key: "svc", severity: "warning" }, paid()));
  assert.equal(rep.status, 200);
  const rj = (await rep.json()) as { suppressed: boolean; reason: string; charged: boolean };
  assert.deepEqual([rj.suppressed, rj.reason, rj.charged], [true, "already-active", false]);
  const esc = await handleNotify(post("/v1/notify-human", { recipient: "dd@example.com", message: "worse", key: "svc", severity: "critical" }, paid()));
  assert.equal(((await esc.json()) as { kind: string }).kind, "escalation");
  assert.equal(calls.settle, 2);
});

test("occurrence id dedupe", async () => {
  await optIn("occ@example.com");
  await handleNotify(post("/v1/notify-human", { recipient: "occ@example.com", message: "a", key: "k", occurrence: "evt-1" }, paid()));
  await handleNotify(post("/v1/notify-human", { recipient: "occ@example.com", message: "r", key: "k", kind: "resolved" }, paid()));
  const dup = await handleNotify(post("/v1/notify-human", { recipient: "occ@example.com", message: "a", key: "k", occurrence: "evt-1" }, paid()));
  assert.equal(((await dup.json()) as { reason: string }).reason, "duplicate-occurrence");
});

test("resolved notice after a delivered alert; cooldown blocks quick re-alert; ignored when nothing active", async () => {
  await optIn("res@example.com");
  const now = Date.now();
  await handleNotify(post("/v1/notify-human", { recipient: "res@example.com", message: "down", key: "svc" }, paid()), process.env, now);
  const res = await handleNotify(post("/v1/notify-human", { recipient: "res@example.com", message: "back", key: "svc", kind: "resolved" }, paid()), process.env, now + 1000);
  assert.equal(((await res.json()) as { kind: string }).kind, "resolved");
  assert.equal((await outbox("res@example.com")).filter((m) => m.kind === "resolved").length, 1);
  const cd = await handleNotify(post("/v1/notify-human", { recipient: "res@example.com", message: "down again", key: "svc" }, paid()), process.env, now + 60_000);
  const cj = (await cd.json()) as { reason: string; charged: boolean };
  assert.equal(cj.reason, "cooldown");
  assert.equal(cj.charged, false);
  const later = await handleNotify(post("/v1/notify-human", { recipient: "res@example.com", message: "down again", key: "svc" }, paid()), process.env, now + 16 * 60_000);
  assert.equal(((await later.json()) as { delivered: boolean }).delivered, true);
  const none = await handleNotify(post("/v1/notify-human", { recipient: "res@example.com", key: "nothing", kind: "resolved" }, paid()), process.env, now + 17 * 60_000);
  assert.equal(((await none.json()) as { reason: string }).reason, "no-active-alert");
});

test("per-recipient hourly limit: 6th delivered notice in an hour is suppressed, not charged", async () => {
  await optIn("rl@example.com");
  const now = Date.now();
  for (let i = 0; i < 5; i++) {
    const r = await handleNotify(post("/v1/notify-human", { recipient: "rl@example.com", message: "m" + i, key: "k" + i }, paid()), process.env, now + i);
    assert.equal(((await r.json()) as { delivered: boolean }).delivered, true, "delivery " + i);
  }
  const sixth = await handleNotify(post("/v1/notify-human", { recipient: "rl@example.com", message: "m6", key: "k6" }, paid()), process.env, now + 10);
  const j = (await sixth.json()) as { reason: string; charged: boolean };
  assert.equal(j.reason, "recipient-hourly-limit");
  assert.equal(j.charged, false);
  assert.equal(calls.settle, 5);
});

test("unsubscribe stops delivery; later alerts get 403 uncharged", async () => {
  await optIn("un@example.com");
  await handleNotify(post("/v1/notify-human", { recipient: "un@example.com", message: "m", key: "a" }, paid()));
  const alert = (await outbox("un@example.com")).find((m) => m.kind === "alert")!;
  const tok = tokenFrom(alert.text, "/v1/notify-human/unsubscribe");
  assert.equal((await handleUnsubscribe(new Request(ORIGIN + "/v1/notify-human/unsubscribe?token=" + tok))).status, 200);
  assert.equal((await handleUnsubscribe(new Request(ORIGIN + "/v1/notify-human/unsubscribe?token=" + tok, { method: "POST" }))).status, 200);
  const before = calls.settle;
  const r = await handleNotify(post("/v1/notify-human", { recipient: "un@example.com", message: "m", key: "b" }, paid()));
  assert.equal(r.status, 403);
  assert.equal(((await r.json()) as { error: string }).error, "recipient-unsubscribed");
  assert.equal(calls.settle, before);
});

test("opt-in requests are capped per recipient per day and answer generically", async () => {
  const now = Date.now();
  const seen: string[] = [];
  for (let i = 0; i < 5; i++) {
    const r = await handleSubscribe(post("/v1/notify-human/recipients", { email: "cap@example.com" }), process.env, now + i);
    assert.equal(r.status, 202);
    seen.push(await r.text());
  }
  assert.equal(new Set(seen).size, 1);
  assert.equal((await outbox("cap@example.com")).length, 3);
  await optIn("ver@example.com");
  const before = (await outbox("ver@example.com")).length;
  await handleSubscribe(post("/v1/notify-human/recipients", { email: "ver@example.com" }));
  assert.equal((await outbox("ver@example.com")).length, before);
});

test("validation: bad email, secret-looking text, oversized body", async () => {
  assert.equal((await handleNotify(post("/v1/notify-human", { recipient: "nope", message: "x" }))).status, 400);
  await optIn("v@example.com");
  const s = await handleNotify(post("/v1/notify-human", { recipient: "v@example.com", message: "api_key = ABCDEFGHIJKLMNOP" }));
  assert.equal(s.status, 400);
  const big = await handleNotify(post("/v1/notify-human", JSON.stringify({ recipient: "v@example.com", message: "x".repeat(17 * 1024) })));
  assert.equal(big.status, 413);
});

test("production: every notify-human handler returns 404", async () => {
  process.env.VERCEL_ENV = "production";
  assert.equal((await handleNotify(post("/v1/notify-human", { recipient: "p@example.com", message: "x" }))).status, 404);
  assert.equal((await handleSubscribe(post("/v1/notify-human/recipients", { email: "p@example.com" }))).status, 404);
  assert.equal((await handleConfirm(new Request(ORIGIN + "/v1/notify-human/confirm?token=x"))).status, 404);
  assert.equal((await handleUnsubscribe(new Request(ORIGIN + "/v1/notify-human/unsubscribe?token=x"))).status, 404);
  assert.equal((await handleStubOutbox(new Request(ORIGIN + "/v1/notify-human/stub-outbox", { headers: { authorization: "Bearer " + previewEnv.HARBINGER_TEST_TOKEN } }))).status, 404);
});

test("stub outbox requires the preview test token", async () => {
  assert.equal((await handleStubOutbox(new Request(ORIGIN + "/v1/notify-human/stub-outbox"))).status, 403);
});
