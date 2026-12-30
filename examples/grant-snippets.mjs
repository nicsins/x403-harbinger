/**
 * Canonical grant builders mirrored from docs/IMPLEMENTER-GUIDE.md.
 * Used by the examples harness to prove doc snippets match lib/grant.ts.
 */
import { createHmac } from "node:crypto";

/** IMPLEMENTER-GUIDE §5 — hp2.1 (production). */
export function implementerHp21Message(txHash, watchId, route = "/v1/stream", ts) {
  return `X403-HP-2.1 grant\ntx: ${txHash.toLowerCase()}\nroute: ${route}\nwatch: ${watchId}\nts: ${ts}`;
}

export function implementerHp21GrantWire(txHash, ts, signature) {
  return `hp2.1.${txHash}.${ts}.${signature}`;
}

/** IMPLEMENTER-GUIDE legacy transition — hp2 (watch not in message). */
export function implementerHp2Message(txHash, route = "/v1/stream", ts) {
  return `X403-HP-2 grant\ntx: ${txHash.toLowerCase()}\nroute: ${route}\nts: ${ts}`;
}

export function implementerHp2GrantWire(txHash, ts, signature) {
  return `hp2.${txHash}.${ts}.${signature}`;
}

/** IMPLEMENTER-GUIDE §10 — webhook delivery MAC (not EIP-191). */
export function implementerWebhookSignature(secret, body) {
  return "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
}