#!/usr/bin/env node
import { spawnSync } from "node:child_process";

const isCi = process.env.CI === "true" || process.env.GITHUB_ACTIONS === "true";
const env = { ...process.env };
if (isCi) {
  delete env.HARBINGER_SKIP_LIVE;
  delete env.CONFORMANCE_ALLOW_OFFLINE;
}

const args = ["--import", "tsx", "--test", "--test-reporter", "spec", "tests/conformance-live.test.ts"];
const r = spawnSync(process.execPath, args, { env, encoding: "utf8" });
const out = (r.stdout ?? "") + (r.stderr ?? "");
process.stdout.write(r.stdout ?? "");
process.stderr.write(r.stderr ?? "");

if (r.status !== 0) process.exit(r.status ?? 1);

if (isCi) {
  const skippedMatch = out.match(/ℹ skipped (\d+)/);
  const skipped = skippedMatch ? Number(skippedMatch[1]) : 0;
  if (skipped > 0 || /# SKIP|﹣/.test(out)) {
    console.error("CI conformance must not skip tests");
    process.exit(1);
  }
}
process.exit(0);