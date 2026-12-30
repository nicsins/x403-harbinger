import { test } from "node:test";
import assert from "node:assert/strict";
import { hp2Message, eip191PayloadUtf8, recoverHp2Signer } from "../src/grant/hp2.ts";
import { hp21Message, recoverHp21Signer, eip191Hp21 } from "../src/grant/hp21.ts";
import { loadHp2Vectors, loadHp21Vectors } from "../src/coverage/vectors.ts";

test("validator recovers all hp2 test vectors", async () => {
  for (const v of loadHp2Vectors()) {
    const msg = hp2Message(v.txHash, v.route, v.ts);
    assert.equal(msg, v.messageUtf8);
    const hex = "0x" + Buffer.from(eip191PayloadUtf8(msg)).toString("hex");
    assert.equal(hex.toLowerCase(), v.messageBytesHex.toLowerCase());
    const addr = await recoverHp2Signer(msg, v.signature);
    assert.equal(addr, v.expectedRecoveredAddress.toLowerCase());
  }
});

test("validator recovers hp2.1 vectors when present", async () => {
  const vectors = loadHp21Vectors();
  for (const v of vectors) {
    const msg = hp21Message(v.txHash, v.route, v.watchId ?? "w_btc_10_1h", v.ts);
    assert.equal(msg, v.messageUtf8);
    const hex = "0x" + Buffer.from(eip191Hp21(msg)).toString("hex");
    assert.equal(hex.toLowerCase(), v.messageBytesHex.toLowerCase());
    const addr = await recoverHp21Signer(msg, v.signature);
    assert.equal(addr, v.expectedRecoveredAddress.toLowerCase());
  }
});