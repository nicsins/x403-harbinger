/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runValidation } from "../src/run-engine.ts";
import { renderMarkdown } from "../src/report/render.ts";

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

async function main() {
  mkdirSync(join(pkgRoot, "reports"), { recursive: true });
  const report = await runValidation({ specVersion: "1.1", mode: "sandbox", target: "sandbox://local" });
  writeFileSync(join(pkgRoot, "reports/ci-sandbox.json"), JSON.stringify(report, null, 2));
  writeFileSync(join(pkgRoot, "reports/ci-sandbox.md"), renderMarkdown(report));
  console.log("wrote reports/ci-sandbox.json", report.counts);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});