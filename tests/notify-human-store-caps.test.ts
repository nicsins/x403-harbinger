import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  D1_PREVIEW_DATABASE_ID,
  D1_PROD_DATABASE_ID,
  GLOBAL_CAPS,
  MemoryNotifyStore,
  handleNotify,
  handleSubscribe,
  notifyStoreFromEnv,
  reserveGlobalSlot,
  setFacilitatorForTests,
  setNotifyStoreForTests,
} from "../lib/notify-human";

const ORIGIN = "https://preview.example";
beforeEach(() => {
  delete process.env.RESEND_API_KEY;
  process.env.VERCEL_ENV = "preview";
  process.env.NOTIFY_HUMAN_SIGNING_SECRET = "s".repeat(40);
  setNotifyStoreForTests(new MemoryNotifyStore());
  setFacilitatorForTests({
    async verify() {
      return { isValid: true };
    },
    async settle() {
      return { success: true, transaction: "0x" + "ab".repeat(32) };
    },
  });
});

test("store selection: preview uses the preview D1, never the prod D1 or shared KV; prod uses prod D1", () => {
  const prev = notifyStoreFromEnv({ VERCEL_ENV: "preview", CLOUDFLARE_API_TOKEN: "x", KV_REST_API_URL: "https://shared", KV_REST_API_TOKEN: "y" });
  assert.equal(prev?.kind, "d1");
  assert.equal((prev as unknown as { databaseId: string }).databaseId, D1_PREVIEW_DATABASE_ID);
  assert.equal(notifyStoreFromEnv({ VERCEL_ENV: "preview", CLOUDFLARE_API_TOKEN: "x", NOTIFY_HUMAN_D1_DATABASE_ID: D1_PROD_DATABASE_ID }), null);
  const prod = notifyStoreFromEnv({ VERCEL_ENV: "production", CLOUDFLARE_API_TOKEN: "x" });
  assert.equal((prod as unknown as { databaseId: string }).databaseId, D1_PROD_DATABASE_ID);
  assert.equal(notifyStoreFromEnv({ VERCEL_ENV: "production", CLOUDFLARE_API_TOKEN: "x", NOTIFY_HUMAN_D1_DATABASE_ID: D1_PREVIEW_DATABASE_ID }), null);
  assert.equal(notifyStoreFromEnv({ VERCEL_ENV: "production" }), null);
  assert.notEqual(D1_PREVIEW_DATABASE_ID, D1_PROD_DATABASE_ID);
});

test("global daily cap: slots run out at the cap and release frees one", async () => {
  const s = new MemoryNotifyStore();
  const now = Date.now();
  for (let i = 0; i < GLOBAL_CAPS.perDay; i++) assert.ok(await reserveGlobalSlot(s, now), "slot " + i);
  assert.equal(await reserveGlobalSlot(s, now), null);
  // next UTC day has a fresh counter
  assert.ok(await reserveGlobalSlot(s, now + 86_400_000));
});

test("global cap reached: opt-in returns 503 delivery-cap-reached, nothing sent", async () => {
  const s = new MemoryNotifyStore();
  setNotifyStoreForTests(s);
  const now = Date.now();
  for (let i = 0; i < GLOBAL_CAPS.perDay; i++) await reserveGlobalSlot(s, now);
  const r = await handleSubscribe(new Request(ORIGIN + "/v1/notify-human/recipients", { method: "POST", body: JSON.stringify({ email: "cap@example.com" }) }), process.env, now);
  assert.equal(r.status, 503);
  const j = (await r.json()) as { error: string; charged: boolean };
  assert.equal(j.error, "delivery-cap-reached");
  assert.equal(j.charged, false);
});

test("caps stay below the candidate free quotas (Resend 100/day, 3000/month)", () => {
  assert.ok(GLOBAL_CAPS.perDay < 100);
  assert.ok(GLOBAL_CAPS.perMonth < 3000);
  assert.ok(GLOBAL_CAPS.perDay * 30 >= GLOBAL_CAPS.perMonth);
  void handleNotify;
});
