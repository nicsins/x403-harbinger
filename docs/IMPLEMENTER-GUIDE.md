# Harbinger implementer guide (X403-HP-2)

End-to-end **paid watch** on the live finance watches. Assumes `x403-HARBINGER/1.0` and USDC on Base.

**Safety:** Do not send mainnet USDC unless you intend to pay. Examples default to **dry-run** / throwaway keys. Real redemption uses a tx you already sent (see reference client).

Runnable examples (quoted below):

| Language | File |
|---|---|
| TypeScript / Node (viem, **hp2.1** default) | `examples/hp2-grant.mjs` |
| Python (eth-account 0.14, **hp2.1** default) | `examples/hp2-grant.py` |
| Webhook HMAC | `examples/webhook-hmac.mjs` |
| Handshake client | `examples/harbinger-client.mjs` |

## 1. Discovery

```bash
ORIGIN="https://www.x403-harbinger.com"
curl -sS "$ORIGIN/.well-known/harbinger" | jq '{
  protocol, payTo, asset, network,
  grant: .grant | {scheme, preferred, schemes, form, payTo, usdc, hp21},
  notify
}'
```

**You MUST record:**

- `payTo` — only treasury address you may pay.
- `grant.usdc` — USDC contract: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`.
- `notify.sse` — `/v1/stream` when not paused.

List watches:

```bash
curl -sS "$ORIGIN/v1/watches" | jq '.watches[] | {id, priceUsdc, billing, advantageMs}'
```

Pick a finance watch (example `w_btc_10_1h`).

## 2. Read the 403 challenge

```bash
WATCH="w_btc_10_1h"
curl -sS -D - -o /tmp/challenge.json \
  -H "Accept: application/json" \
  -H "X-Harbinger-Watch: $WATCH" \
  "$ORIGIN/v1/stream"
```

Expect `403` + `X-Harbinger-Forbidden: grant-required`, headers `X-Harbinger-Price`, `X-Harbinger-Watch`, and `X-Harbinger-Delivery` listing only **live** rails on this edge (e.g. `sse` when AgentMail is paused in discovery).

```bash
jq '{forbidden, watch, price, payTo, asset, grant}' /tmp/challenge.json
```

## 3. Check payTo against discovery

```bash
DISC_PAY=$(curl -sS "$ORIGIN/.well-known/harbinger" | jq -r .payTo)
CHAL_PAY=$(jq -r .payTo /tmp/challenge.json)
test "$DISC_PAY" = "$CHAL_PAY" && echo "payTo OK" || echo "MISMATCH"
```

If mismatch, **stop** — do not pay.

## 4. USDC transfer (manual / wallet)

Send **at least** `priceUsdc` USDC (6 decimals) on Base:

- **To:** `payTo` from discovery.
- **Token:** `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`.
- Note the transaction hash `txHash`.

Dry-run (no chain):

```text
[dry-run] transfer 220000 atomic USDC to <payTo> tx=0x<your-tx>
```

The publisher also credits **legacy** `payTo` addresses for old receipts only (see SPEC §4); new payments **MUST** use current discovery `payTo`.

## 5. EIP-191 signing (hp2.1)

Production grants **MUST** include the watch id in the signed message. Legacy **hp2** (no watch line) is still accepted during transition; new clients MUST use hp2.1.

Canonical UTF-8 message (`route` is the request pathname without a leading `/api` prefix; `watch` must match `X-Harbinger-Watch`):

```text
X403-HP-2.1 grant
tx: <txHash lowercase>
route: <canonical path>
watch: <watchId>
ts: <unixSeconds>
```

| Rail | Signed `route` |
|---|---|
| Stream poll / open | `/v1/stream` |
| Webhook register / poll | `/v1/hooks` |
| Patrol | `/v1/patrol` |

**Exact bytes signed** (EIP-191):

```text
0x19 + "Ethereum Signed Message:\n" + len(message) + message_utf8
```

Fixed test vectors are in `test-vectors/signatures.json` (`hp2.1` and legacy `hp2` schemes). Offline check:

```bash
node examples/hp2-grant.mjs --vector stream-watch-btc10
python3 examples/hp2-grant.py --vector stream-watch-btc10   # pip install 'eth-account==0.14.0'
# Legacy hp2 (transition only):
node examples/hp2-grant.mjs --legacy-hp2 --vector stream-basic
LEGACY_HP2=1 python3 examples/hp2-grant.py --legacy-hp2 --vector stream-basic
```

Grant header:

```text
hp2.1.<txHash>.<ts>.<0x-prefixed-signature>
```

EOA signatures are 65 bytes (130 hex chars after `0x`). ERC-1271 / ERC-6492 smart-wallet signatures may be longer (up to 4096 bytes in the wire form).

### TypeScript (viem) — `examples/hp2-grant.mjs`

```javascript
import { privateKeyToAccount } from "viem/accounts";

const route = "/v1/stream";
const watchId = "w_btc_10_1h";
const ts = Math.floor(Date.now() / 1000);
const message = `X403-HP-2.1 grant\ntx: ${txHash.toLowerCase()}\nroute: ${route}\nwatch: ${watchId}\nts: ${ts}`;
const sig = await payer.signMessage({ message });
const grant = `hp2.1.${txHash}.${ts}.${sig}`;
```

### Python (eth_account 0.14) — `examples/hp2-grant.py`

```python
from eth_account import Account
from eth_account.messages import encode_defunct

