import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runClientMode } from "../src/modes/client.ts";

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = join(pkgRoot, "../..");

function failedWith(report: { checks: Array<{ status: string; reasonCode?: string; id: string }> }, idOrCode: string) {
  return report.checks.some(
    (c) =>
      c.status === "fail" &&
      (c.id === idOrCode || c.reasonCode === idOrCode),
  );
}

describe("client mode", () => {
  test("no-op child fails client-no-requests", async () => {
    const report = await runClientMode({
      specVersion: "1.1",
      command: [process.execPath, "-e", "process.exit(0)"],
    });
    assert.ok(failedWith(report, "client-no-requests"), "expected client-no-requests failure");
    assert.ok(failedWith(report, "client.grant.requests"));
  });

  test("wrong-route grant fails signing-route", async () => {
    const report = await runClientMode({
      specVersion: "1.1",
      command: [process.execPath, join(pkgRoot, "tests/fixtures/wrong-route-client.mjs")],
    });
    assert.ok(failedWith(report, "client.grant.signing-route"));
    const signing = report.checks.find((c) => c.id === "client.grant.signing-route");
    assert.equal(signing?.reasonCode, "grant-route-required");
  });

  test("reference redeem fixtures pass client grant checks", async () => {
    for (const fixture of ["redeem-stream-hp21.mjs", "redeem-stream-hp2.mjs"] as const) {
      const report = await runClientMode({
        specVersion: "1.1",
        command: [process.execPath, join(pkgRoot, "tests/fixtures", fixture)],
      });
      const grantFails = report.checks.filter(
        (c) => c.id.startsWith("client.grant.") && c.level === "MUST" && c.status === "fail",
      );
      assert.equal(
        grantFails.length,
        0,
        `${fixture} grant failures: ${grantFails.map((c) => c.id).join(", ")}`,
      );
      assert.ok(!failedWith(report, "client-no-requests"), fixture);
    }

    const harbinger = await runClientMode({
      specVersion: "1.1",
      command: [
        process.execPath,
        join(repoRoot, "examples/harbinger-client.mjs"),
        "--watch",
        "w_test_fast",
        "--live-pay",
      ],
    });
    const harbingerFails = harbinger.checks.filter(
      (c) => c.id.startsWith("client.grant.") && c.level === "MUST" && c.status === "fail",
    );
    assert.equal(harbingerFails.length, 0);
    assert.ok(!failedWith(harbinger, "client-no-requests"));
  });
});