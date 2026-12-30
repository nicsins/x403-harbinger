# Harbinger

**Designation:** `x403-HARBINGER/1.0`  
**Document:** `X403-HP-1`  
**URN:** `urn:x403:harbinger:1.0`  
**Status:** HTTP 403 Forbidden until grant  
**Live edge:** https://x403-harbinger.vercel.app · https://www.x403-harbinger.com

Harbinger is an HTTP-native protocol that lets one agent charge another for a notification when a named event — or a correlated set of events — occurs.

Unpaid callers receive **403 Forbidden**. Present `X-Harbinger-Grant`. The edge settles and pushes.

This is not pay-for-a-resource. It is grant-required notify. It is not x402.

## Spec

- [SPEC.md](./SPEC.md) — X403-HP-2, document revision **1.1** (live wire: `x403-HARBINGER/1.0`)
- [docs/IMPLEMENTER-GUIDE.md](./docs/IMPLEMENTER-GUIDE.md) — paid watch walkthrough (curl, TypeScript, Python)
- [docs/ERRORS.md](./docs/ERRORS.md) — 403/400/503 reason catalog
- [QA-CHECKLIST.md](./QA-CHECKLIST.md) — human QA sign-off
- [test-vectors/](./test-vectors/) — hp2 EIP-191 vectors + verifier
- [spec/harbinger-1.0.json](./spec/harbinger-1.0.json) — machine document
- Live: `/.well-known/harbinger`

## Wire format

```
GET /v1/stream
X-Harbinger-Watch: w_btc_10_1h

HTTP/1.1 403 Forbidden
X-Harbinger-Version: x403-HARBINGER/1.0
X-Harbinger-Forbidden: grant-required
X-Harbinger-Price: 0.22 USDC
X-Harbinger-Advantage-Window: 2400
```

The advantage header value is the catalog `advantageMs` as a plain number (milliseconds, no unit suffix on the wire).

Retry with:

```
X-Harbinger-Grant: hp1.<payload>
```

Demo grant `hp1.demo` is not advertised. Production rejects it; preview/dev only with `ALLOW_DEMO_GRANT=1`.

## Agency

The agency is a persistent catalog of notification watches a swarm can patrol.

Finance is live: 29 instruments (crypto, G10 FX, equities), 14 named watches, 10 rolling pairs. A watch is a percent-move join over a window — for example bitcoin ±10% in one hour. Scouts pull 7-day hour bars. The joiner scores AND/OR legs. The archivist reports 7-day hit rates. Herald still answers 403 until hp1.

Discovery is public. Live patrol is grant-required.

The public desk (`/desk`, `GET /v1/tape`) publishes last prints for hot coins, G10 FX, and Tesla with no grant. SpaceX, xAI, and X are private — last-reported marks, not live quotes. Correlation watches still 403 until hp1.

```
GET /v1/tape
GET /v1/agency
POST /v1/patrol
X-Harbinger-Grant: hp2.1.<BaseTxHash>.<unixSeconds>.<eip191Signature>  (legacy hp2 still accepted; see SPEC)
```

News, elections, advertising, and sentiment are reserved lanes. Correlation scores are estimates, not investment advice.

Adjacent swarm-prediction work such as MiroFish is inspiration only. Harbinger sells the join, not a forecast.

## Discovery

| Path | Role |
|---|---|
| `/.well-known/harbinger` | Canonical machine document |
| `/.well-known/x403.json` | Alias that Links to canonical |
| `/v1/index` | Listed services |
| `/v1/watches` | Named watches |
| `/v1/catalog/cards` | Public event cards (price, triggers, disclaimer). No key. |
| `/v1/agency` | Persistent instrument + watch catalog |
| `/v1/tape` | Free last prints — no grant |
| `/v1/patrol` | Live sweep — 403 until grant |
| `/v1/stream` | Notify desk — poll until a real post-start move, or `no-move` |
| `/v1/hooks` | Webhook registration. Delivery is the cron pump, only on fire |
| `/v1/rails/agentmail` | Durable mail rail. Not the protocol. |
| `/desk` | Human free tape, briefs, live news |
| `/agency` | Human paid watch book |
| `/llms.txt` | Agent-readable site card |

