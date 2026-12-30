import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  checkGrant,
  hp2Message,
  hp21Message,
  isValidGrant,
  type GrantWatch,
} from "../lib/grant";
import { MemoryGrantStore, UpstashGrantStore, CRAWL_TX_KEY_PREFIX } from "../lib/grant-store";
import { synthTx, transferLog, mockRpc, withEnv, addrTopic, PAY_TO_TOPIC, USDC } from "./helpers";

const payer = privateKeyToAccount(generatePrivateKey());
const W10: GrantWatch = { id: "w_btc_10_1h", priceUsdc: 0.22, billing: "per-ping" };
const W5: GrantWatch = { id: "w_btc_5_1h", priceUsdc: 0.09, billing: "per-ping" };
const TX = synthTx(0x7101);
const CTX = synthTx(0x7102);
const ROUTE = "/v1/stream";
const NOW = Date.parse("2026-10-21T23:00:00Z");
const sec = (ms: number) => Math.floor(ms / 1000);

async function hp21(watchId: string, signer = payer, ts = sec(NOW), route = ROUTE, tx = TX) {
  const sig = await signer.signMessage({ message: hp21Message(tx, route, watchId, ts) });
  return `hp2.1.${tx}.${ts}.${sig}`;
}

async function hp2(signer = payer, ts = sec(NOW), route = ROUTE, tx = TX) {
  const sig = await signer.signMessage({ message: hp2Message(tx, route, ts) });
  return `hp2.${tx}.${ts}.${sig}`;
}

let rpc: ReturnType<typeof mockRpc>;
let restore: () => void;
let store: MemoryGrantStore;

beforeEach(() => {
  restore = withEnv({ VERCEL_ENV: "production", HP1_SUNSET: "2099-01-01T00:00:00Z" });
  rpc = mockRpc({
    [TX]: {
      status: "0x1",
      logs: [transferLog(440000, PAY_TO_TOPIC, USDC, addrTopic(payer.address))],
    },
    [CTX]: {
      status: "0x1",
      logs: [transferLog(220000, PAY_TO_TOPIC, USDC, addrTopic(payer.address))],
    },
  });
  store = new MemoryGrantStore();
});
afterEach(() => {
  rpc.restore();
  restore();
});

const run = (
  raw: string,
  watch: GrantWatch,
  o: { now?: number; route?: string; consume?: boolean; st?: MemoryGrantStore } = {},
) =>
  checkGrant(raw, watch.id, watch, {
    consume: o.consume ?? true,
    now: o.now ?? NOW,
    route: o.route ?? ROUTE,
    store: o.st ?? store,
  });

describe("hp2.1 watch binding in signed message", () => {
  test("hp2.1 for w_btc_10_1h rejected on w_btc_5_1h (cross-watch)", async () => {
    const g = await hp21(W10.id);
    const r = await run(g, W5, { consume: false });
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.reason, "grant-bad-signature");
    assert.equal(await store.get(TX), null);
  });

  test("hp2.1 succeeds when watch matches header", async () => {
    const g = await hp21(W10.id);
    const r = await run(g, W10, { consume: false });
    assert.ok(r.ok);
  });

  test("legacy hp2 bound to W10 cannot be opened on W5 after bind", async () => {
    const g1 = await hp2(payer, sec(NOW));
    assert.ok((await run(g1, W10, { consume: false })).ok);
    const g2 = await hp2(payer, sec(NOW) + 1, ROUTE, TX);
    const r = await run(g2, W5, { now: NOW + 1000, consume: false });
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.reason, "grant-bound-to-other-watch");
  });
});

describe("crawl grant shared across instances (Upstash)", () => {
  const redis = new Map<string, string>();

  function mockUpstashFetch() {
    const orig = globalThis.fetch;
    globalThis.fetch = (async (url, init) => {
      const href = typeof url === "string" ? url : url instanceof URL ? url.href : String(url);
      if (!href.includes("kv.example")) return orig(url, init);
      const body = JSON.parse(String(init?.body)) as string[];
      const [op, ...args] = body;
      if (op === "GET") return Response.json({ result: redis.get(args[0]!) ?? null });
      if (op === "SET") {
        redis.set(args[0]!, args[1] ?? "1");
        return Response.json({ result: "OK" });
      }
      throw new Error(`unexpected upstash op ${op}`);
    }) as typeof fetch;
    return () => {
      globalThis.fetch = orig;
    };
  }

  test.skip("second instance skips chain RPC after first marks crawl tx (crawl gate disabled by HIGH-2 hotfix)", async () => {
    redis.clear();
    const unmock = mockUpstashFetch();
    try {
      const storeA = new UpstashGrantStore("https://kv.example", "tok");
      const storeB = new UpstashGrantStore("https://kv.example", "tok");
      const raw = `hp1.${CTX}`;
      const first = await isValidGrant(raw, { store: storeA });
      assert.equal(first, true);
      const rpcAfterFirst = rpc.calls.length;
      const second = await isValidGrant(raw, { store: storeB });
      assert.equal(second, true);
      assert.equal(rpc.calls.length, rpcAfterFirst);
      assert.equal(redis.get(`${CRAWL_TX_KEY_PREFIX}${CTX.toLowerCase()}`), "1");
    } finally {
      unmock();
    }
  });

  test.skip("isolated memory stores without shared backend each verify (crawl gate disabled by HIGH-2 hotfix)", async () => {
    const a = new MemoryGrantStore();
    const b = new MemoryGrantStore();
    const raw = `hp1.${CTX}`;
    assert.ok(await isValidGrant(raw, { store: a }));
    const n = rpc.calls.length;
    assert.ok(await isValidGrant(raw, { store: b }));
    assert.equal(rpc.calls.length, n + 1);
  });
});