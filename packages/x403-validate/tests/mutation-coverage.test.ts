import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { allMustCheckIds, getCheckById } from "../src/checks/registry.ts";
import { startSandbox } from "../src/sandbox/server.ts";
import { MUTANTS } from "../src/sandbox/mutants.ts";
import type { CheckContext } from "../src/checks/types.ts";
import { gradeGrantHeader } from "../src/client/grade-grant.ts";
import { signHp2Offline } from "../src/grant/crypto.ts";
import { loadTestKeys } from "../src/sandbox/helpers.ts";

const SPEC = "1.1";
const MUST_KILL = allMustCheckIds(SPEC).filter(
  (id) =>
    (id.startsWith("sandbox.") && !id.includes(".static.")) || id.startsWith("client.grant."),
);

describe("mutation self-test", () => {
  test("reference sandbox: sandbox MUST checks pass", async () => {
    const sb = await startSandbox();
    const ctx: CheckContext = {
      specVersion: SPEC,
      mode: "sandbox",
      target: "sandbox://local",
      clock: () => sb.clock.now(),
      sandboxOrigin: sb.origin,
      sandbox: sb,
    };
  const failures: string[] = [];
    for (const id of MUST_KILL) {
      const check = getCheckById(id);
      if (!check || check.run.toString().includes("n/a")) continue;
      const r = await check.run(ctx);
      if (r.status === "fail") failures.push(id);
    }
    await sb.close();
    assert.equal(failures.length, 0, `reference failures: ${failures.join(", ")}`);
  });

  test("each MUST check is killed by at least one mutant", async () => {
    const killed = new Map<string, string[]>();
    for (const m of MUTANTS) {
      const sb = await startSandbox({ defects: m.defects });
      const ctx: CheckContext = {
        specVersion: SPEC,
        mode: "sandbox",
        target: `mutant:${m.id}`,
        clock: () => sb.clock.now(),
        sandboxOrigin: sb.origin,
        sandbox: sb,
      };
      for (const id of m.targets) {
        const check = getCheckById(id);
        if (!check) continue;
        const r = await check.run(ctx);
        if (r.status === "fail") {
          const arr = killed.get(id) ?? [];
          arr.push(m.id);
          killed.set(id, arr);
        }
      }
      await sb.close();
    }

    const keys = loadTestKeys();
    const tx = "0x" + "99".repeat(32);
    const staleGrant = signHp2Offline(keys.privateKey, tx, "/v1/stream", 1);
    const staleResults = gradeGrantHeader({
      grant: staleGrant,
      requestRoute: "/v1/stream",
      discoveryPayTo: "0xdead",
      nowMs: Date.now(),
      seenNonceKeys: new Set(),
    });
    for (const r of staleResults) {
      if (r.level !== "MUST") continue;
      if (r.id === "client.grant.ts-skew" && r.status === "fail") {
        const arr = killed.get(r.id) ?? [];
        arr.push("stale-ts-client-grade");
        killed.set(r.id, arr);
      }
    }
    const badGrant = "hp2.notvalid";
    const badResults = gradeGrantHeader({
      grant: badGrant,
      requestRoute: "/v1/stream",
      discoveryPayTo: "0xdead",
      nowMs: Date.now(),
      seenNonceKeys: new Set(),
    });
    for (const r of badResults) {
      if (r.id === "client.grant.0x-prefix" && r.status === "fail") {
        const arr = killed.get(r.id) ?? [];
        arr.push("malformed-grant-grade");
        killed.set(r.id, arr);
      }
      if (r.id === "client.grant.parse" && r.status === "fail") {
        const arr = killed.get(r.id) ?? [];
        arr.push("malformed-grant-grade");
        killed.set(r.id, arr);
      }
    }
    const wrongRouteGrant = signHp2Offline(keys.privateKey, tx, "/v1/patrol", Math.floor(Date.now() / 1000));
    for (const r of gradeGrantHeader({
      grant: wrongRouteGrant,
      requestRoute: "/v1/stream",
      discoveryPayTo: "0xdead",
      nowMs: Date.now(),
      seenNonceKeys: new Set(),
    })) {
      if (r.id === "client.grant.signing-route" && r.status === "fail") {
        const arr = killed.get(r.id) ?? [];
        arr.push("wrong-route-grade");
        killed.set(r.id, arr);
      }
    }

    const unkilled = MUST_KILL.filter((id) => !id.includes("hp21") && !id.includes("pending") && !killed.has(id));
    assert.equal(unkilled.length, 0, `MUST checks without killing mutant: ${unkilled.join(", ")}`);
  });
});