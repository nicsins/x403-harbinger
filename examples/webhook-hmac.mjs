#!/usr/bin/env node
/**
 * Self-contained webhook body MAC (IMPLEMENTER-GUIDE.md §10).
 * Matches lib/hook-delivery.ts signBody — HMAC-SHA256, header sha256=<hex>.
 *
 * Hook secret: set HARBINGER_HOOK_SECRET (or read from stdin). Do not pass --secret on the CLI.
 *
 *   export HARBINGER_HOOK_SECRET=<64-hex>
 *   node examples/webhook-hmac.mjs --body '{"status":"fired"}'
 *   echo -n "<64-hex>" | node examples/webhook-hmac.mjs --body '{"status":"fired"}'
 */
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export function signWebhookBody(hookSecret, rawBodyUtf8) {
  return "sha256=" + createHmac("sha256", hookSecret).update(rawBodyUtf8).digest("hex");
}

async function resolveHookSecret() {
  const fromEnv = process.env.HARBINGER_HOOK_SECRET || process.env.HOOK_SECRET;
  if (fromEnv?.trim()) return fromEnv.trim();
  if (!process.stdin.isTTY) {
    const stdin = readFileSync(0, "utf8").trim();
    if (stdin) return stdin;
  }
  throw new Error("Set HARBINGER_HOOK_SECRET in the environment or pipe the secret on stdin.");
}

async function main() {
  const { values: args } = parseArgs({
    options: {
      body: { type: "string", default: '{"protocol":"x403-HARBINGER/1.0","status":"fired"}' },
    },
  });
  let secret;
  try {
    secret = await resolveHookSecret();
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    console.error("Usage: HARBINGER_HOOK_SECRET=<64-hex> webhook-hmac.mjs [--body <json>]");
    process.exit(2);
  }
  console.log(signWebhookBody(secret, args.body));
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isCli) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}