import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  GLOBAL_CAPS,
  MemoryNotifyStore,
  deliveryMode,
  handleConfirm,
  handleNotify,
  handleSubscribe,
  handleUnsubscribe,
  reserveGlobalSlot,
  setFacilitatorForTests,
  setNotifyStoreForTests,
} from "../lib/notify-human";

const ORIGIN = "https://preview.example";
const TEST_TO = "zilla@x402-micro-pay.com";
const originalFetch = globalThis.fetch;
let store: MemoryNotifyStore;
let events: string[];
let emails: { from: string; to: string[]; reply_to: string; subject: string; text: string; headers?: Record<string, string> }[];
let mode: "ok" | "http" | "quota" | "network" | "malformed";
let seq = 0;

beforeEach(() => {
  process.env.VERCEL_ENV = "preview";
  process.env.NOTIFY_HUMAN_SIGNING_SECRET = "s".repeat(40);
  process.env.RESEND_API_KEY = "mock-resend-test-value";
  delete process.env.NOTIFY_HUMAN_PROD_ENABLED;
  store = new MemoryNotifyStore();
  setNotifyStoreForTests(store);
  events = [];
  emails = [];
  mode = "ok";
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    assert.equal(String(input), "https://api.resend.com/emails");
    assert.equal(init?.method, "POST");
    const h = new Headers(init?.headers);
    assert.equal(h.get("authorization"), "Bearer mock-resend-test-value");
    assert.equal(h.get("content-type"), "application/json");
    assert.ok(h.get("idempotency-key"));
    events.push("send");
    if (mode === "network") throw new Error("mock network failure");
    if (mode === "http") return Response.json({ message: "mock rejection" }, { status: 500 });
    if (mode === "quota") return Response.json({ name: "daily_quota_exceeded" }, { status: 429 });
    if (mode === "malformed") return Response.json({}, { status: 200 });
    emails.push(JSON.parse(String(init?.body)));
    return Response.json({ id: "mock-email-" + ++seq });
  }) as typeof fetch;
  setFacilitatorForTests({
    async verify() {
      events.push("verify");
      return { isValid: true };
    },
    async settle() {
      events.push("settle");
      return { success: true, transaction: "0x" + "ab".repeat(32), network: "eip155:8453" };
    },
  });
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  delete process.env.RESEND_API_KEY;
  delete process.env.NOTIFY_HUMAN_PROD_ENABLED;
  setNotifyStoreForTests(null);
  setFacilitatorForTests(null);
});

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return new Request(ORIGIN + path, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}
function payment() {
  return {
    "payment-signature": Buffer.from(JSON.stringify({
      x402Version: 2,
      payload: { authorization: { nonce: "resend-test-" + ++seq, from: "0x" + "11".repeat(20) } },
    })).toString("base64"),
  };
}
function link(text: string, action: string): string {
  const m = text.match(new RegExp("https://preview\\.example/v1/notify-human/" + action + "\\?token=[A-Za-z0-9_.-]+"));
  assert.ok(m, "missing " + action + " link");
  return m![0];
}
async function optIn(to = TEST_TO) {
  const r = await handleSubscribe(post("/v1/notify-human/recipients", { email: to }));
  assert.equal(r.status, 202);
  const source = to === TEST_TO && emails.length ? emails[emails.length - 1]!.text : (await store.list<{ text: string }>("nh:outbox")).pop()!.text;
  const c = await handleConfirm(new Request(link(source, "confirm"), { method: "POST" }));
  assert.equal(c.status, 200);
}
async function counts() {
  const iso = new Date().toISOString();
  const d = await store.get<number>("nh:cap:day:" + iso.slice(0, 10));
  const m = await store.get<number>("nh:cap:month:" + iso.slice(0, 7));
  return [d ?? 0, m ?? 0];
}
function alert(extra: Record<string, unknown> = {}, paid = true) {
  return handleNotify(post("/v1/notify-human", { recipient: TEST_TO, title: "Disk", message: "Disk is full", key: "disk", ...extra }, paid ? payment() : {}));
}

