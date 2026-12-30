# Harbinger HTTP errors (live edge)

All Harbinger JSON bodies use `application/vnd.x403.harbinger+json` unless noted. Watch-bound **403** responses include challenge fields (`price`, `payTo`, `grant`, …) except where marked **no challenge**.

## 403 — grant and payment

| `X-Harbinger-Forbidden` / `forbidden` | Cause | Example body fragment | Client fix |
|---|---|---|---|
| `grant-required` | Missing grant, malformed token, failed tx/receipt, demo disabled, or hp1 without receipt | `"forbidden": "grant-required"` | Present valid hp2.1 (or legacy hp2); ensure tx succeeded and USDC reached `payTo` from discovery |
| `grant-stale` | hp2 / hp2.1 `ts` outside ±300 s | `"forbidden": "grant-stale"` | Sign again with current `unixSeconds` |
| `grant-bad-signature` | Signature not from a paying address for this tx/route | `"forbidden": "grant-bad-signature"` | Sign §5.2 message with payer key; check `route` matches request path |
| `grant-replayed` | Same `tx:signature` reused | `"forbidden": "grant-replayed"` | Mint fresh `ts` + signature for same tx |
| `grant-route-required` | hp2 check without request route (internal/tests) | `"forbidden": "grant-route-required"` | Server bug if seen on edge; clients always hit real routes |
| `grant-hp1-deprecated` | hp1 after sunset | `"forbidden": "grant-hp1-deprecated"` | Upgrade to hp2.1 |
| `insufficient-payment` | USDC to `payTo` below watch price | `"forbidden": "insufficient-payment"` | Pay at least `priceUsdc` |
| `grant-bound-to-other-watch` | Tx already bound to different watch | `"forbidden": "grant-bound-to-other-watch"` | Use a new tx or the bound watch id |
| `grant-expired` | Binding past `expiresAt` | `"forbidden": "grant-expired"` | Pay again; old tx cannot re-bind |
| `grant-exhausted` | `used >= quota` | `"forbidden": "grant-exhausted"` | Pay again or renew with remaining credit on new monitor |

Hooks rail may return `{ "forbidden": "<reason>" }` with the same reason strings for 403.

## 400 — watch and callback

| `error` | Cause | Client fix |
|---|---|---|
| `watch-required` | Grant without `X-Harbinger-Watch` | Send watch id from `GET /v1/watches` |
| `unknown-watch` | Unrecognized watch id | Pick a valid id |
| `watch-not-on-price-trigger` | Mail-only watch on stream/hooks | Use a finance watch with price legs |
| `callback-invalid` | Webhook URL not safe https | Use public https URL; see `lib/hook-delivery.ts` |

Webhook registration (`callback-invalid` body) may include `"reason": "https-required"`, `"host"`, `"private-ip"`, `"userinfo"`, `"metadata"`, or `"callback-invalid"`.

`POST /v1/rails/agentmail` with unknown `action` returns **400** `{ "error": "unknown action" }`.

## 404

| `error` | Cause | Client fix |
|---|---|---|
| `monitor-not-found` | Unknown monitor id, monitor for another grant/watch, or **no monitor opened yet** for this grant+watch | Open or resume correct monitor; on `GET /v1/hooks` pass `X-Harbinger-Monitor` or open first |

## 409

| `error` | Cause | Client fix |
|---|---|---|
| `monitor-pending-other-kind` | Stream vs hook monitor conflict | Finish or use same rail |
| `callback-locked` | Pending hook with different URL | Reuse registered callback |

## 401 — cron pump

| `error` | Cause | Client fix |
|---|---|---|
| `cron-unauthorized` | Wrong or missing `Authorization: Bearer` on notify pump | Operator-only; use `CRON_SECRET` |

## 503 — infrastructure / paused rails

| `error` | Challenge? | Cause | Client fix |
|---|---|---|---|
| `grant-store-unavailable` | No | No Redis in production | Retry later; publisher must configure Upstash |
| `paid-notify-paused` | **No** | Stream/hooks/agentmail paused | Do not pay; use free discovery paths |
| `quote-stale` / `quote-unavailable` | No | Cannot open monitor | Retry; no quota consumed |
| `cron-secret-missing` | N/A | Pump misconfigured | Operator-only |

## Example: grant-required challenge

```http
HTTP/2 403
X-Harbinger-Version: x403-HARBINGER/1.0
X-Harbinger-Forbidden: grant-required
X-Harbinger-Watch: w_btc_10_1h
X-Harbinger-Price: 0.22 USDC
Content-Type: application/vnd.x403.harbinger+json

{
  "protocol": "x403-HARBINGER/1.0",
  "status": 403,
  "forbidden": "grant-required",
  "watch": "w_btc_10_1h",
  "payTo": "0x…",
  "asset": "USDC",
  "network": "eip155:8453",
  "grant": { "scheme": "hp2", "preferred": "hp2.1", … }
}
```