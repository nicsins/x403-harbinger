/**
 * Examples harness: (b) vector + lib/grant.ts byte alignment, (c) stubbed chain acceptance.
 * (a) Live unpaid flow: npm run test:examples:live (outside this file).
 */
import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { privateKeyToAccount } from "viem/accounts";
import {
  hp2Message,
  hp21Message,
  checkGrant,
  parseSignedGrant,
  parseHp2Grant,
  parseHp21Grant,
} from "../lib/grant";
import { signBody, verifySignature } from "../lib/hook-delivery";
import { MemoryGrantStore } from "../lib/grant-store";
import {
  implementerHp21Message,
  implementerHp2Message,
  implementerWebhookSignature,
} from "../examples/grant-snippets.mjs";
import { addrTopic, mockRpc, transferLog, withEnv, PAY_TO_TOPIC, USDC } from "./helpers";

const vectorsPath = join(__dirname, "../test-vectors/signatures.json");
const keysPath = join(__dirname, "../test-vectors/keys.json");

type Vec = {
  id: string;
  scheme: string;
  signer: string;
  txHash: string;
  route: string;
  watchId?: string;
  ts: number;
  messageUtf8: string;
  signature: string;
};

function loadVectors(): Vec[] {
  const doc = JSON.parse(readFileSync(vectorsPath, "utf8")) as {
    schemes?: Record<string, { vectors: Omit<Vec, "scheme">[] }>;
    vectors?: Omit<Vec, "scheme">[];
  };
  if (doc.schemes) {
    const out: Vec[] = [];
    for (const scheme of Object.keys(doc.schemes)) {
      for (const v of doc.schemes[scheme]!.vectors) out.push({ scheme, ...v });
    }
    return out;
  }
  return (doc.vectors ?? []).map((v) => ({ scheme: "hp2", ...v }));
}

const keys = JSON.parse(readFileSync(keysPath, "utf8")) as { privateKey: string; address: string };
const payer = privateKeyToAccount(keys.privateKey as `0x${string}`);
const W10 = { id: "w_btc_10_1h", priceUsdc: 0.22, billing: "per-ping" as const };
const WFX = { id: "w_fx_dollar_bid", priceUsdc: 0.11, billing: "session" as const };

function libMessage(v: Vec): string {
  if (v.scheme === "hp2.1" || v.watchId) {
    return hp21Message(v.txHash, v.route, v.watchId!, v.ts);
  }
  return hp2Message(v.txHash, v.route, v.ts);
}

function wireGrant(v: Vec): string {
  const pref = v.scheme === "hp2.1" || v.watchId ? "hp2.1" : "hp2";
  return `${pref}.${v.txHash}.${v.ts}.${v.signature}`;
}

function receiptForSigner(signer: string, atomic = 440_000) {
  return {
    status: "0x1",
    logs: [transferLog(atomic, PAY_TO_TOPIC, USDC, addrTopic(signer))],
  };
}

let rpc: ReturnType<typeof mockRpc>;
let restore: () => void;
let store: MemoryGrantStore;

beforeEach(() => {
  restore = withEnv({ VERCEL_ENV: "production", HP1_SUNSET: undefined });
  store = new MemoryGrantStore();
});
afterEach(() => {
  rpc?.restore();
  restore();
});

