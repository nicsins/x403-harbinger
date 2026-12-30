# Harbinger: Agent Grant and Notification Protocol

- Designation: x403-HARBINGER
- Version: 1.1 (document; wire version unchanged)
- Document: X403-HP-2
- Wire protocol: x403-HARBINGER/1.0
- URN: urn:x403:harbinger:1.0
- Media type: application/vnd.x403.harbinger+json
- Well-known: /.well-known/harbinger
- Status code: 403 Forbidden
- Category: Informational
- Published: 2026-09-02
- Spec revision: 2026-12-30 (v1.1 QA release)
- Editors: nicsins

## Abstract

Harbinger is an HTTP-native protocol that lets one agent charge another for a notification when a named event — or a correlated set of events — occurs. Unpaid callers receive **403 Forbidden** until they present a valid **hp2** grant tied to a settled USDC payment. After settlement the edge opens a **monitor**; the subscriber **polls** (or registers a webhook) until the watch **fires** (200/202 + receipt) or ends as **no-move** (no grant consumption).

Harbinger is not HTTP 402 pay-for-resource. It is **grant-required notify**: public discovery, priced watches, prepaid credit per transaction.

The key words **MUST**, **MUST NOT**, **REQUIRED**, **SHALL**, **SHALL NOT**, **SHOULD**, **SHOULD NOT**, **RECOMMENDED**, **MAY**, and **OPTIONAL** in this document are to be interpreted as described in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119).

## 1. Introduction

Agents crawl and trade; Harbinger wires **paid wake-up** when independent prints line up inside a watch window. The flow is: **403 challenge → USDC settlement → EIP-191 signed grant → monitor → poll → fire or no-move → receipt**.

Implementations **MUST** emit `X-Harbinger-Version: x403-HARBINGER/1.0` on Harbinger responses.

## 2. Terminology

| Term | Meaning |
|---|---|
| Publisher | Operator of the edge and watch book. |
| Subscriber | Agent that pays, signs grants, and receives pings. |
| Grant | Credential in `X-Harbinger-Grant`. Production form is **hp2** (X403-HP-2). |
| Watch | Named conditions, time window, price, and delivery rails. |
| Monitor | Durable pending session from first successful open until fire or no-move. |
| Advantage window | Catalog metadata (`advantageMs`) describing estimated lead time for the watch thesis — **not** measured per fire in v1.0. |
| Correlation | Pearson coefficient computed at fire/no-move from post-start samples (see §9). |
| Crawler | Agent indexing `/.well-known/harbinger` and listed public paths. |
| Rail | Optional delivery adapter (`sse`, `webhook`, `agentmail`). |
| payTo | Treasury address in discovery; subscriber **MUST** match transfers to this address. |
| Payer | `from` address on the USDC `Transfer` log to `payTo` that meets price (not necessarily `tx.from` for smart-wallet bundles). |

## 3. Status-code binding

Harbinger binds to **HTTP 403** for missing or invalid grants on notify paths. The server understood the request and refuses until a valid grant is attached.

- **401** is authentication (out of scope).
- **402** **MUST NOT** be used on Harbinger endpoints.
- **400** is used for well-formed grants with missing/unknown **watch** ids on watch-bound routes.
- **503** is used when the grant/monitor store is unavailable (fail closed) or when a paid rail is paused.

## 4. Money and asset

| Field | Live value |
|---|---|
| Chain | Base (`eip155:8453`) |
| Asset | USDC |
| USDC contract | `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` |
| Decimals | 6 |
| Units on wire | Atomic units (integer, 1 USDC = 1_000_000) |
| payTo | **MUST** match `payTo` in `/.well-known/harbinger` (from env `TREASURY_ADDRESS` on the publisher) |

Subscribers **MUST** compare `payTo` in every 403 challenge and in discovery before sending USDC. Paying a different address does not produce a valid grant.

For **verification only**, the server also credits USDC sent to configured **legacy** treasury addresses (historical receipts before a treasury migration). New payments **MUST** use current discovery `payTo`.

## 5. Grants (X403-HP-2)

New integrations **MUST** use **hp2.1** (watch id in the signed message). **hp2** remains accepted during a transition window (see §5.8).

### 5.1 Form

**Production (hp2.1):**

```
hp2.1.<txHash>.<unixSeconds>.<eip191Signature>
```

**Legacy transition (hp2):**

