/**
 * Copyright (c) 2026 nicsins, kwizzlesurp, and Grokzilla. All rights reserved.
 * UNLICENSED — see LICENSE in this package.
 */
export const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as const;
export const TRANSFER_TOPIC0 =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef" as const;
export const NETWORK = "eip155:8453" as const;
export const HP2_MAX_SKEW_MS = 5 * 60 * 1000;
export const HP2_NONCE_TTL_MS = 2 * HP2_MAX_SKEW_MS;
export const GRANT_MONITOR_GRACE_MS = 5 * 60 * 1000;
export const HOUR_MS = 60 * 60 * 1000;

export const GRANT_POLICY = {
  "per-ping": { ttlMs: 24 * HOUR_MS, maxUses: 10 },
  session: { ttlMs: 24 * HOUR_MS, maxUses: 288 },
} as const;

/** SPEC §5.6 — hp1 sunset instant (ms). */
export const HP1_SUNSET_MS = Date.parse("2026-11-04T00:00:00Z");

export const HEADERS = {
  version: "X-Harbinger-Version",
  forbidden: "X-Harbinger-Forbidden",
  grant: "X-Harbinger-Grant",
  watch: "X-Harbinger-Watch",
  monitor: "X-Harbinger-Monitor",
  renew: "X-Harbinger-Renew",
  receipt: "X-Harbinger-Receipt",
  price: "X-Harbinger-Price",
  delivery: "X-Harbinger-Delivery",
  signature: "X-Harbinger-Signature",
  crawl: "X-Harbinger-Crawl",
  correlation: "X-Harbinger-Correlation",
  advantage: "X-Harbinger-Advantage-Window",
} as const;