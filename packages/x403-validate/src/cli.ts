#!/usr/bin/env node
/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 */
import { parseArgs } from "node:util";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { runValidation } from "./run-engine.js";
import { getCheckById } from "./checks/registry.js";
import type { CheckResult } from "./checks/types.js";
import { renderMarkdown, renderTerminal } from "./report/render.js";
import { runClientMode } from "./modes/client.js";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    spec: { type: "string", default: "1.1" },
    json: { type: "string" },
    md: { type: "string" },
    help: { type: "boolean", default: false },
  },
});

function blockingMustFails(report: { checks: CheckResult[] }): number {
  let n = 0;
  for (const r of report.checks) {
    if (r.level !== "MUST" || r.status !== "fail") continue;
    if (getCheckById(r.id)?.deferFailUntilService) continue;
    n += 1;
  }
  return n;
}

function usage() {
  console.log(`x403-validate — Harbinger conformance (preview)

Usage:
  x403-validate sandbox [--spec 1.1] [--json report.json] [--md report.md]
  x403-validate server <url> [--spec 1.1] [--json report.json]
  x403-validate client -- <command ...> [--spec 1.1]

Spec: only checks registered for --spec run.`);
}

async function main() {
  if (values.help || !positionals.length) {
    usage();
    process.exit(positionals.length ? 0 : 1);
  }
  const cmd = positionals[0]!;
  const spec = values.spec ?? "1.1";

  if (cmd === "client") {
    const dash = positionals.indexOf("--");
    let child = dash >= 0 ? positionals.slice(dash + 1) : [];
    if (!child.length) {
      const sep = process.argv.indexOf("--");
      if (sep >= 0) child = process.argv.slice(sep + 1);
      else if (positionals.length > 1) child = positionals.slice(1);
    }
    if (!child.length) {
      console.error("client mode requires: x403-validate client -- <cmd...>");
      process.exit(1);
    }
    const report = await runClientMode({ specVersion: spec, command: child });
    emitReport(report, values.json, values.md);
    process.exit(report.counts.MUST.fail > 0 ? 1 : 0);
  }

  if (cmd === "sandbox") {
    const report = await runValidation({ specVersion: spec, mode: "sandbox", target: "sandbox://local" });
    emitReport(report, values.json, values.md);
    process.exit(blockingMustFails(report) > 0 ? 1 : 0);
  }

  if (cmd === "server") {
    const url = positionals[1];
    if (!url) {
      console.error("server mode requires URL");
      process.exit(1);
    }
    const report = await runValidation({ specVersion: spec, mode: "server", target: url });
    emitReport(report, values.json, values.md);
    process.exit(blockingMustFails(report) > 0 ? 1 : 0);
  }

  console.error(`unknown command ${cmd}`);
  usage();
  process.exit(1);
}

function emitReport(
  report: Awaited<ReturnType<typeof runValidation>>,
  jsonPath?: string,
  mdPath?: string,
) {
  console.log(renderTerminal(report));
  if (jsonPath) {
    mkdirSync(dirname(jsonPath), { recursive: true });
    writeFileSync(jsonPath, JSON.stringify(report, null, 2));
    console.log(`wrote ${jsonPath}`);
  }
  if (mdPath) {
    mkdirSync(dirname(mdPath), { recursive: true });
    writeFileSync(mdPath, renderMarkdown(report));
    console.log(`wrote ${mdPath}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});