test("Resend sends confirmation, alert, escalation and resolved emails with sender, reply-to and unsubscribe", async () => {
  assert.equal(deliveryMode(), "resend");
  await optIn();
  const confirm = emails[0]!;
  assert.ok(link(confirm.text, "unsubscribe"));
  assert.equal(await store.list("nh:outbox").then((x: { text: string }[]) => x.some((m) => m.text.includes("token="))), false);

  events = [];
  const a = await alert();
  assert.equal(a.status, 200);
  const aj = await a.json() as { charged: boolean; delivered: boolean };
  assert.equal(aj.charged, true);
  assert.equal(aj.delivered, true);
  assert.deepEqual(events, ["verify", "send", "settle"]);

  events = [];
  assert.equal((await alert({ severity: "critical" })).status, 200);
  assert.deepEqual(events, ["verify", "send", "settle"]);
  events = [];
  assert.equal((await alert({ kind: "resolved", message: "Disk is fine" })).status, 200);
  assert.deepEqual(events, ["verify", "send", "settle"]);

  assert.equal(emails.length, 4);
  assert.match(emails[1]!.subject, /\[WARNING\]/);
  assert.match(emails[2]!.subject, /\[ESCALATED\]/);
  assert.match(emails[3]!.subject, /\[RESOLVED\]/);
  for (const e of emails) {
    assert.equal(e.from, "Harbinger <alerts@x402-micro-pay.com>");
    assert.equal(e.reply_to, "zilla@x402-micro-pay.com");
    assert.deepEqual(e.to, [TEST_TO]);
    const u = link(e.text, "unsubscribe");
    assert.equal(e.headers?.["List-Unsubscribe"], "<" + u + ">");
    assert.equal(e.headers?.["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
  }
  assert.deepEqual(await counts(), [4, 4]);

  const u = link(emails[3]!.text, "unsubscribe");
  assert.equal((await handleUnsubscribe(new Request(u, { method: "POST" }))).status, 200);
  assert.equal((await alert({ key: "after" })).status, 403);
  assert.equal(emails.length, 4);
});

test("without RESEND_API_KEY delivery remains stubbed and Resend is not called", async () => {
  delete process.env.RESEND_API_KEY;
  assert.equal(deliveryMode(), "stub");
  await optIn();
  const r = await alert();
  assert.equal(r.status, 200);
  assert.equal((await r.json() as { delivery: string }).delivery, "stubbed-preview");
  assert.equal(emails.length, 0);
  assert.equal(events.includes("send"), false);
  process.env.RESEND_API_KEY = "  ";
  assert.equal(deliveryMode(), "stub");
});

for (const failure of ["http", "quota", "network", "malformed"] as const) {
  test("Resend " + failure + " failure releases caps, does not settle, and allows a later alert", async () => {
    await optIn();
    assert.deepEqual(await counts(), [1, 1]);
    mode = failure;
    events = [];
    const r = await alert({ occurrence: "same-event" });
    assert.equal(r.status, 502);
    const j = await r.json() as { error: string; charged: boolean; delivered: boolean };
    assert.deepEqual([j.error, j.charged, j.delivered], ["delivery-failed", false, false]);
    assert.deepEqual(events, ["verify", "send"]);
    assert.equal(r.headers.get("payment-response"), null);
    assert.deepEqual(await counts(), [1, 1]);

    mode = "ok";
    const retry = await alert({ occurrence: "same-event" });
    assert.equal(retry.status, 200);
    assert.equal((await retry.json() as { delivered: boolean }).delivered, true);
    assert.deepEqual(await counts(), [2, 2]);

    mode = failure;
    events = [];
    const resolved = await alert({ kind: "resolved", message: "Fixed" });
    assert.equal(resolved.status, 502);
    assert.deepEqual(events, ["verify", "send"]);
    assert.deepEqual(await counts(), [2, 2]);
    mode = "ok";
    assert.equal((await alert({ kind: "resolved", message: "Fixed" })).status, 200);
    assert.match(emails[emails.length - 1]!.subject, /\[RESOLVED\]/);
  });
}

test("failed Resend confirmation releases caps and leaves recipient unverified", async () => {
  mode = "http";
  const r = await handleSubscribe(post("/v1/notify-human/recipients", { email: TEST_TO }));
  assert.equal(r.status, 502);
  assert.equal((await r.json() as { charged: boolean }).charged, false);
  assert.deepEqual(await counts(), [0, 0]);
  assert.equal((await alert()).status, 403);
  mode = "ok";
  await optIn();
  assert.deepEqual(await counts(), [1, 1]);
});

test("invalid or missing payment does not send a Resend alert", async () => {
  await optIn();
  events = [];
  assert.equal((await alert({}, false)).status, 402);
  assert.deepEqual(events, []);
  setFacilitatorForTests({
    async verify() { return { isValid: false }; },
    async settle() { throw new Error("must not settle"); },
  });
  assert.equal((await alert()).status, 402);
  assert.equal(emails.length, 1);
  assert.deepEqual(await counts(), [1, 1]);
});

test("Resend delivery respects global daily and monthly caps before sending or charging", async () => {
  await optIn();
  const iso = new Date().toISOString();
  await store.set("nh:cap:day:" + iso.slice(0, 10), GLOBAL_CAPS.perDay);
  events = [];
  const day = await alert();
  assert.equal(day.status, 503);
  assert.equal((await day.json() as { charged: boolean }).charged, false);
  assert.deepEqual(events, []);

  await store.set("nh:cap:day:" + iso.slice(0, 10), 1);
  await store.set("nh:cap:month:" + iso.slice(0, 7), GLOBAL_CAPS.perMonth);
  const month = await alert();
  assert.equal(month.status, 503);
  assert.equal((await month.json() as { charged: boolean }).charged, false);
  assert.equal(await reserveGlobalSlot(store, Date.now()), null);
  assert.deepEqual(events, []);
  assert.equal(emails.length, 1);
  assert.deepEqual(GLOBAL_CAPS, { perDay: 80, perMonth: 2400 });
});

test("preview with Resend key stubs every recipient except the designated test address", async () => {
  await optIn();
  const other = "other@example.com";
  await optIn(other);
  const r = await alert({ recipient: other });
  assert.equal(r.status, 200);
  assert.equal((await r.json() as { delivery: string }).delivery, "stubbed-preview");
  assert.equal(emails.length, 1);
});

test("production remains disabled even when Resend key exists", async () => {
  process.env.VERCEL_ENV = "production";
  assert.equal((await handleSubscribe(post("/v1/notify-human/recipients", { email: TEST_TO }))).status, 404);
  assert.equal((await alert()).status, 404);
  assert.deepEqual(events, []);
});
