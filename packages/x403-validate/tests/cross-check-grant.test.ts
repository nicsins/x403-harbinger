import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  hp2Message as vHp2Message,
  canonicalRoute as vRoute,
  grantQuota as vQuota,
  parseHp2Grant as vParse,
  grantExpiresAt as vExpires,
} from "../src/grant/hp2.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const doc = JSON.parse(readFileSync(join(repoRoot, "test-vectors/signatures.json"), "utf8"));
const hp2Vectors = doc.schemes?.hp2?.vectors ?? doc.vectors ?? [];

describe("cross-check validator grant vs server lib/grant.ts", () => {
  test("hp2Message and canonicalRoute agree on all vectors", async () => {
    let sHp2Message: typeof vHp2Message;
    let sRoute: typeof vRoute;
    try {
      const mod = await import("../../../lib/grant.ts");
      sHp2Message = mod.hp2Message;
      sRoute = mod.canonicalRoute;
    } catch {
      console.log("skip cross-check: lib/grant (viem) not installed in this environment");
      return;
    }
    for (const v of hp2Vectors) {
      assert.equal(vHp2Message(v.txHash, v.route, v.ts), sHp2Message(v.txHash, v.route, v.ts));
      assert.equal(vHp2Message(v.txHash, `/api${v.route}`, v.ts), sHp2Message(v.txHash, `/api${v.route}`, v.ts));
      assert.equal(vRoute(`/api${v.route}`), sRoute(`/api${v.route}`));
    }
  });

  test("grantQuota and grantExpiresAt agree", async () => {
    let sQuota: typeof vQuota;
    let sExpires: typeof vExpires;
    try {
      const mod = await import("../../../lib/grant.ts");
      sQuota = mod.grantQuota;
      sExpires = mod.grantExpiresAt;
    } catch {
      return;
    }
    const watch = { id: "w", priceUsdc: 0.22, billing: "per-ping" as const, windowMs: 3600_000 };
    const paid = BigInt(220_000);
    assert.equal(vQuota(watch, paid), sQuota(watch, paid));
    const now = 1_700_000_000_000;
    assert.equal(vExpires(now, watch), sExpires(now, watch));
  });

  test("parseHp2Grant agrees on wire forms", async () => {
    let sParse: typeof vParse;
    try {
      const mod = await import("../../../lib/grant.ts");
      sParse = mod.parseHp2Grant;
    } catch {
      return;
    }
    const v = hp2Vectors[0]!;
    const wire = `hp2.${v.txHash}.${v.ts}.${v.signature}`;
    assert.deepEqual(vParse(wire), sParse(wire));
  });
});