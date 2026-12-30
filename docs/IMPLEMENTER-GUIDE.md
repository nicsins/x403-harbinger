# Harbinger implementer guide (X403-HP-2)

End-to-end **paid watch** on the live finance watches. Assumes `x403-HARBINGER/1.0` and USDC on Base.

**Safety:** Do not send mainnet USDC unless you intend to pay. The reference client defaults to **dry-run**. Real transfer requires `--live-pay` (not exercised in QA automation).

## 1. Discovery

```bash
ORIGIN="https://www.x403-harbinger.com"
curl -sS "$ORIGIN/.well-known/harbinger" | jq '{
  protocol, payTo, asset, network,
  grant: .grant | {scheme, form, payTo, usdc},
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

Expect `403` + `X-Harbinger-Forbidden: grant-required`, headers `X-Harbinger-Price`, `X-Harbinger-Watch`.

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

## 5. EIP-191 signing (hp2)

Canonical UTF-8 message (`ROUTE` must be `/v1/stream` for stream polls):

```text
X403-HP-2 grant
tx: <txHash lowercase>
route: /v1/stream
ts: <unixSeconds>
```

**Exact bytes signed** (EIP-191):

```text
0x19 + "Ethereum Signed Message:\n" + len(message) + message_utf8
```

Example for `ts = 1700000000` (hex in `test-vectors/signatures.json`).

Grant header:

```text
hp2.<txHash>.<ts>.<0x-prefixed-65-byte-sig>
```

### TypeScript (viem)

```typescript
import { privateKeyToAccount } from "viem/accounts";

const route = "/v1/stream";
const ts = Math.floor(Date.now() / 1000);
const message = `X403-HP-2 grant\ntx: ${txHash.toLowerCase()}\nroute: ${route}\nts: ${ts}`;
const sig = await payer.signMessage({ message });
const grant = `hp2.${txHash}.${ts}.${sig}`;
```

### Python (eth_account)

```python
from eth_account import Account
from eth_account.messages import encode_defunct

message = (
    f"X403-HP-2 grant\n"
    f"tx: {tx_hash.lower()}\n"
    f"route: /v1/stream\n"
    f"ts: {ts}"
)
signed = Account.sign_message(encode_defunct(text=message), private_key)
grant = f"hp2.{tx_hash}.{ts}.{signed.signature.hex()}"
```

## 6. Open monitor

```bash
GRANT="hp2...."
curl -sS -D - -o /tmp/open.json \
  -H "Accept: application/json" \
  -H "X-Harbinger-Watch: $WATCH" \
  -H "X-Harbinger-Grant: $GRANT" \
  "$ORIGIN/v1/stream"
```

Expect `202`, body `status: "pending"`, header `X-Harbinger-Monitor: mon_…`.

## 7. Poll and renew

Each poll needs a **new** hp2 signature (same tx, new `ts`).

```bash
MON=$(jq -r .monitorId /tmp/open.json)
# build GRANT2 with fresh ts + signature
curl -sS \
  -H "Accept: application/json" \
  -H "X-Harbinger-Watch: $WATCH" \
  -H "X-Harbinger-Grant: $GRANT2" \
  -H "X-Harbinger-Monitor: $MON" \
  "$ORIGIN/v1/stream"
```

When `pollAfter` (30 s) elapses, poll again until `fired` or `no-move`.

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

## 10. Webhook optional path

```bash
curl -sS -X POST "$ORIGIN/v1/hooks" \
  -H "Content-Type: application/json" \
  -H "X-Harbinger-Watch: $WATCH" \
  -H "X-Harbinger-Grant: $GRANT" \
  -d '{"callbackUrl":"https://your.app/hook"}'
```

Verify delivery MAC:

```text
X-Harbinger-Signature: sha256=<hmac-sha256-hex of raw body with hookSecret>
```

## Reference client

See `examples/harbinger-client.mjs` — dry-run by default; `--live-pay` performs real USDC (disabled in CI).