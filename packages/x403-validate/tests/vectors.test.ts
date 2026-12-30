import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { hp2Message, eip191PayloadUtf8, recoverHp2Signer } from "../src/grant/hp2.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const vectors = JSON.parse(readFileSync(join(repoRoot, "test-vectors/signatures.json"), "utf8"));

test("validator recovers all test vectors", async () => {
  for (const v of vectors.vectors) {
    const msg = hp2Message(v.txHash, v.route, v.ts);
    assert.equal(msg, v.messageUtf8);
    const hex = "0x" + Buffer.from(eip191PayloadUtf8(msg)).toString("hex");
    assert.equal(hex.toLowerCase(), v.messageBytesHex.toLowerCase());
    const addr = await recoverHp2Signer(msg, v.signature);
    assert.equal(addr, v.expectedRecoveredAddress.toLowerCase());
  }
});