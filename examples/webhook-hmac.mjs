#!/usr/bin/env node
/**
 * Self-contained webhook body MAC (IMPLEMENTER-GUIDE.md §10).
 * Matches lib/hook-delivery.ts signBody — HMAC-SHA256, header sha256=<hex>.
 *
 *   node examples/webhook-hmac.mjs --secret <64-hex> --body '{"status":"fired"}'
 */
import { createHmac } from "node:crypto";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export function signWebhookBody(hookSecret, rawBodyUtf8) {
  return "sha256=" + createHmac("sha256", hookSecret).update(rawBodyUtf8).digest("hex");
}

async function main() {
  const { values: args } = parseArgs({
    options: {
      secret: { type: "string" },
      body: { type: "string", default: '{"protocol":"x403-HARBINGER/1.0","status":"fired"}' },
    },
  });
  if (!args.secret) {
    console.error("Usage: webhook-hmac.mjs --secret <64-hex-hookSecret> [--body <json>]");
    process.exit(2);
  }
  console.log(signWebhookBody(args.secret, args.body));
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isCli) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}