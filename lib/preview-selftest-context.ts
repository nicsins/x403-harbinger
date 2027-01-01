import { AsyncLocalStorage } from "node:async_hooks";
import type { MonitorStore } from "@/lib/monitor-store";
import type { FiredLogStore, FiredRecord } from "@/lib/fired-log";

export type PreviewSelfTestScope = {
  monitors: MonitorStore;
  log: FiredLogStore;
  now: number;
  price: number;
  writes: Promise<void>[];
  written: FiredRecord[];
};

/** Request-local isolation for the preview-only synthetic fire. */
export const previewSelfTest = new AsyncLocalStorage<PreviewSelfTestScope>();
