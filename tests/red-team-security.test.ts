import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { GET as streamGET } from "../app/api/v1/stream/route";
import { POST as hooksPOST } from "../app/api/v1/hooks/route";
import { POST as patrolPOST } from "../app/api/v1/patrol/route";
import { POST as mailPOST } from "../app/api/v1/agentmail/route";
import { POST as contextPOST, liveCrumbCountForTests, LIVE_CRUMB_CAP } from "../app/api/v1/context/route";
import {
  allowDemoGrant,
  checkGrant,
  eoaSignatureFourWireEncodings,
  hp21Message,
  isCanonicalEoaSignature,
  isValidGrant,
  parseHp21Grant,
  signedGrantContentNonceKey,
  type GrantWatch,
} from "../lib/grant";
import { grantStoreFromEnv, MemoryGrantStore, sharedMemoryStore, type GrantStore } from "../lib/grant-store";
import { isProductionEnv } from "../lib/env";
import { setClockForTests } from "../lib/clock";
import { setInstrumentQuoteFetcherForTests, type InstrumentQuote } from "../lib/live-quote";
import { PAID_NOTIFY } from "../lib/paid-notify";
import {
  REAL_TX,
  mintHp2Grant,
  mockRpc,
  receiptsForTestPayer,
  resetHp2Seq,
  TEST_CLOCK_MS,
  withEnv,
  resetSharedStore,
} from "./helpers";

const payer = privateKeyToAccount(generatePrivateKey());
const W10: GrantWatch = { id: "w_btc_10_1h", priceUsdc: 0.22, billing: "per-ping", windowMs: 3_600_000 };
const ROUTE = "/v1/stream";
const CRAWL_ROUTE = "/v1/watches";
const BASE = "https://www.x403-harbinger.com";
const HOUR = 60 * 60 * 1000;
const sec = (ms: number) => Math.floor(ms / 1000);

let now = TEST_CLOCK_MS;
const book: Record<string, { price: number; asOf: number }> = {};

function q(id: string, price: number, asOf: number) {
  book[id] = { price, asOf };
}

async function hp21Grant(tx = REAL_TX, route = ROUTE, watchId = W10.id, ts = sec(now)) {
  const sig = await payer.signMessage({ message: hp21Message(tx, route, watchId, ts) });
  return `hp2.1.${tx}.${ts}.${sig}`;
}

let rpc: ReturnType<typeof mockRpc>;
let restore: () => void;
let store: MemoryGrantStore;

beforeEach(() => {
  now = TEST_CLOCK_MS;
  restore = withEnv({ VERCEL_ENV: "production", GRANT_STORE: "memory", HP1_SUNSET: "2099-01-01T00:00:00Z" });
  resetSharedStore();
  resetHp2Seq();
  setClockForTests(() => now);
  PAID_NOTIFY.stream = true;
  PAID_NOTIFY.hooks = true;
  q("btc", 100, now - 30_000);
  setInstrumentQuoteFetcherForTests(async (ids) =>
    ids.map(
      (id): InstrumentQuote => ({
        instrumentId: id,
        symbol: id,
        price: book[id]?.price ?? 100,
        asOf: book[id]?.asOf ?? now - 30_000,
        ok: true,
        stale: false,
        source: "yahoo-chart",
        interval: "1m",
      }),
    ),
  );
  rpc = mockRpc(receiptsForTestPayer());
  store = new MemoryGrantStore();
});
afterEach(() => {
  rpc.restore();
  setInstrumentQuoteFetcherForTests(null);
  setClockForTests(null);
  restore();
});

