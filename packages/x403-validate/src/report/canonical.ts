/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 */
import { createHash } from "node:crypto";
import type { CheckResult } from "../checks/types.js";

export type ValidateReport = {
  $schema: "x403-validate-report/1";
  toolVersion: string;
  specVersion: string;
  target: string;
  mode: string;
  timestamp: string;
  checks: CheckResult[];
  counts: { MUST: Record<CheckResult["status"], number>; SHOULD: Record<CheckResult["status"], number> };
  contentHash: string;
};

function redact(s: string): string {
  return s
    .replace(/0x[a-fA-F0-9]{64}/g, "0x<tx>")
    .replace(/hp2\.0x[a-fA-F0-9]+\.\d+\.0x[a-fA-F0-9]+/gi, "hp2.<redacted>")
    .replace(/hookSecret["']?\s*[:=]\s*["']?[a-f0-9]{64}/gi, "hookSecret:<redacted>");
}

export function sanitizeEvidence(ev?: CheckResult["evidence"]): CheckResult["evidence"] | undefined {
  if (!ev) return undefined;
  return {
    summary: ev.summary,
    request: ev.request ? redact(ev.request) : undefined,
    response: ev.response ? redact(ev.response) : undefined,
    detail: ev.detail ? redact(ev.detail) : undefined,
  };
}

export function buildCounts(checks: CheckResult[]): ValidateReport["counts"] {
  const levels = ["MUST", "SHOULD"] as const;
  const statuses = ["pass", "fail", "skip", "n/a"] as const;
  const counts = {
    MUST: Object.fromEntries(statuses.map((s) => [s, 0])) as Record<CheckResult["status"], number>,
    SHOULD: Object.fromEntries(statuses.map((s) => [s, 0])) as Record<CheckResult["status"], number>,
  };
  for (const c of checks) {
    if (c.level === "MUST" || c.level === "SHOULD") counts[c.level][c.status]++;
  }
  return counts;
}

/** Canonical JSON: sorted keys, checks sorted by id, no contentHash field. */
export function canonicalReportBody(input: Omit<ValidateReport, "contentHash">): string {
  const checks = [...input.checks]
    .map((c) => ({
      id: c.id,
      specSection: c.specSection,
      level: c.level,
      status: c.status,
      run: c.run,
      reasonCode: c.reasonCode ?? null,
      evidence: sanitizeEvidence(c.evidence) ?? null,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const obj = {
    $schema: input.$schema,
    toolVersion: input.toolVersion,
    specVersion: input.specVersion,
    target: input.target,
    mode: input.mode,
    timestamp: input.timestamp,
    checks,
    counts: input.counts,
  };
  return JSON.stringify(obj);
}

export function contentHash(body: Omit<ValidateReport, "contentHash">): string {
  return createHash("sha256").update(canonicalReportBody(body), "utf8").digest("hex");
}

export function finalizeReport(partial: Omit<ValidateReport, "contentHash">): ValidateReport {
  const hash = contentHash(partial);
  return { ...partial, contentHash: hash };
}