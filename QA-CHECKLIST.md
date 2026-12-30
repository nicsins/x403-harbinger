# QA checklist — x403 v1.1

Two reviewers: check **every row** against **live** `https://www.x403-harbinger.com` (or current production host). Mark Pass/Fail and paste evidence (curl, header dump, line cite).

Automated assist (no spend):

```bash
npm install
npm run vectors:verify
npm run test:conformance    # fails if host unreachable unless CONFORMANCE_ALLOW_OFFLINE=1
npm run test:unit           # fully offline; optional HARBINGER_LIVE_RECEIPTS=1 for one live RPC receipt check
npm run typecheck
```

**CI (GitHub Actions `CI` workflow):** `vectors-verify`, `typecheck`, `unit` (124 tests, no skips), `conformance` (strict live, unpaid). Install uses committed `package-lock.json` via `npm ci`.

**Unit tests gated on live Base RPC (opt-in only):** `tests/live-receipt-live.test.ts` (excluded from `test:unit`; run with `HARBINGER_LIVE_RECEIPTS=1`). Default/`CI=true` uses fixture RPC in `tests/live-receipt.test.ts` only.

Example grants vs vectors: `tests/examples-grant.test.ts` (included in `test:unit`).

| # | Claim | How to verify |
|---|---|---|
| 1 | Discovery `protocol` is `x403-HARBINGER/1.0` | `curl -s $ORIGIN/.well-known/harbinger \| jq .protocol` |
| 2 | `payTo` present and EIP-55 | Same JSON `.payTo` |
| 3 | USDC `grant.usdc` = `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` | Discovery `.grant.usdc` |
| 4 | hp2 advert `scheme` = `hp2`, `maxSkewSeconds` = 300 | Discovery `.grant` |
| 5 | Stream unpaid → 403 `grant-required` | `curl -sI -H "X-Harbinger-Watch: w_btc_10_1h" $ORIGIN/v1/stream` |
| 6 | Challenge includes `price`, `payTo`, watch id header | Headers + body |
| 7 | No HTTP 402 on stream | Status not 402 |
| 8 | AgentMail notify paused | Discovery `.notify.agentmail.status` = `paused` |
| 8b | Challenge `X-Harbinger-Delivery` omits paused rails | Stream 403: no `agentmail` in header when discovery shows AgentMail `paused` |
| 9 | `GET /v1/tape` 200 without grant | `curl -sI $ORIGIN/v1/tape` |
|10 | hp2 message routes strip `/api` | Unit: `tests/hp2.test.ts` canonical route |
|11 | Signature vectors verify | `node test-vectors/verify.mjs` |
|12 | `grant-replayed` on duplicate hp2 header | Unit: `tests/hp2.test.ts` |
|13 | `grant-stale` beyond 300 s | Unit: `tests/hp2.test.ts` |
|14 | Fire consumes quota; no-move does not | Unit: `tests/trigger.test.ts` |
|15 | Advantage header matches watch catalog | Compare 403 `X-Harbinger-Advantage-Window` to `/v1/watches` |
|16 | Correlation not hard-coded 0.99 | Code review `lib/trigger.ts`; fire JSON when observed |
|17 | Webhook sig `sha256=` HMAC | `lib/hook-delivery.ts` + `lib/notify-run.ts` deliverOne |
|18 | EIP-191 hp2 matches `test-vectors/signatures.json` | `messageBytesHex` |
|19 | Production 503 without Redis (fail closed) | Code `grantStoreFromEnv`; do not disable prod Redis |
|20 | hp2.1: watch **in** signed message (`hp21Message`); legacy hp2 omits watch | `lib/grant.ts` |
|21 | Discovery citation still says HP-1 (known drift) | Discovery `.citation` — **follow-up**, not this PR |
|22 | Unused credit forfeited after expiry | Code `grant-store` never deletes binding |

## Sign-off

| Reviewer | Date | Pass/Fail | Notes |
|---|---|---|---|
| | | | |
| | | | |