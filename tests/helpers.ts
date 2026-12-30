import { readFileSync } from "node:fs";
import { join } from "node:path";
import { privateKeyToAccount } from "viem/accounts";
import { hp2Message } from "../lib/grant";
import { nowMs } from "../lib/clock";

/** Pinned “now” for route/monitor tests: before hp1 sunset, stable deadlines. */
export const TEST_CLOCK_MS = Date.parse("2026-10-21T23:00:00Z");

/** Documented throwaway key (test-vectors/keys.json). Never a funded wallet. */
export const TEST_GRANT_PRIVATE_KEY =
  "0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" as const;
export const testGrantAccount = privateKeyToAccount(TEST_GRANT_PRIVATE_KEY);

let hp2Seq = 0;
export function resetHp2Seq(): void {
  hp2Seq = 0;
}

export async function mintHp2Grant(txHash: string, route: string, ts?: number): Promise<string> {
  const sec = ts ?? Math.floor(nowMs() / 1000) + hp2Seq++;
  const sig = await testGrantAccount.signMessage({ message: hp2Message(txHash, route, sec) });
  return `hp2.${txHash}.${sec}.${sig}`;
}

export async function grantHeader(txHash: string, route: string): Promise<Record<string, string>> {
  return { "X-Harbinger-Grant": await mintHp2Grant(txHash, route) };
}

/** RPC receipts with USDC paid by `testGrantAccount` (hp2 signer matches payer). */
export function receiptsForTestPayer(extra: Record<string, unknown> = {}): Record<string, unknown> {
  const p = testGrantAccount.address;
  return {
    [REAL_TX]: {
      status: "0x1",
      blockNumber: "0x1",
      from: p,
      logs: [transferLog(220000, PAY_TO_TOPIC, USDC, addrTopic(p))],
    },
    [MARKET_TX]: {
      status: "0x1",
      blockNumber: "0x1",
      from: p,
      logs: [transferLog(4000, PAY_TO_TOPIC, USDC, addrTopic(p))],
    },
    ...extra,
  };
}

export const REAL_TX = "0xc3fd6b6fbfb0da9b9412225be0e1a0bad35dde6cfd3cc2bbe585c333e85d60ef"; // 0.22 USDC, w_btc_10_1h
export const MARKET_TX = "0x72c0fb2f90b212492c4faf1253f6bced09fb6cd5e70ab7bc911948f4d9994a8d"; // 0.004 USDC marketplace settle
export const FAKE_TX = "0x" + "ab".repeat(32);
export const PAY_TO_TOPIC = "0x000000000000000000000000da1eab46918882f8656a41cf9fca80e2415369d1";
export const OTHER_TOPIC = "0x0000000000000000000000001111111111111111111111111111111111111111";
export const PAYER_TOPIC = "0x000000000000000000000000708755c5f9ec60ab416d956e1ed3c15775372b52";
export const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
export const TOPIC0 = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

export function fixture(tx: string): unknown {
  return JSON.parse(readFileSync(join(__dirname, "fixtures", `receipt-${tx.slice(2)}.json`), "utf8"));
}

export function addrTopic(addr: string): string {
  return "0x" + addr.replace(/^0x/i, "").toLowerCase().padStart(64, "0");
}

export function transferLog(atomic: number, toTopic = PAY_TO_TOPIC, address = USDC, fromTopic = PAYER_TOPIC) {
  return { address, topics: [TOPIC0, fromTopic, toTopic], data: "0x" + atomic.toString(16).padStart(64, "0") };
}

export function synthTx(n: number): string {
  return "0x" + n.toString(16).padStart(64, "0");
}

/** Minimal JSON-RPC stubs so hp2 EOA verify stays offline (no Base RPC). */
function hermeticRpcStub(method: string): unknown {
  switch (method) {
    case "eth_chainId":
      return "0x2105";
    case "eth_getCode":
      return "0x";
    case "eth_blockNumber":
      return "0x1";
    default:
      throw new Error(`unexpected RPC in unit tests: ${method}`);
  }
}

/** Mock global fetch as a Base JSON-RPC endpoint serving canned receipts. */
export function mockRpc(
  receipts: Record<string, unknown>,
  other?: (method: string, params: unknown[]) => unknown,
) {
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const parsed = JSON.parse(String(init?.body ?? "{}"));
    if (Array.isArray(parsed)) throw new Error("unexpected rpc batch");
    const req = parsed as { id?: number; method: string; params: string[] };
    if (req.method !== "eth_getTransactionReceipt") {
      const result = other ? other(req.method, req.params) : hermeticRpcStub(req.method);
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: req.id ?? 1, result }), {
        headers: { "content-type": "application/json" },
      });
    }
    const tx = String(req.params[0]).toLowerCase();
    calls.push(tx);
    const result = receipts[tx] ?? null;
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), {
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { calls, restore: () => (globalThis.fetch = original) };
}

export function defaultReceipts(): Record<string, unknown> {
  return { [REAL_TX]: fixture(REAL_TX), [MARKET_TX]: fixture(MARKET_TX) };
}

const ENV_KEYS = [
  "VERCEL_ENV",
  "ALLOW_DEMO_GRANT",
  "GRANT_STORE",
  "KV_REST_API_URL",
  "KV_REST_API_TOKEN",
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
  "BASE_RPC_URL",
  "CRON_SECRET",
  "HP1_SUNSET",
];
export function withEnv(env: Record<string, string | undefined>) {
  const saved: Record<string, string | undefined> = {};
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  for (const [k, v] of Object.entries(env)) if (v !== undefined) process.env[k] = v;
  return () => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  };
}

export function resetSharedStore() {
  const g = globalThis as { __harbingerGrantStore?: unknown; __harbingerMonitorStore?: unknown };
  g.__harbingerGrantStore = undefined;
  g.__harbingerMonitorStore = undefined;
}