describe("examples harness (b) vectors match lib/grant.ts", () => {
  for (const v of loadVectors()) {
    test(`${v.scheme} ${v.id} messageUtf8`, () => {
      assert.equal(libMessage(v), v.messageUtf8);
      const parsed = parseSignedGrant(wireGrant(v));
      assert.ok(parsed);
      assert.equal(parsed!.txHash, v.txHash.toLowerCase());
      assert.equal(parsed!.ts, v.ts);
    });
  }

  test("IMPLEMENTER-GUIDE TS hp2.1 snippet matches lib (vector stream-watch-btc10)", () => {
    const v = loadVectors().find((x) => x.id === "stream-watch-btc10");
    assert.ok(v);
    const route = "/v1/stream";
    const fromGuide = implementerHp21Message(v!.txHash, v!.watchId!, route, v!.ts);
    assert.equal(fromGuide, hp21Message(v!.txHash, route, v!.watchId!, v!.ts));
    assert.equal(fromGuide, v!.messageUtf8);
  });

  test("IMPLEMENTER-GUIDE Python hp2.1 message template (same UTF-8 as TS)", () => {
    const v = loadVectors().find((x) => x.id === "stream-watch-btc10");
    assert.ok(v);
    const ts = v!.ts;
    const tx_hash = v!.txHash;
    const watch = v!.watchId!;
    const pythonMessage =
      `X403-HP-2.1 grant\n` +
      `tx: ${tx_hash.toLowerCase()}\n` +
      `route: /v1/stream\n` +
      `watch: ${watch}\n` +
      `ts: ${ts}`;
    assert.equal(pythonMessage, v!.messageUtf8);
  });

  test("legacy hp2 IMPLEMENTER snippet matches lib (stream-basic)", () => {
    const v = loadVectors().find((x) => x.id === "stream-basic");
    assert.ok(v);
    const fromGuide = implementerHp2Message(v!.txHash, v!.route, v!.ts);
    assert.equal(fromGuide, hp2Message(v!.txHash, v!.route, v!.ts));
    assert.equal(fromGuide, v!.messageUtf8);
  });

  test("webhook §10 HMAC matches lib/hook-delivery.ts", () => {
    const secret = "test-hook-secret";
    const body = '{"event":"fired","watch":"w_btc_10_1h"}';
    assert.equal(implementerWebhookSignature(secret, body), signBody(secret, body));
    assert.ok(verifySignature(secret, body, signBody(secret, body)));
  });
});

describe("examples harness (c) stubbed chain accepts doc grants", () => {
  test("hp2.1 vector grant checkGrant ok", async () => {
    const v = loadVectors().find((x) => x.id === "stream-watch-btc10");
    assert.ok(v);
    rpc = mockRpc({ [v!.txHash]: receiptForSigner(v!.signer) });
    const now = v!.ts * 1000;
    const watch = { ...W10, id: v!.watchId! };
    const r = await checkGrant(wireGrant(v!), watch.id, watch, {
      consume: false,
      now,
      route: v!.route,
      store,
    });
    assert.equal(r.ok, true);
  });

  test("hp2.1 wrong watch -> grant-bad-signature", async () => {
    const v = loadVectors().find((x) => x.id === "stream-watch-btc10");
    assert.ok(v);
    rpc = mockRpc({ [v!.txHash]: receiptForSigner(v!.signer) });
    const r = await checkGrant(wireGrant(v!), WFX.id, WFX, {
      consume: false,
      now: v!.ts * 1000,
      route: v!.route,
      store,
    });
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.reason, "grant-bad-signature");
  });

  test("legacy hp2 vector still accepted (hooks-mixed-case)", async () => {
    const v = loadVectors().find((x) => x.id === "hooks-mixed-case-tx");
    assert.ok(v);
    rpc = mockRpc({ [v!.txHash]: receiptForSigner(v!.signer) });
    const r = await checkGrant(wireGrant(v!), W10.id, W10, {
      consume: false,
      now: v!.ts * 1000,
      route: v!.route,
      store,
    });
    assert.equal(r.ok, true);
    assert.ok(parseHp2Grant(wireGrant(v!)));
    assert.equal(parseHp21Grant(wireGrant(v!)), null);
  });

  test("fresh hp2.1 from guide key signs and is accepted", async () => {
    const tx = "0x" + "44".repeat(32);
    const ts = 1_731_111_111;
    const route = "/v1/stream";
    const message = implementerHp21Message(tx, W10.id, route, ts);
    assert.equal(message, hp21Message(tx, route, W10.id, ts));
    const sig = await payer.signMessage({ message });
    const grant = `hp2.1.${tx}.${ts}.${sig}`;
    rpc = mockRpc({ [tx]: receiptForSigner(payer.address) });
    const r = await checkGrant(grant, W10.id, W10, { consume: false, now: ts * 1000, route, store });
    assert.equal(r.ok, true);
  });
});