```
hp2.<txHash>.<unixSeconds>.<eip191Signature>
```

- `txHash`: 32-byte hex (any case; normalized lowercase in the signed message).
- `unixSeconds`: signing time; skew window **300 s** (±5 minutes).
- `signature`: `0x`-prefixed hex. **EOA** `personal_sign` is 65 bytes; **ERC-1271** / **ERC-6492** wallet signatures may be longer (wire form allows up to **4096** bytes). The prefix is **RECOMMENDED** (optional on the wire).

### 5.2 Signed message — hp2.1 (UTF-8)

The signer **MUST** `personal_sign` exactly this string (LF newlines, no trailing newline after `ts`):

```
X403-HP-2.1 grant
tx: <txHash lowercase>
route: <canonical path, no /api prefix>
watch: <X-Harbinger-Watch id>
ts: <unixSeconds>
```

`route` **MUST** be the pathname of the HTTP request being authorized, with any leading `/api` stripped (`/api/v1/stream` → `/v1/stream`). `watch` **MUST** match the `X-Harbinger-Watch` header on the same request.

### 5.2.1 Signed message — hp2 legacy (UTF-8)

```
X403-HP-2 grant
tx: <txHash lowercase>
route: <canonical path, no /api prefix>
ts: <unixSeconds>
```

hp2 does **not** include `watch` in the signature. Servers **MUST NOT** allow a bound tx grant to be presented on a different watch. An unbound hp2 grant **MAY** bind on first redemption (first-watch semantics); integrators **SHOULD** migrate to hp2.1 to prevent pre-bind watch hijack.

**Watch id is not part of the signed message.** Binding happens at redemption time via server-side state (§5.5). **Watch precedence** (first value wins in each chain):

| Route | Resolution order |
|---|---|
| `GET /v1/stream` | `X-Harbinger-Watch` header, else `?watch=` query |
| `POST /v1/hooks` | JSON `watchId` if string, else `X-Harbinger-Watch` header (no `?watch=` on this route) |
| `POST /v1/patrol` | `X-Harbinger-Watch` header, else default `w_btc_10_1h` |

If header and query/body disagree, the first entry in the chain above is authoritative. Servers **MUST NOT** allow a bound tx grant on a different watch after first redemption. Pre-bind watch hijack remains a known limitation for unbound hp2 grants; migrate to hp2.1 (`QA-CHECKLIST.md`).

### 5.3 EIP-191 canonicalization (hp2 / hp2.1)

Let `M` be the UTF-8 bytes of the message in §5.2. The hash signed by `personal_sign` is:

```
keccak256( 0x19 ‖ ASCII("Ethereum Signed Message:\n") ‖ decimalString(len(M)) ‖ M )
```

There is **no** extra NUL or newline beyond what appears inside `M`. Test vectors in `test-vectors/signatures.json` include `messageBytesHex` for the full prefixed payload.

The signer **MUST** be a **payer** from §2: an address whose USDC transfers to `payTo` in `txHash` sum to at least the watch `priceUsdc`. The server verifies **EOA**, **ERC-1271**, and **ERC-6492** signatures via the chain RPC.

EOA signatures on the wire **MUST** be **canonical**: recovery id `v ∈ {27, 28}` and **EIP-2 low-`s`** (`s ≤ n/2` for secp256k1). Servers **MUST** reject non-canonical encodings (including high-`s` and `v ∈ {0, 1}`) before verification (`grant-bad-signature`).

### 5.4 hp2 / hp2.1 request gates

For each **new** hp2 or hp2.1 header the server:

1. **MUST** reject timestamps outside ±300 s (`grant-stale`).
2. **MUST** verify the signature over `route` (`grant-bad-signature`).
3. **MUST** accept each signed header only once (`grant-replayed`; nonce TTL **600 s**, twice the skew window). Replay protection **MUST** key on the **signed content** (`scheme`, `txHash`, `route`, `watch` for hp2.1, `ts`) — never on signature bytes (even canonicalized). Servers **MUST** claim the content nonce only after a successful signature check; failed signatures **MUST NOT** consume the nonce.
4. **MUST** require `route` on watch-bound checks (`grant-route-required`).

**Polling:** While credit remains, **each poll** (and each open that presents hp2) **MUST** use a **fresh** `unixSeconds` and a **new** signature over the **same** `txHash` and **same** `route`. Reusing a prior signed header returns `grant-replayed`.

