import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { GET as streamGET } from "../app/api/v1/stream/route";
import { POST as hooksPOST } from "../app/api/v1/hooks/route";
import { POST as patrolPOST } from "../app/api/v1/patrol/route";
import { POST as mailPOST } from "../app/api/v1/agentmail/route";
import { POST as contextPOST } from "../app/api/v1/context/route";
import { GET as watchesGET } from "../app/api/v1/watches/route";
import { contextLiveStoreForTests, LIVE_CRUMB_CAP } from "../lib/context-live";
import { H } from "../lib/protocol";
import {
  allowDemoGrant,
  checkGrant,
  eoaSignatureFourWireEncodings,
  hp21Message,
  isCanonicalEoaSignature,
  isValidGrant,
  parseHp2Grant,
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
  testGrantAccount,
  TEST_CLOCK_MS,
  withEnv,
  resetSharedStore,
} from "./helpers";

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
    const ts = sec(now);
    const raw = await mintHp2Grant(REAL_TX, ROUTE, ts);
    const signed = parseHp2Grant(raw)!;
    const sig = signed.signature;
    const encodings = eoaSignatureFourWireEncodings(sig);
    assert.equal(encodings.length, 4);
    assert.ok(isCanonicalEoaSignature(encodings[0]!));
    for (let i = 1; i < encodings.length; i++) {
      assert.ok(!isCanonicalEoaSignature(encodings[i]!));
    }
    const contentKey = signedGrantContentNonceKey({ ...signed, scheme: "hp2" }, REAL_TX, ROUTE, W10.id);
    for (let i = 1; i < encodings.length; i++) {
      const wire = `hp2.${REAL_TX}.${ts}.${encodings[i]}`;
      const r = await checkGrant(wire, W10.id, W10, { consume: false, now, route: ROUTE, store });
      assert.equal(r.ok, false);
      if (!r.ok) assert.equal(r.reason, "grant-bad-signature");
    }
    assert.equal(store.hasActiveNonce(contentKey, now), false, "content nonce unclaimed after bad wire forms");
    const first = await checkGrant(raw, W10.id, W10, { consume: false, now, route: ROUTE, store });
    assert.ok(first.ok, !first.ok ? `${first.status} ${first.reason}` : "");
    assert.equal(store.hasActiveNonce(contentKey, now), true);
    const secondCanonical = await checkGrant(raw, W10.id, W10, { consume: false, now: now + 1000, route: ROUTE, store });
    assert.equal(secondCanonical.ok, false);
    if (!secondCanonical.ok) assert.equal(secondCanonical.reason, "grant-replayed");
  });

  test("altered signature does not consume content nonce; honest client still redeems", async () => {
    const ts = sec(now);
    const good = await mintHp2Grant(REAL_TX, ROUTE, ts);
    const signed = parseHp2Grant(good)!;
    const garbageSig = (`0x${"b".repeat(64)}${"0".repeat(63)}1${"1b"}` as `0x${string}`);
    assert.ok(isCanonicalEoaSignature(garbageSig));
    const garbage = `hp2.${REAL_TX}.${ts}.${garbageSig}`;
    const contentKey = signedGrantContentNonceKey({ ...signed, scheme: "hp2" }, REAL_TX, ROUTE, W10.id);
    const bad = await checkGrant(garbage, W10.id, W10, { consume: false, now, route: ROUTE, store });
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.equal(bad.reason, "grant-bad-signature");
    assert.equal(store.hasActiveNonce(contentKey, now), false);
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

  test("after valid signed crawl, crawltx cache and bad headers are rejected (HIGH-2)", async () => {
    const crawlStore = new MemoryGrantStore();
    const ts = sec(now);
    const sig = await testGrantAccount.signMessage({
      message: hp21Message(REAL_TX, CRAWL_ROUTE, W10.id, ts),
    });
    const good = `hp2.1.${REAL_TX}.${ts}.${sig}`;
    const crawlOpts = { store: crawlStore, route: CRAWL_ROUTE, watchId: W10.id, minUsdc: 0.02 };
    assert.equal(await isValidGrant(good, crawlOpts), true);
    assert.equal(await isValidGrant(good, crawlOpts), false, "exact header replay is single-use");
    await crawlStore.markCrawlTx(REAL_TX);
    const zero = `hp2.1.${REAL_TX}.${ts}.${"0".repeat(130)}`;
    assert.equal(await isValidGrant(zero, crawlOpts), false);
    assert.equal(await isValidGrant(`hp1.${REAL_TX}`, crawlOpts), false);
    const zeroReq = new Request(`${BASE}${CRAWL_ROUTE}`, {
      headers: { [H.crawl]: "1", [H.grant]: zero, [H.watch]: W10.id },
    });
    const hp1Req = new Request(`${BASE}${CRAWL_ROUTE}`, {
      headers: { [H.crawl]: "1", [H.grant]: `hp1.${REAL_TX}`, [H.watch]: W10.id },
    });
    assert.equal((await watchesGET(zeroReq)).status, 403);
    assert.equal((await watchesGET(hp1Req)).status, 403);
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
  test("renew after terminal monitor cannot revive an expired grant TTL", async () => {
    const grantRaw = await mintHp2Grant(REAL_TX, ROUTE, sec(now));
    const opened = await streamGET(
      new Request(`${BASE}/v1/stream`, {
        headers: { accept: "application/json", "X-Harbinger-Watch": W10.id, "X-Harbinger-Grant": grantRaw },
      }),
    );
    assert.equal(opened.status, 202);
    const { monitorId } = (await opened.json()) as { monitorId: string };
    now = TEST_CLOCK_MS + HOUR + 5_000;
    q("btc", 100, now - 30_000);
    const terminal = await streamGET(
      new Request(`${BASE}/v1/stream`, {
        headers: {
          accept: "application/json",
          "X-Harbinger-Watch": W10.id,
          "X-Harbinger-Grant": await mintHp2Grant(REAL_TX, ROUTE, sec(now)),
          "X-Harbinger-Monitor": monitorId,
        },
      }),
    );
    assert.equal(terminal.status, 200);
    assert.equal((await terminal.json() as { status: string }).status, "no-move");
    const binding = await sharedMemoryStore().get(REAL_TX);
    assert.ok(binding);
    const expiredAt = now - 5_000;
    binding!.expiresAt = expiredAt;
    const readTerminal = await streamGET(
      new Request(`${BASE}/v1/stream`, {
        headers: {
          accept: "application/json",
          "X-Harbinger-Watch": W10.id,
          "X-Harbinger-Grant": await mintHp2Grant(REAL_TX, ROUTE, sec(now) + 2),
          "X-Harbinger-Monitor": monitorId,
        },
      }),
    );
    assert.equal(readTerminal.status, 200);
    const ttlAfterTerminalRead = (await sharedMemoryStore().get(REAL_TX))!.expiresAt;
    assert.equal(ttlAfterTerminalRead, expiredAt);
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
    assert.equal((await sharedMemoryStore().get(REAL_TX))!.expiresAt, expiredAt);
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

  test("agentmail send 403 includes cache-control and CORS on POST", async () => {
    const prev = PAID_NOTIFY.agentmail;
    PAID_NOTIFY.agentmail = true;
    try {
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
    } finally {
      PAID_NOTIFY.agentmail = prev;
    }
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
    assert.equal(contextLiveStoreForTests().count(), LIVE_CRUMB_CAP);
  });
});