describe("HIGH-1 ECDSA signature malleability", () => {
  test("four wire encodings: only canonical redeems; high-s rejected; content nonce not spent on bad sig", async () => {
    const payerReceipt = {
      status: "0x1",
      logs: [
        {
          address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          topics: [
            "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
            "0x" + payer.address.slice(2).padStart(64, "0"),
            "0x000000000000000000000000da1eab46918882f8656a41cf9fca80e2415369d1",
          ],
          data: "0x0000000000000000000000000000000000000000000000000000000000035b60",
        },
      ],
    };
    rpc.restore();
    rpc = mockRpc({ [REAL_TX]: payerReceipt });
    const ts = sec(now);
    const raw = await hp21Grant(REAL_TX, ROUTE, W10.id, ts);
    const sig = parseHp21Grant(raw)!.signature;
    const encodings = eoaSignatureFourWireEncodings(sig);
    assert.equal(encodings.length, 4);
    assert.ok(isCanonicalEoaSignature(encodings[0]!));
    for (let i = 1; i < encodings.length; i++) {
      assert.ok(!isCanonicalEoaSignature(encodings[i]!));
    }
    const contentKey = signedGrantContentNonceKey(parseHp21Grant(raw)!, REAL_TX, ROUTE, W10.id);
    for (let i = 1; i < encodings.length; i++) {
      const wire = `hp2.1.${REAL_TX}.${ts}.${encodings[i]}`;
      const r = await checkGrant(wire, W10.id, W10, { consume: false, now, route: ROUTE, store });
      assert.equal(r.ok, false);
      if (!r.ok) assert.equal(r.reason, "grant-bad-signature");
    }
    assert.equal(await store.claimNonce(contentKey, 60_000, now), true, "content nonce unclaimed after bad wire forms");
    const first = await checkGrant(raw, W10.id, W10, { consume: false, now, route: ROUTE, store });
    assert.ok(first.ok);
    assert.equal(await store.claimNonce(contentKey, 60_000, now), false);
    const secondCanonical = await checkGrant(raw, W10.id, W10, { consume: false, now: now + 1000, route: ROUTE, store });
    assert.equal(secondCanonical.ok, false);
    if (!secondCanonical.ok) assert.equal(secondCanonical.reason, "grant-replayed");
  });

  test("altered signature does not consume content nonce; honest client still redeems", async () => {
    const payerReceipt = {
      status: "0x1",
      logs: [
        {
          address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          topics: [
            "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
            "0x" + payer.address.slice(2).padStart(64, "0"),
            "0x000000000000000000000000da1eab46918882f8656a41cf9fca80e2415369d1",
          ],
          data: "0x0000000000000000000000000000000000000000000000000000000000035b60",
        },
      ],
    };
    rpc.restore();
    rpc = mockRpc({ [REAL_TX]: payerReceipt });
    const ts = sec(now);
    const good = await hp21Grant(REAL_TX, ROUTE, W10.id, ts);
    const garbageSig = (`0x${"cc".repeat(64)}${"01".repeat(32)}1b` as `0x${string}`);
    assert.ok(isCanonicalEoaSignature(garbageSig));
    const garbage = `hp2.1.${REAL_TX}.${ts}.${garbageSig}`;
    const contentKey = signedGrantContentNonceKey(parseHp21Grant(good)!, REAL_TX, ROUTE, W10.id);
    const bad = await checkGrant(garbage, W10.id, W10, { consume: false, now, route: ROUTE, store });
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.equal(bad.reason, "grant-bad-signature");
    assert.equal(await store.claimNonce(contentKey, 60_000, now), true);
    const ok = await checkGrant(good, W10.id, W10, { consume: false, now, route: ROUTE, store });
    assert.ok(ok.ok);
  });
});

describe("HIGH-2 crawl grant gate", () => {
  test("crawltx marker does not gate paid checkGrant redemption", async () => {
    const grant = await mintHp2Grant(REAL_TX, ROUTE, sec(now));
    await store.markCrawlTx(REAL_TX);
    assert.equal(await store.hasCrawlTx(REAL_TX), true);
    const r = await checkGrant(grant, W10.id, W10, { consume: false, now, route: ROUTE, store });
    assert.ok(r.ok, "checkGrant must ignore harbinger:crawltx cache");
  });

  test("zero signature hp2.1 grant rejected on crawl path", async () => {
    const ts = sec(now);
    const zero = `hp2.1.${REAL_TX}.${ts}.${"0".repeat(130)}`;
    const ok = await isValidGrant(zero, { store, route: CRAWL_ROUTE, watchId: W10.id, minUsdc: 0.02 });
    assert.equal(ok, false);
  });

  test("throwing store on crawl path returns false (fail closed)", async () => {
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
    assert.equal(await isValidGrant(`hp1.${REAL_TX}`, { store: broken, route: CRAWL_ROUTE }), false);
  });
});

