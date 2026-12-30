#!/usr/bin/env node
/**
 * Prove hp21 security + stream-race tests fail on pre-hp2.1 base and pass on the current branch.
 * Default base is the parent of merge 65b0c3b (#24); override with HARBINGER_SECURITY_BASE_REF.
 * Run from repo root: npm run test:security-regression
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const BASE =
  process.env.HARBINGER_SECURITY_BASE_REF ?? "origin/main";
const testRels = [
  "tests/hp21-security.test.ts",
  "tests/hp21-stream-race.test.ts",
  "tests/red-team-security.test.ts",
  "tests/crawl-gate-hotfix.test.ts",
];
const testBodies = Object.fromEntries(
  testRels.map((rel) => [rel, { abs: join(root, rel), body: readFileSync(join(root, rel), "utf8") }]),
);
/** Lib files HEAD tests import that may be absent on BASE (regression inject). */
const supportLibRels = ["lib/env.ts"];

function readFromGit(ref, rel) {
  const r = spawnSync("git", ["show", `${ref}:${rel}`], { cwd: root, encoding: "utf8" });
  if (r.status !== 0) return null;
  return r.stdout;
}

function materializeSupportLibs(ref) {
  for (const rel of supportLibRels) {
    const body = readFromGit(ref, rel);
    if (body) writeFileSync(join(root, rel), body);
  }
}

function removeSupportLibs() {
  for (const rel of supportLibRels) {
    try {
      if (readFromGit(BASE, rel) === null) unlinkSync(join(root, rel));
    } catch {
      /* already absent */
    }
  }
}

function runTest(label) {
  const r = spawnSync(
    process.execPath,
    ["--import", "tsx", "--test", "--test-concurrency=1", ...testRels],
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
function baseHasFile(rel) {
  const r = spawnSync("git", ["cat-file", "-e", `${BASE}:${rel}`], { cwd: root, encoding: "utf8" });
  return r.status === 0;
}

const redTeamOnBase = baseHasFile("tests/red-team-security.test.ts");
const headOnly = redTeamOnBase && testRels.every(baseHasFile);
if (headOnly) {
  console.log(`\n${BASE} already contains security regression tests; running pass-on-head proof only.\n`);
  const fixPass = runTest(`HEAD ${head} (expect PASS)`);
  if (!fixPass) {
    console.error("\nRegression proof failed: security tests did not pass on this branch.");
    process.exit(1);
  }
  console.log("\nRegression proof OK: security tests on base; branch passes.");
  process.exit(0);
}

const stashNeeded = git(["status", "--porcelain"]).length > 0;
if (stashNeeded) git(["stash", "push", "-u", "-m", "prove-security-regression"]);

try {
  git(["checkout", "--detach", BASE]);
  for (const rel of testRels) {
    writeFileSync(testBodies[rel].abs, testBodies[rel].body);
  }
  materializeSupportLibs(head);
  const basePass = runTest(`BASE ${BASE} (expect FAIL)`);
  for (const rel of testRels) {
    try {
      unlinkSync(testBodies[rel].abs);
    } catch {
      /* not present on BASE */
    }
  }
  removeSupportLibs();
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