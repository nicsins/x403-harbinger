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

type Store = {
  getStore(): PreviewSelfTestScope | undefined;
  run<R>(scope: PreviewSelfTestScope, callback: () => R): R;
};

// Shared modules (such as the clock) also reach client bundles, so the server
// registers its AsyncLocalStorage here instead of importing a Node module.
const g = globalThis as unknown as { __harbingerPreviewSelfTest?: Store };

export function registerPreviewSelfTest(store: Store): void {
  g.__harbingerPreviewSelfTest = store;
}

/** Request-local isolation for the preview-only synthetic fire. */
export const previewSelfTest: Store = {
  getStore() {
    return g.__harbingerPreviewSelfTest?.getStore();
  },
  run(scope, callback) {
    const store = g.__harbingerPreviewSelfTest;
    if (!store) throw new Error("preview self-test context unavailable");
    return store.run(scope, callback);
  },
};
