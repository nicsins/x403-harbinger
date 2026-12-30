#!/usr/bin/env node
/**
 * Prove hp21-security tests fail on the #23 base and pass on the current branch.
 * Run from repo root: npm run test:security-regression
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const BASE =
  process.env.HARBINGER_SECURITY_BASE_REF ?? "origin/dropship-research-superagency-x403-docs-v1-1-3cd9";
const testRel = "tests/hp21-security.test.ts";
const testAbs = join(root, testRel);

function runTest(label) {
  const r = spawnSync(
    process.execPath,
    ["--import", "tsx", "--test", testRel],
    {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        HARBINGER_SKIP_LIVE: "1",
        HP1_SUNSET: process.env.HP1_SUNSET || "2099-01-01T00:00:00Z",
      },
    },
  );
  console.log(`\n--- ${label} (exit ${r.status}) ---\n${r.stdout}${r.stderr}`);
  return r.status === 0;
}

function git(args) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (r.status !== 0) {
    console.error(r.stderr || r.stdout);
    process.exit(1);
  }
  return r.stdout.trim();
}

const head = git(["rev-parse", "HEAD"]);
const testBody = readFileSync(testAbs, "utf8");
const stashNeeded = git(["status", "--porcelain"]).length > 0;
if (stashNeeded) git(["stash", "push", "-u", "-m", "prove-security-regression"]);

try {
  git(["checkout", "--detach", BASE]);
  writeFileSync(join(root, testRel), testBody);
  const basePass = runTest(`BASE ${BASE} (expect FAIL)`);
  try {
    unlinkSync(testAbs);
  } catch {
    /* not present on BASE */
  }
  git(["checkout", "-f", head]);
  const fixPass = runTest(`FIX ${head} (expect PASS)`);

  if (basePass) {
    console.error("\nRegression proof failed: security tests passed on base — expected failure.");
    process.exit(1);
  }
  if (!fixPass) {
    console.error("\nRegression proof failed: security tests did not pass on fix branch.");
    process.exit(1);
  }
  console.log("\nRegression proof OK: fail on base, pass on fix.");
} finally {
  try {
    git(["checkout", head]);
  } catch { /* already on head */ }
  if (stashNeeded) git(["stash", "pop"]);
}