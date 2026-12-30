import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { checksForSpec, getCheckById } from "../src/checks/registry.ts";
import { MUTANTS } from "../src/sandbox/mutants.ts";
import type { CheckContext } from "../src/checks/types.ts";
import { shouldRunSandboxCheck } from "../src/checks/applicability.ts";
import { gradeGrantHeader } from "../src/client/grade-grant.ts";
import { signHp2Offline } from "../src/grant/crypto.ts";
import { loadTestKeys } from "../src/sandbox/helpers.ts";

const SPEC = "1.1";

describe("mutation self-test", () => {
  test("reference sandbox: applicable MUST checks pass", async () => {
    const ctx: CheckContext = {
      specVersion: SPEC,
      mode: "sandbox",
      target: "sandbox://local",
      clock: () => Date.now(),
    };
    const failures: string[] = [];
    const skipped: string[] = [];
    for (const check of checksForSpec(SPEC)) {
      if (check.level !== "MUST") continue;
      if (!shouldRunSandboxCheck(ctx, check)) {
        skipped.push(check.id);
        continue;
      }
      const r = await check.run(ctx);
      if (r.status === "fail") failures.push(check.id);
    }
    assert.equal(failures.length, 0, `reference failures: ${failures.join(", ")}`);
    assert.ok(skipped.length < checksForSpec(SPEC).length, "expected some live/static-only checks to skip");
  });

  test("every mutant is killed by at least one targeted check", async () => {
    const survivors: string[] = [];
    const keys = loadTestKeys();

    for (const m of MUTANTS) {
      const ctx: CheckContext = {
        specVersion: SPEC,
        mode: "sandbox",
        target: `mutant:${m.id}`,
        clock: () => Date.now(),
        sandboxDefects: m.defects,
      };
      let killed = false;

      for (const id of m.targets) {
        const check = getCheckById(id);
        if (!check) continue;
        if (id.startsWith("client.grant.")) continue;
        if (!shouldRunSandboxCheck(ctx, check)) continue;
        const r = await check.run(ctx);
        if (r.status === "fail") killed = true;
      }

      if (!killed && m.targets.some((id) => id.startsWith("client.grant."))) {
        const tx = "0x" + "99".repeat(32);
        if (m.id === "stale-ts") {
          const staleGrant = signHp2Offline(keys.privateKey, tx, "/v1/stream", Math.floor(Date.now() / 1000) - 9999);
          for (const r of gradeGrantHeader({
            grant: staleGrant,
            requestRoute: "/v1/stream",
            discoveryPayTo: "0xdead",
            nowMs: Date.now(),
            seenNonceKeys: new Set(),
          })) {
            if (r.id === "client.grant.ts-skew" && r.status === "fail") killed = true;
          }
        }
        if (m.id === "wrong-signing-route") {
          const wrongRouteGrant = signHp2Offline(keys.privateKey, tx, "/v1/patrol", Math.floor(Date.now() / 1000));
          for (const r of gradeGrantHeader({
            grant: wrongRouteGrant,
            requestRoute: "/v1/stream",
            discoveryPayTo: "0xdead",
            nowMs: Date.now(),
            seenNonceKeys: new Set(),
          })) {
            if (r.id === "client.grant.signing-route" && r.status === "fail") killed = true;
          }
        }
        if (m.id === "payto-mismatch") {
          for (const r of gradeGrantHeader({
            grant: signHp2Offline(keys.privateKey, tx, "/v1/stream", Math.floor(Date.now() / 1000)),
            requestRoute: "/v1/stream",
            discoveryPayTo: "0x1111111111111111111111111111111111111111",
            challengePayTo: "0x2222222222222222222222222222222222222222",
            nowMs: Date.now(),
            seenNonceKeys: new Set(),
          })) {
            if (r.id === "client.grant.payto-challenge" && r.status === "fail") killed = true;
          }
        }
      }

      if (!killed) survivors.push(m.id);
    }

    assert.equal(
      survivors.length,
      0,
      `mutants without a killing check: ${survivors.join(", ")} (${survivors.length}/${MUTANTS.length})`,
    );
  });

  test("mutant inventory size", () => {
    assert.equal(MUTANTS.length, 37);
  });
});