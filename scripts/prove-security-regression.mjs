#!/usr/bin/env node
/**
 * Prove hp21 security + stream-race tests fail on main (pre-hp2.1) and pass on the fix branch.
 * Run from repo root: npm run test:security-regression
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const BASE =
  process.env.HARBINGER_SECURITY_BASE_REF ?? "origin/main";
const testRels = ["tests/hp21-security.test.ts", "tests/hp21-stream-race.test.ts"];
const testBodies = Object.fromEntries(
  testRels.map((rel) => [rel, { abs: join(root, rel), body: readFileSync(join(root, rel), "utf8") }]),
);

function runTest(label) {
  const r = spawnSync(
    process.execPath,
    ["--import", "tsx", "--test", ...testRels],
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
/** After hp2.1 lands on main (#24), base already ships the security tests — proof is pass-on-head only. */
function baseAlreadyShipsHp21Security() {
  const r = spawnSync("git", ["cat-file", "-e", `${BASE}:tests/hp21-security.test.ts`], {
    cwd: root,
    encoding: "utf8",
  });
  return r.status === 0;
}

const headOnly = baseAlreadyShipsHp21Security();
if (headOnly) {
  console.log(`\n${BASE} already contains hp21 security tests; running pass-on-head proof only.\n`);
  const fixPass = runTest(`HEAD ${head} (expect PASS)`);
  if (!fixPass) {
    console.error("\nRegression proof failed: hp21 security tests did not pass on this branch.");
    process.exit(1);
  }
  console.log("\nRegression proof OK: hp21 security on main; branch passes.");
  process.exit(0);
}

const stashNeeded = git(["status", "--porcelain"]).length > 0;
if (stashNeeded) git(["stash", "push", "-u", "-m", "prove-security-regression"]);

try {
  git(["checkout", "--detach", BASE]);
  for (const rel of testRels) {
    writeFileSync(testBodies[rel].abs, testBodies[rel].body);
  }
  const basePass = runTest(`BASE ${BASE} (expect FAIL)`);
  for (const rel of testRels) {
    try {
      unlinkSync(testBodies[rel].abs);
    } catch {
      /* not present on BASE */
    }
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