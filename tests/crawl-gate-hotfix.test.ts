import { test } from "node:test";
import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { hp21Message, isValidGrant } from "../lib/grant";
import { MemoryGrantStore, type GrantStore } from "../lib/grant-store";
import { synthTx, transferLog, mockRpc, addrTopic, PAY_TO_TOPIC, USDC, withEnv } from "./helpers";

const TX = synthTx(0x7103);
const ZERO_SIG = "0x" + "0".repeat(130);
const CRAWL_ROUTE = "/v1/watches";
const WATCH = "w_btc_10_1h";
const NOW = Date.parse("2026-10-21T23:00:00Z");
const payer = privateKeyToAccount(generatePrivateKey());

test("crawl gate rejects hp2.1 with a zero signature", async () => {
  const restore = withEnv({ HP1_SUNSET: "2099-01-01T00:00:00Z" });
  try {
    assert.equal(
      await isValidGrant(`hp2.1.${TX}.${Math.floor(NOW / 1000)}.${ZERO_SIG}`, {
        store: new MemoryGrantStore(),
        route: CRAWL_ROUTE,
        watchId: WATCH,
      }),
      false,
    );
  } finally {
    restore();
  }
});

test("crawl gate rejects legacy hp2 / hp1 / demo / empty", async () => {
  const restore = withEnv({ HP1_SUNSET: "2099-01-01T00:00:00Z", VERCEL_ENV: "production" });
  const store = new MemoryGrantStore();
  const ts = Math.floor(NOW / 1000);
  try {
    for (const raw of [`hp2.${TX}.${ts}.${ZERO_SIG}`, `hp1.${TX}`, "hp1.demo", "", null, undefined]) {
      assert.equal(await isValidGrant(raw as string | null | undefined, { store, route: CRAWL_ROUTE }), false);
    }
  } finally {
    restore();
  }
});

test("crawl gate fail closed on store errors (hasCrawlTx / markCrawlTx)", async () => {
  const broken: GrantStore = {
    kind: "memory",
    get: async () => null,
    redeem: async () => ({ ok: false, reason: "unbound" }),
    claimNonce: async () => {
      throw new Error("down");
    },
    coverUntil: async () => ({ ok: false, reason: "unbound" }),
    hasCrawlTx: async () => {
      throw new Error("down");
    },
    markCrawlTx: async () => {},
    incrHp2LegacyUse: async () => 0,
  };
  assert.equal(await isValidGrant(`hp1.${TX}`, { store: broken, route: CRAWL_ROUTE }), false);
});

test("crawl gate accepts verified hp2.1 after signature check and content nonce", async () => {
  const restore = withEnv({ HP1_SUNSET: "2099-01-01T00:00:00Z" });
  const rpc = mockRpc({
    [TX]: {
      status: "0x1",
      logs: [transferLog(220000, PAY_TO_TOPIC, USDC, addrTopic(payer.address))],
    },
  });
  const store = new MemoryGrantStore();
  const ts = Math.floor(NOW / 1000);
  const sig = await payer.signMessage({ message: hp21Message(TX, CRAWL_ROUTE, WATCH, ts) });
  const grant = `hp2.1.${TX}.${ts}.${sig}`;
  try {
    assert.equal(
      await isValidGrant(grant, { store, route: CRAWL_ROUTE, watchId: WATCH, minUsdc: 0.02 }),
      true,
    );
    assert.equal(await store.hasCrawlTx(TX), true);
  } finally {
    rpc.restore();
    restore();
  }
});