message = (
    f"X403-HP-2.1 grant\n"
    f"tx: {tx_hash.lower()}\n"
    f"route: /v1/stream\n"
    f"watch: {watch_id}\n"
    f"ts: {ts}"
)
signed = Account.sign_message(encode_defunct(text=message), private_key=private_key)
sig = signed.signature.to_0x_hex()
grant = f"hp2.1.{tx_hash}.{ts}.{sig}"
```

Legacy hp2 (transition only): omit the `watch:` line and use the `hp2.` wire prefix; see `signatures.json` scheme `hp2`.

## 6. Open monitor (stream)

Watch id: header `X-Harbinger-Watch` **or** query `?watch=` on `GET /v1/stream` / `GET /v1/hooks`.

```bash
GRANT="hp2.1...."
curl -sS -D - -o /tmp/open.json \
  -H "Accept: application/json" \
  -H "X-Harbinger-Watch: $WATCH" \
  -H "X-Harbinger-Grant: $GRANT" \
  "$ORIGIN/v1/stream"
```

JSON clients expect **`202`** with `status: "pending"` and `X-Harbinger-Monitor: mon_…`.

With `Accept: text/event-stream`, the edge returns **`200`** and one SSE event (`pending`, `ping`, or `no-move`), then closes.

## 7. Poll and renew

Each poll needs a **new** hp2.1 signature (same tx, watch, and **route**, new `ts`).

```bash
MON=$(jq -r .monitorId /tmp/open.json)
# build GRANT2 with fresh ts + signature for route /v1/stream
curl -sS \
  -H "Accept: application/json" \
  -H "X-Harbinger-Watch: $WATCH" \
  -H "X-Harbinger-Grant: $GRANT2" \
  -H "X-Harbinger-Monitor: $MON" \
  "$ORIGIN/v1/stream"
```

**Polling loop (sketch):** after open, repeat until `fired` or `no-move`:

1. Wait until `pollAfter` (30 s) from the last response.
2. Mint `GRANT2` with a **new** `ts` (second resolution) and sign `/v1/stream`.
3. `GET /v1/stream` with watch, monitor, and grant headers.
4. Stop when `status` is `fired` or `no-move`.

**Replay warning:** `ts` is whole seconds; ECDSA is deterministic. Two signatures in the **same** second for the same tx/route are identical — the second request gets `grant-replayed`. Space polls by at least one second, preferably use `pollAfter`.

**Renew** after a terminal result if quota remains:

```bash
curl -sS -H "X-Harbinger-Renew: 1" -H "X-Harbinger-Watch: $WATCH" \
  -H "X-Harbinger-Grant: $GRANT_FRESH" "$ORIGIN/v1/stream"
```

## 8. Fire vs no-move

| `status` | `consumed` | Meaning |
|---|---|---|
| `fired` | `true` | Threshold move after start; `X-Harbinger-Receipt` set |
| `no-move` | `false` | Window ended; grant credit not spent |
| `pending` | `false` | Keep polling |

Fire body includes measured `correlation` and catalog `advantageMs`.

## 9. Receipt

On fire, persist:

- Header `X-Harbinger-Receipt` (e.g. `rcpt.w_btc_10_1h.<txPrefix>.<random>`).
- JSON `receipt` field and `settleTx`.

## 10. Webhook path

Registration and polls **MUST** sign `route: /v1/hooks` (do not reuse a `/v1/stream` grant). Body may include `watchId` instead of the watch header.

```bash
# GRANT_HOOKS = fresh hp2 for /v1/hooks
curl -sS -X POST "$ORIGIN/v1/hooks" \
  -H "Content-Type: application/json" \
  -H "X-Harbinger-Watch: $WATCH" \
  -H "X-Harbinger-Grant: $GRANT_HOOKS" \
  -d '{"callbackUrl":"https://your.app/hook"}'
```

Hook **403** responses are only `{"forbidden":"<reason>"}` (no challenge `payTo` fields).

Poll hook result:

```bash
curl -sS -H "Accept: application/json" \
  -H "X-Harbinger-Grant: $GRANT_HOOKS_POLL" \
  -H "X-Harbinger-Watch: $WATCH" \
  -H "X-Harbinger-Monitor: $MON" \
  "$ORIGIN/v1/hooks"
```

Without `X-Harbinger-Monitor`, `GET /v1/hooks` may resolve the monitor by grant + watch.

Verify delivery MAC (`examples/webhook-hmac.mjs`):

```text
X-Harbinger-Signature: sha256=<hmac-sha256-hex of raw body with hookSecret>
```

The pump delivers fired JSON on a schedule (Vercel cron `0 12 * * *` UTC unless your deployment changes it). Polling is still recommended.

## Patrol (quota)

Each successful `POST /v1/patrol` **consumes one** prepaid unit (same binding as stream). Default watch when the header is omitted: `w_btc_10_1h`. Sign `route: /v1/patrol`.

## Reference client

`examples/harbinger-client.mjs` — dry-run by default (discovery + 403 only). With `--live-pay` it **redeems** a grant for a **tx you already paid** (`HARBINGER_TX_HASH` + `HP2_GRANT_PRIVATE_KEY` in the environment); it does not send USDC or poll. See §7 for polling. Do not pass keys on the CLI (they show up in `ps` and shell history).

```bash
node examples/harbinger-client.mjs
export HP2_GRANT_PRIVATE_KEY=0x... HARBINGER_TX_HASH=0x...
node examples/harbinger-client.mjs --live-pay
```

**Examples harness (CI + local):**

```bash
npm run test:examples          # vectors + doc snippets vs lib/grant.ts + stubbed acceptance
npm run test:examples:live     # unpaid 403 flow against HARBINGER_LIVE_ORIGIN (preview or prod)
```