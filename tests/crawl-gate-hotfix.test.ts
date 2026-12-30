import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { hp21Message, isValidGrant } from "../lib/grant";
import { setClockForTests } from "../lib/clock";
import { MemoryGrantStore, type GrantStore } from "../lib/grant-store";
import { synthTx, mockRpc, transferLog, withEnv, addrTopic, PAY_TO_TOPIC, USDC } from "./helpers";

const payer = privateKeyToAccount(generatePrivateKey());
const TX = synthTx(0x7103);
const ZERO_SIG = "0x" + "0".repeat(130);
const CRAWL_ROUTE = "/v1/watches";
const WATCH = "w_btc_10_1h";
const NOW = Date.parse("2026-10-21T23:00:00Z");

let rpc: ReturnType<typeof mockRpc>;
let restore: () => void;

beforeEach(() => {
  restore = withEnv({ VERCEL_ENV: "production", HP1_SUNSET: "2099-01-01T00:00:00Z" });
  setClockForTests(() => NOW);
  rpc = mockRpc({
    [TX]: {
      status: "0x1",
      blockNumber: "0x1",
      logs: [transferLog(220000, PAY_TO_TOPIC, USDC, addrTopic(payer.address))],
    },
  });
});
afterEach(() => {
  rpc.restore();
  setClockForTests(null);
  restore();
});

test("crawl gate rejects hp2.1 with a zero signature", async () => {
  assert.equal(
    await isValidGrant(`hp2.1.${TX}.${Math.floor(NOW / 1000)}.${ZERO_SIG}`, {
      store: new MemoryGrantStore(),
      route: CRAWL_ROUTE,
      watchId: WATCH,
    }),
    false,
  );
});

test("crawl gate rejects legacy hp2 / hp1 / demo / empty", async () => {
  const store = new MemoryGrantStore();
  const ts = Math.floor(NOW / 1000);
  for (const raw of [`hp2.${TX}.${ts}.${ZERO_SIG}`, `hp1.${TX}`, "", null, undefined]) {
    assert.equal(await isValidGrant(raw as string | null | undefined, { store, route: CRAWL_ROUTE }), false);
  }
  assert.equal(await isValidGrant("hp1.demo", { store, route: CRAWL_ROUTE }), false);
});

test("crawl gate never touches the store on invalid grants (fail closed on errors)", async () => {
  const throwing = new Proxy(
    {},
    { get: () => () => { throw new Error("store down"); } },
  ) as unknown as MemoryGrantStore;
  assert.equal(
    await isValidGrant(`hp2.1.${TX}.${Math.floor(NOW / 1000)}.${ZERO_SIG}`, {
      store: throwing,
      route: CRAWL_ROUTE,
      watchId: WATCH,
    }),
    false,
  );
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
  const store = new MemoryGrantStore();
  const ts = Math.floor(NOW / 1000);
  const sig = await payer.signMessage({ message: hp21Message(TX, CRAWL_ROUTE, WATCH, ts) });
  const grant = `hp2.1.${TX}.${ts}.${sig}`;
  assert.equal(
    await isValidGrant(grant, { store, route: CRAWL_ROUTE, watchId: WATCH, minUsdc: 0.02 }),
    true,
  );
  assert.equal(await isValidGrant(grant, { store, route: CRAWL_ROUTE, watchId: WATCH, minUsdc: 0.02 }), false);
});