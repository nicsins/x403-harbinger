/** Clock indirection so monitor tests can advance a deadline without sleeping. */

import { previewSelfTest } from "@/lib/preview-selftest-context";

let override: (() => number) | null = null;

export function nowMs(): number {
  const synthetic = previewSelfTest.getStore();
  if (synthetic) return synthetic.now;
  return override ? override() : Date.now();
}

/** Tests only. Pass null to restore Date.now. */
export function setClockForTests(fn: (() => number) | null): void {
  override = fn;
}
