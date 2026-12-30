/**
 * Standalone examples must match lib/grant messages and test-vectors/signatures.json byte-for-byte.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hp2Message, hp21Message, parseHp2Grant, parseHp21Grant, canonicalRoute } from "../lib/grant";
import {
  buildHp2MessageUtf8,
  buildHp2GrantHeader,
  buildHp21MessageUtf8,
  buildHp21GrantHeader,
} from "../examples/hp2-grant.mjs";
import { signWebhookBody } from "../examples/webhook-hmac.mjs";
import { signBody } from "../lib/hook-delivery";

const vectors = JSON.parse(readFileSync(join(__dirname, "../test-vectors/signatures.json"), "utf8"));
const hp2Vectors = vectors.schemes.hp2.vectors as {
  id: string;
  txHash: string;
  route: string;
  ts: number;
  messageUtf8: string;
  signature: string;
  inputRoute?: string;
  inputTxHash?: string;
}[];
const hp21Vectors = vectors.schemes["hp2.1"].vectors as {
  id: string;
  txHash: string;
  route: string;
  watchId: string;
  ts: number;
  messageUtf8: string;
  signature: string;
}[];
const keys = JSON.parse(readFileSync(join(__dirname, "../test-vectors/keys.json"), "utf8"));

describe("examples vs lib/grant and vectors", () => {
  for (const v of hp21Vectors) {
    test(`hp2.1 vector ${v.id}: message and TypeScript grant`, async () => {
      const fromLib = hp21Message(v.txHash, v.route, v.watchId, v.ts);
      const fromExample = buildHp21MessageUtf8(v.txHash, v.route, v.watchId, v.ts);
      assert.equal(v.messageUtf8, fromLib);
      assert.equal(fromExample, fromLib);
      const grant = await buildHp21GrantHeader(v.txHash, v.route, v.watchId, v.ts, keys.privateKey);
      assert.equal(grant.split(".").pop(), v.signature);
      assert.ok(parseHp21Grant(grant));
    });
  }

  for (const v of hp2Vectors) {
    test(`legacy hp2 vector ${v.id}: message and TypeScript grant`, async () => {
      const fromLib = hp2Message(v.txHash, v.route, v.ts);
      const fromExample = buildHp2MessageUtf8(v.txHash, v.route, v.ts);
      assert.equal(v.messageUtf8, fromLib);
      assert.equal(fromExample, fromLib);
      const grant = await buildHp2GrantHeader(v.txHash, v.route, v.ts, keys.privateKey);
      assert.equal(grant.split(".").pop(), v.signature);
      assert.ok(parseHp2Grant(grant));
    });
  }

  test("canonicalRoute: patrol vector strips /api input", () => {
    const v = hp2Vectors.find((x) => x.id === "patrol-strip-api");
    assert.ok(v?.inputRoute);
    assert.equal(canonicalRoute(v.inputRoute), v.route);
    assert.equal(hp2Message(v.txHash, v.inputRoute, v.ts), v.messageUtf8);
  });

  test("hooks vector preserves mixed-case tx in message", () => {
    const v = hp2Vectors.find((x) => x.id === "hooks-mixed-case-tx");
    assert.ok(v?.inputTxHash);
    assert.notEqual(v.inputTxHash, v.txHash);
    assert.equal(hp2Message(v.inputTxHash, v.route, v.ts), v.messageUtf8);
  });

  test("webhook example MAC matches lib/hook-delivery", () => {
    const secret = "a".repeat(64);
    const body = '{"status":"fired"}';
    assert.equal(signWebhookBody(secret, body), signBody(secret, body));
  });
});