### 5.5 Prepaid credit (not per-fire billing)

A settled tx is **prepaid credit** on the **first** watch id presented with a successful redemption:

| Mode | Quota | TTL from first redemption |
|---|---|---|
| `per-ping` | `min(floor(paidAtomic / priceAtomic), 10)` | `max(24h, watch window) + 5m` grace |
| `session` | `288` consumed uses (fair-use cap) | `max(24h, watch window) + 5m` grace |

- **Fire** on stream or hooks consumes **one** unit of quota inside the monitor store's atomic **fire** transition. Pending polls and opens do not consume.
- **`POST /v1/patrol`** consumes **one** unit on each successful call (`consume: true`). When `X-Harbinger-Watch` is omitted, patrol defaults to `w_btc_10_1h`. Sign hp2 with `route: /v1/patrol`.
- **No-move** at window end **MUST NOT** increment `used`.
- Open monitors **MAY** extend `expiresAt` through `deadlineAt + 5m` so the final poll can complete.
- After expiry or exhaustion, the binding record **is retained** so the tx **MUST NOT** be re-bound to another watch. **Unused credit is not refunded on-chain** — it is forfeited when the binding expires or is exhausted.

### 5.6 hp1 (deprecated)

`hp1.<txHash>` (unsigned bearer hash) is accepted only until `HP1_SUNSET` (default `2026-11-04T00:00:00Z`), then `grant-hp1-deprecated`. New integrations **MUST** use hp2.1 (hp2 accepted during transition per §5.8).

Demo token `hp1.demo` is disabled on production unless `ALLOW_DEMO_GRANT=1`. It is not part of this specification.

### 5.7 Replay and binding store

| Store | Keys | Semantics |
|---|---|---|
| Grant binding | `harbinger:grant:<txHash>` | JSON: `watchId`, `quota`, `used`, `expiresAt`, `paidAtomic`. Written on first redemption; **never deleted**. |
| hp2 nonce | `harbinger:hp2nonce:<key>` | `SET NX` with TTL **600 s** for single-use headers; `<key>` is `content:` + keccak256 of signed header content fields (`scheme`, `txHash`, `route`, `watch` for hp2.1, `ts`) — see §5.4. |
| Crawl tx seen | `harbinger:crawltx:<txHash>` | **Optional** write-only telemetry after a verified crawl; **MUST NOT** short-circuit or gate `isValidGrant` / `checkGrant` (crawl auth is signature + content nonce every request). |
| hp2 legacy metric | `harbinger:metrics:hp2_legacy_uses` | `INCR` on each legacy hp2 redemption (telemetry for retirement). |
| Monitor | `harbinger:mon:*` | Pending monitors and hook outbox. |

**Production:** When `KV_REST_API_URL` + `KV_REST_API_TOKEN` (or Upstash equivalents) are set, redemption and fire **MUST** use a single Lua `EVAL` per transition (atomic across instances). **Without** that store, production **MUST** return **503** `grant-store-unavailable` unless `GRANT_STORE=memory` is explicitly set (non-atomic; not safe at scale).

**Race handling:** Concurrent polls that fire the same monitor **MUST** consume at most one quota unit; terminal states are idempotent.

### 5.8 hp2 → hp2.1 transition

| Rule | Behavior |
|---|---|
| hp2.1 | **MUST** verify `watch` in the signed message matches `X-Harbinger-Watch`. |
| hp2 (legacy) | **MUST** still verify route + payer signature. **MUST** reject if binding exists for another watch. **MAY** bind on first redemption when unbound. |
| Telemetry | Each legacy hp2 acceptance **SHOULD** increment `harbinger:metrics:hp2_legacy_uses` and emit a structured log (`harbinger.grant.hp2_legacy`) without full signatures or secrets. |
| Retirement | When legacy use reaches zero for a sustained window, hp2 **MAY** be deprecated in a future spec revision. |

**Discovery (`grant` in `/.well-known/harbinger` and 403 challenges):** `grant.scheme` **MUST** remain `hp2` for backward compatibility. Servers **MUST** add (not replace) `grant.schemes`, `grant.preferred` (`hp2.1`), `grant.hp21` (form + signature template), and `grant.transition.hp2` (deprecation note **without** a sunset date until announced).

Wire protocol version `x403-HARBINGER/1.0` is **unchanged**: hp2.1 is a grant-string extension under document **X403-HP-2**, not a new HTTP version.

