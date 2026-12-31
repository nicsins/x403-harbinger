/** Client-safe helpers for the /validate UI polish (no Node built-ins: imported by the client bundle). */

/** A report "passes" for the celebration when it is complete and has zero MUST failures (and ran at least one MUST). */
export function isCelebratoryReport(
  result: { meta?: { partial?: boolean }; report?: { counts?: { MUST?: { fail?: number; pass?: number } } } } | null,
): boolean {
  if (!result || result.meta?.partial) return false;
  const must = result.report?.counts?.MUST;
  if (!must) return false;
  return must.fail === 0 && (must.pass ?? 0) > 0;
}