describe("MED-1 terminal monitor grant revival", () => {
  test("expired grant stays expired after terminal monitor and renew attempt", async () => {
    const grantRaw = await mintHp2Grant(REAL_TX, ROUTE, sec(now));
    const opened = await streamGET(
      new Request(`${BASE}/v1/stream`, {
        headers: { accept: "application/json", "X-Harbinger-Watch": W10.id, "X-Harbinger-Grant": grantRaw },
      }),
    );
    assert.equal(opened.status, 202);
    const pending = (await opened.json()) as { monitorId: string };
    const binding = await sharedMemoryStore().get(REAL_TX);
    assert.ok(binding);
    const expiredAt = now - 5_000;
    binding!.expiresAt = expiredAt;
    now = TEST_CLOCK_MS + HOUR + 5_000;
    q("btc", 100, now - 30_000);
    const terminal = await streamGET(
      new Request(`${BASE}/v1/stream`, {
        headers: {
          accept: "application/json",
          "X-Harbinger-Watch": W10.id,
          "X-Harbinger-Grant": await mintHp2Grant(REAL_TX, ROUTE, sec(now)),
          "X-Harbinger-Monitor": pending.monitorId,
        },
      }),
    );
    assert.equal(terminal.status, 200);
    assert.equal((await terminal.json() as { status: string }).status, "no-move");
    const afterTerminal = await sharedMemoryStore().get(REAL_TX);
    assert.equal(afterTerminal?.expiresAt, expiredAt);
    const renew = await streamGET(
      new Request(`${BASE}/v1/stream`, {
        headers: {
          accept: "application/json",
          "X-Harbinger-Watch": W10.id,
          "X-Harbinger-Grant": await mintHp2Grant(REAL_TX, ROUTE, sec(now) + 1),
          "X-Harbinger-Renew": "1",
        },
      }),
    );
    assert.equal(renew.status, 403);
    assert.equal(renew.headers.get("X-Harbinger-Forbidden"), "grant-expired");
  });
});

describe("MED-2 cache and CORS headers", () => {
  test("hooks 403 includes cache-control no-store", async () => {
    const res = await hooksPOST(
      new Request(`${BASE}/v1/hooks`, {
        method: "POST",
        headers: { "content-type": "application/json", "X-Harbinger-Watch": W10.id },
        body: JSON.stringify({ callbackUrl: "https://example.com/h" }),
      }),
    );
    assert.equal(res.status, 403);
    assert.equal(res.headers.get("cache-control"), "no-store");
  });

  test("patrol 200 includes cache-control no-store", async () => {
    const grant = await mintHp2Grant(REAL_TX, "/v1/patrol", sec(now));
    const res = await patrolPOST(
      new Request(`${BASE}/v1/patrol`, {
        method: "POST",
        headers: { "X-Harbinger-Watch": W10.id, "X-Harbinger-Grant": grant },
      }),
    );
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
  });

  test("agentmail 403 includes cache-control and CORS on POST", async () => {
    const forbidden = await mailPOST(
      new Request(`${BASE}/v1/rails/agentmail`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "send", watchId: W10.id }),
      }),
    );
    assert.equal(forbidden.status, 403);
    assert.equal(forbidden.headers.get("cache-control"), "no-store");
    assert.ok(forbidden.headers.get("access-control-allow-origin"));
  });
});

describe("LOW-1 production env without VERCEL_ENV", () => {
  test("NODE_ENV=production fails closed without durable store and rejects demo", () => {
    assert.equal(isProductionEnv({ NODE_ENV: "production" }), true);
    assert.equal(grantStoreFromEnv({ NODE_ENV: "production" }), null);
    assert.equal(allowDemoGrant({ NODE_ENV: "production" }), false);
    assert.equal(isProductionEnv({ VERCEL_ENV: "preview", NODE_ENV: "production" }), false);
  });
});

describe("LOW-2 misc hardening", () => {
  test("parseHp21Grant normalizes uppercase 0X signature prefix", () => {
    const raw = `hp2.1.${REAL_TX}.${sec(now)}.0X${"ab".repeat(65)}`;
    const p = parseHp21Grant(raw);
    assert.ok(p);
    assert.equal(p!.signature.slice(0, 4), "0xab");
  });

  test(`context live crumbs cap at ${LIVE_CRUMB_CAP} with FIFO eviction`, async () => {
    for (let i = 0; i < LIVE_CRUMB_CAP + 10; i++) {
      await contextPOST(
        new Request(`${BASE}/v1/context`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            from: "qa.bot",
            kind: "note",
            title: `cap test ${i}`,
            body: `body content padding ${i} for crumb cap`,
          }),
        }),
      );
    }
    assert.equal(liveCrumbCountForTests(), LIVE_CRUMB_CAP);
  });
});