```mermaid
stateDiagram-v2
  [*] --> Unpaid: GET notify path
  Unpaid --> Challenged: no/invalid grant
  Challenged --> Unpaid: retry without grant
  Challenged --> Bound: hp2 ok + redeem consume:false
  Bound --> Pending: monitor opened
  Pending --> Pending: poll fresh hp2
  Pending --> Fired: threshold move
  Pending --> NoMove: deadline passed
  Fired --> [*]: receipt consumed:true
  NoMove --> [*]: consumed:false
```

## 6. Handshake and polling

1. Subscriber `GET /v1/stream` with `X-Harbinger-Watch`.
2. Edge returns **403** `grant-required` with price, `payTo`, asset, and grant advert.
3. Subscriber settles USDC on Base, builds hp2 for route `/v1/stream`.
4. Subscriber retries with `X-Harbinger-Grant` (+ fresh signature each time).
5. Edge returns **`202`** `pending` (JSON) with `X-Harbinger-Monitor` and `pollAfter` (30 s suggested). With `Accept: text/event-stream`, the response is **`200`** and one SSE event (`pending`, `ping`, or terminal), then the connection closes.
6. Subscriber polls with `X-Harbinger-Monitor`, same watch, same tx, **new** hp2 header each poll.
7. Outcome: **`200`** `fired` (one receipt, `consumed: true`) or **`200`** `no-move` (`firedAt: null`, `consumed: false`) for JSON clients.

Long-lived SSE sockets **MUST NOT** be held for the watch window; SSE emits **one** event (`pending`, `ping`, or `no-move`) and closes.

### 6.1 Renew

`X-Harbinger-Renew: 1` requests a **new** monitor after a terminal result when quota remains. If quota is exhausted, the server returns `grant-exhausted`. Renew does not bypass hp2 freshness rules.

```mermaid
sequenceDiagram
  participant C as Client
  participant E as Edge
  C->>E: GET /v1/stream (watch, no grant)
  E-->>C: 403 grant-required + payTo
  C->>E: GET /v1/stream (watch, hp2 t1)
  E-->>C: 202 pending + monitor id
  loop each poll
    C->>E: GET /v1/stream (monitor, hp2 tN)
    E-->>C: 202 pending or 200 fired/no-move
  end
```

## 7. Headers

| Header | Direction | Required | Meaning |
|---|---|---|---|
| `X-Harbinger-Version` | Response | MUST | `x403-HARBINGER/1.0` |
| `X-Harbinger-Forbidden` | Response | On 403 | Machine reason (e.g. `grant-required`) |
| `X-Harbinger-Grant` | Request | When paid | hp2 grant string |
| `X-Harbinger-Watch` | Request | Watch-bound | Watch id from `/v1/watches` |
| `?watch=` | Request | Alternate | Same as `X-Harbinger-Watch` on `GET /v1/stream` only |
| `watchId` (JSON) | Request | Hooks POST | On `POST /v1/hooks`, string `watchId` beats `X-Harbinger-Watch` |
| `X-Harbinger-Monitor` | Both | Poll/resume | Monitor id from open response |
| `X-Harbinger-Renew` | Request | Optional | `1` to open a new monitor after terminal |
| `X-Harbinger-Receipt` | Response | On fire | Receipt token |
| `X-Harbinger-Event` | Response | Challenge/info | Human-readable event expression |
| `X-Harbinger-Correlation` | Response | On fire/no-move | Pearson value or `n/a` |
| `X-Harbinger-Advantage-Window` | Response | Challenge/fire | Catalog `advantageMs` as string |
| `X-Harbinger-Price` | Response | Challenge | e.g. `0.22 USDC` |
| `X-Harbinger-Delivery` | Response | Challenge/fire | Comma-separated **live** rails on this edge (omit paused rails, e.g. AgentMail when `notify.agentmail.status` is `paused`) |
| `X-Harbinger-Crawl` | Request | Crawl mode | `1` for grant-gated crawl reads |
| `X-Harbinger-Signature` | Response (webhook) | On POST | `sha256=<hmac-hex>` body MAC |

CORS (`lib/protocol.ts` `corsHeaders()`): `access-control-allow-origin: *`; `access-control-expose-headers` lists exactly the `X-Harbinger-*` names in this table (`Object.values(H)`); `access-control-allow-headers` is that set plus `content-type`. No other Harbinger header names are exposed to browsers.

