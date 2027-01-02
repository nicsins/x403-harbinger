#!/usr/bin/env node
/**
 * Unit suite: all tests/*.test.ts except conformance-live (run via test:conformance).
 * Hermetic by default. Optional live receipt spot-check: HARBINGER_LIVE_RECEIPTS=1 (not CI).
 */
import { readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";

const isCi = process.env.CI === "true" || process.env.GITHUB_ACTIONS === "true";
const files = readdirSync("tests")
  .filter(
    (f) =>
      f.endsWith(".test.ts") &&
      f !== "conformance-live.test.ts" &&
      f !== "live-receipt-live.test.ts",
  )
  .sort()
  .map((f) => `tests/${f}`);

const env = { ...process.env };
// Unit tests must never send real email.
delete env.RESEND_API_KEY;
if (!isCi && env.HARBINGER_SKIP_LIVE !== "0") {
  env.HARBINGER_SKIP_LIVE = "1";
}
if (isCi) {
  delete env.HARBINGER_LIVE_RECEIPTS;
  delete env.CONFORMANCE_ALLOW_OFFLINE;
}

const args = ["--import", "tsx", "--test", "--test-concurrency=1", "--test-reporter", "spec", ...files];
const r = spawnSync(process.execPath, args, { env, encoding: "utf8" });
const out = (r.stdout ?? "") + (r.stderr ?? "");
process.stdout.write(r.stdout ?? "");
process.stderr.write(r.stderr ?? "");

if (r.status !== 0) process.exit(r.status ?? 1);

if (isCi) {
  const skippedMatch = out.match(/ℹ skipped (\d+)/);
  const skipped = skippedMatch ? Number(skippedMatch[1]) : 0;
  if (skipped > 0) {
    console.error(`CI unit suite must not skip tests (skipped ${skipped})`);
    process.exit(1);
  }
  if (/# SKIP|﹣/.test(out)) {
    console.error("CI unit suite must not skip tests (SKIP markers in output)");
    process.exit(1);
  }
}

process.exit(0);