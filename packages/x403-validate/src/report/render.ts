/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 */
import type { ValidateReport } from "./canonical.js";

export function renderTerminal(report: ValidateReport): string {
  const lines: string[] = [
    `x403-validate ${report.toolVersion} · spec ${report.specVersion} · ${report.mode}`,
    `target: ${report.target}`,
    `hash: ${report.contentHash}`,
    "",
  ];
  const fails = report.checks.filter((c) => c.status === "fail");
  const skips = report.checks.filter((c) => c.status === "skip");
  lines.push(
    `MUST  pass=${report.counts.MUST.pass} fail=${report.counts.MUST.fail} skip=${report.counts.MUST.skip}`,
    `SHOULD pass=${report.counts.SHOULD.pass} fail=${report.counts.SHOULD.fail} skip=${report.counts.SHOULD.skip}`,
    "",
  );
  if (fails.length) {
    lines.push("Failures:");
    for (const f of fails) lines.push(`  ✗ ${f.id} [${f.level}] ${f.reasonCode ?? ""} (${f.run})`);
  } else lines.push("All executed MUST checks passed.");
  if (skips.length) {
    lines.push("", "Skipped:");
    for (const s of skips) lines.push(`  ○ ${s.id} — ${s.evidence?.summary ?? "skip"}`);
  }
  return lines.join("\n");
}

export function renderMarkdown(report: ValidateReport): string {
  const lines: string[] = [
    "# x403 validate report",
    "",
    `| Field | Value |`,
    `| --- | --- |`,
    `| Tool | ${report.toolVersion} |`,
    `| Spec | ${report.specVersion} |`,
    `| Mode | ${report.mode} |`,
    `| Target | \`${report.target}\` |`,
    `| Time | ${report.timestamp} |`,
    `| Content hash | \`${report.contentHash}\` |`,
    "",
    "## Summary",
    "",
    `- MUST: ${report.counts.MUST.pass} pass, ${report.counts.MUST.fail} fail, ${report.counts.MUST.skip} skip`,
    `- SHOULD: ${report.counts.SHOULD.pass} pass, ${report.counts.SHOULD.fail} fail, ${report.counts.SHOULD.skip} skip`,
    "",
    "## Checks",
    "",
    "| ID | § | Level | Status | Run | Reason |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const c of [...report.checks].sort((a, b) => a.id.localeCompare(b.id))) {
    lines.push(`| ${c.id} | ${c.specSection} | ${c.level} | ${c.status} | ${c.run} | ${c.reasonCode ?? ""} |`);
  }
  return lines.join("\n");
}