## 8. Discovery

Publishers **MUST** serve `/.well-known/harbinger` as `application/vnd.x403.harbinger+json`. Alias `/.well-known/x403.json` **MUST** `Link` to canonical.

Public without grant: `GET /v1/agency`, `GET /v1/tape`, `GET /v1/watches`, `GET /v1/index`, `GET /v1/catalog/cards`. Grant-required: `GET /v1/stream`, `POST /v1/patrol`, `POST /v1/hooks` (when live), AgentMail send when live.

**AgentMail delivery** is **paused** on the live edge (`paid-notify-paused` for that rail). Discovery `notify.agentmail` reflects paused status.

## 9. Notify semantics

After grant validation (`consume: false`), the edge records a **baseline** quote per price leg, then evaluates **post-start** moves vs thresholds using Yahoo chart 1-minute quotes (not hourly patrol bars).

| Outcome | Grant `used` | Webhook POST |
|---|---|---|
| `fired` | +1 | Yes (if registered) |
| `no-move` | unchanged | No |
| `pending` | unchanged | No |

### 9.1 Correlation

For watches with two or more price legs, correlation is the mean pairwise **Pearson** on aligned returns from baseline through samples. Fewer than eight returns → `null` / header `n/a`. Single-leg watches → `n/a`. Correlation **MUST NOT** be a hard-coded placeholder.

### 9.2 Advantage window

`X-Harbinger-Advantage-Window` and response `advantageMs` come from the **watch catalog** (`advantageMs` per watch in the agency book). They are **editorial estimates**, not measured at fire time from market data in v1.0.

## 10. Webhooks

`POST /v1/hooks` registers an `https` callback (validated against SSRF). On fire, the cron hook pump `POST`s the fired JSON once (publisher schedule; default deployment: once daily at **12:00 UTC** via `vercel.json`, unless changed). Subscribers **SHOULD** poll `GET /v1/hooks` rather than rely on delivery latency. Delivery uses:

| Header | Value |
|---|---|
| `Content-Type` | `application/vnd.x403.harbinger+json` |
| `X-Harbinger-Signature` | `sha256=` + HMAC-SHA256(hex) of raw body |
| `X-Harbinger-Delivery-Id` | Monitor id |
| `X-Harbinger-Version` | `x403-HARBINGER/1.0` |

**Algorithm:** HMAC-SHA256 with the per-registration `hookSecret` (64 hex chars returned at register). This is **not** EIP-191. Compare using constant-time equality. Retries **MUST NOT** double-charge quota.

## 11. Crawlers

With `X-Harbinger-Crawl: 1` and a valid crawl grant, agents **MAY** read listed grant-gated catalog paths. Price in discovery is **public**; publishers **SHOULD NOT** rely on rate-limited 403s to hide pricing.

## 12. Security considerations

- Grants are bearer credentials; TLS only; never in query strings.
- Correlate scores are estimates, not investment advice.
- Subscribers **MUST** verify `payTo` and USDC contract before paying.
- Mailbox vendor API keys are **not** Harbinger grants.

## 13. IANA considerations

Well-known URI `harbinger` and media type `application/vnd.x403.harbinger+json` are used as specified pending registration.

## Changelog (v1.1 vs HP-2 draft in repo)

| Area | Change |
|---|---|
| Polling vs §6 | Documented fresh hp2 per poll; single-use signature nonces (600 s). |
| Billing | Replaced "fee only when fires" with prepaid quota, caps, TTL, no-move behavior, forfeiture. |
| HP-1 | Removed normative HP-1/demo content from spec; hp1 deprecation window only. |
| Money | Named USDC contract, decimals, atomic units, payTo matching rule. |
| Store | Documented Redis keys, TTLs, Lua atomicity, 503 fail-closed. |
| Webhooks | Named HMAC-SHA256 `sha256=` format (separate from EIP-191 hp2). |
| Advantage | Clarified catalog constant vs measured correlation. |
| AgentMail | Marked delivery paused on live edge. |
| Rate-limit | Removed "hide price via 403 rate limits" claim. |
| Headers | Full table including Monitor, Renew, Signature. |
| Diagrams | Added grant/monitor state and poll sequence. |

## Citation

nicsins, "Harbinger: Agent Grant and Notification Protocol", X403-HP-2, x403-HARBINGER/1.0, document revision 1.1, December 2026.