import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { grantAdvert } from "../lib/grant";

describe("grantAdvert discovery backward compatibility", () => {
  test("top-level scheme stays hp2; hp2.1 is additive", () => {
    const g = grantAdvert("X-Harbinger-Grant") as Record<string, unknown>;
    assert.equal(g.scheme, "hp2");
    assert.equal(g.form, "hp2.<BaseTxHash>.<unixSeconds>.<eip191Signature>");
    assert.equal(g.preferred, "hp2.1");
    assert.deepEqual(g.schemes, ["hp2.1", "hp2"]);
    const sig = g.signature as { message: string };
    assert.match(sig.message, /X403-HP-2 grant/);
    assert.doesNotMatch(sig.message, /watch:/);
    const hp21 = g.hp21 as { scheme: string; form: string; signature: { message: string } };
    assert.equal(hp21.scheme, "hp2.1");
    assert.match(hp21.signature.message, /watch:/);
    const tr = g.transition as { hp2: { note: string } };
    assert.ok(tr.hp2.note);
    assert.ok(!("acceptedUntil" in tr.hp2));
  });
});