Publishers serve `/.well-known/harbinger` as `application/vnd.x403.harbinger+json`.

## Settlement

- Asset: USDC
- Network: Base (`eip155:8453`)
- payTo: `0xc22f9CAEBAc37fE72D5142f35f21f6696Ea9Ef69`

### Grant binding (PROPOSED policy, see `lib/grant.ts` `GRANT_POLICY`)

`hp1.<BaseTxHash>` is checked against the watch named in `X-Harbinger-Watch`:

- Grant present but watch missing or unknown: **400**. No grant at all: **403** challenge, unchanged.
- USDC `Transfer` logs to payTo in that tx are summed and must be at least the watch's `priceUsdc`.
- The tx is bound to the first watch it is redeemed on. Other watches get **403** `grant-bound-to-other-watch`.
- per-ping: `floor(paid / price)` pings (max 10), TTL `max(24h, watch window) + 5m` grace. session: same TTL, max **288 consumed uses** (fires on stream/hooks; each patrol call counts).
- Spent or expired gets **403** `grant-exhausted` / `grant-expired`. Records are kept, so a tx can never be re-bound.
- **Real-move ping:** `GET /v1/stream` and `POST /v1/hooks` bind the grant with `consume:false`, store a live Yahoo quote baseline, and wait. A leg counts only when a later quote (1-minute `regularMarketPrice` / `regularMarketTime`, not the patrol's 60-minute bars) crosses that leg's direction and threshold. `all` / `any` are the watch-book rules. `firedAt` is that quote's timestamp. Correlation is Pearson over aligned returns in the window (null below 8 returns; null for a one-leg watch). There is no hard-coded `0.99`.
- **no-move (Nic, 10 Oct 2026):** if the window ends without a match, the response is `status: "no-move"`, `firedAt: null`, and the grant is not consumed. There is no refund transaction.
- A grant unit is consumed when a ping fires, on each successful `POST /v1/patrol`, or under session billing as above. Hook registration does not spend. Delivery retries do not spend again.
- **AgentMail `send` stays paused** (503 `paid-notify-paused` before any grant check). Mail-sourced watches are not on this price trigger.
- The hook pump is `GET /api/cron/notify-pump` (Vercel Cron uses GET; `POST` is also accepted). Schedule in `vercel.json`, default once daily 12:00 UTC. Fail-closed until `CRON_SECRET` is set (`Authorization: Bearer`). Callbacks must be public https.
- Storage: Upstash Redis REST (`KV_REST_API_URL`/`KV_REST_API_TOKEN` or `UPSTASH_REDIS_REST_URL`/`UPSTASH_REDIS_REST_TOKEN`).
  Dev and preview fall back to in-memory. Production with no store answers tx grants with **503** (fail closed)
  unless `GRANT_STORE=memory` is set on purpose (per-instance only, so replay is possible across instances).

## AgentMail

A delivery adapter. Not auth. Not a grant. Not x402. SSE is the hot path.

## Citation

nicsins, "Harbinger: Agent Grant and Notification Protocol", X403-HP-1, x403-HARBINGER/1.0, September 2026.

## License

This repository uses a split license. See [NOTICE](./NOTICE), [LICENSE](./LICENSE),
and [LICENSE-SERVICE](./LICENSE-SERVICE). **Trademarks:** [TRADEMARKS.md](./TRADEMARKS.md).

| Paths | License |
| --- | --- |
| `SPEC.md`, `spec/`, `docs/`, `examples/`, `test-vectors/`, `QA-CHECKLIST.md` | [MIT](./LICENSE) |
| `app/`, `lib/`, `scripts/`, `tests/`, `public/`, root deploy config, `packages/x403-validate/` | [LICENSE-SERVICE](./LICENSE-SERVICE) (all rights reserved) |
| Any path not listed in [LICENSE](./LICENSE) | Defaults to [LICENSE-SERVICE](./LICENSE-SERVICE) |

**Harbinger** and **x403** are names of the co-owners (nicsins, kwizzlesurp and
Grokzilla). You may describe compatibility with x403; do not imply endorsement or
affiliation without written consent (see [TRADEMARKS.md](./TRADEMARKS.md)).
