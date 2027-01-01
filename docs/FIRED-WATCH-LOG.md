# Fired-watch history log

An append-only history of fired catalog watches for backtesting.

## When a record is written

- **notify**: one record when a stream or hook monitor transitions from pending to fired, including evaluation by the cron pump. Pending, no-move, failed and repeated/idempotent transitions are not logged. `firedAt` is the same provider timestamp returned by the fired notification.
- **patrol**: one record for each fired watch in a fresh patrol sweep. Cached sweeps are not logged again. `firedAt` is the patrol's evaluation time. A watch that fires on several fresh sweeps produces several records.

Writes run in the background through Next.js `after()`. Each storage request times out after 2 seconds. A failed write is logged as a generic warning; the watch still fires. Writes are best-effort: a failed record is not retried.

## Schema

```json
{
  "seq": 1,
  "watchId": "w_btc_10_1h",
  "firedAt": "2027-01-01T10:00:00.000Z",
  "symbol": "BTC-USD",
  "sourceUrl": "https://query1.finance.yahoo.com/v8/finance/chart/BTC-USD?interval=1m&range=1d",
  "kind": "notify",
  "symbols": ["BTC-USD"]
}
```

| Field | Meaning |
| --- | --- |
| `seq` | Integer sequence number, starting at 1, in append order. |
| `watchId` | Catalog watch id from `lib/agency.ts`. |
| `firedAt` | ISO-8601 UTC timestamp with milliseconds and `Z`. |
| `symbol` | First matched catalog instrument, in watch-leg order. |
| `sourceUrl` | Public Yahoo Finance chart URL for `symbol`: 1-minute quotes for notify, 60-minute bars for patrol. |
| `kind` | `notify` or `patrol`. |
| `symbols` | All matched catalog symbols, for multi-leg watches. |

There is no other data. Wallet addresses, grants, monitor ids, callbacks, IPs, headers and user text are never copied into a record. Writes reject extra fields, and reads refuse malformed stored records. Test harnesses can correlate their own survey entries by `watchId`, `firedAt`, `symbol` and `seq`.

## Storage

Production uses the existing Upstash Redis database already used by the grant and monitor stores, configured by `KV_REST_API_URL` / `KV_REST_API_TOKEN` or `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`. Records are appended with `RPUSH` to one new list, `harbinger:fired:v1:production`. The list is created on the first fire; no migration is needed. The application has no update, expiry, trim or delete operation.

To protect the shared database, the log stops accepting new records at 50,000 entries (roughly 15–25 MB). Existing records remain readable. Firing continues if the limit is reached.

Production without Upstash does not record fires, unless `GRANT_STORE=memory` is explicitly set, matching the existing monitor store.

Preview and local environments use process-local memory by default, even when the shared KV variables are present, because those variables are configured for both production and preview. Memory is not durable and is not shared between serverless instances. The response reports `storage: "memory"` or `"upstash"`.

For durable preview history, set both `FIRED_LOG_PREVIEW_KV_REST_API_URL` and `FIRED_LOG_PREVIEW_KV_REST_API_TOKEN` on the preview environment to a separate Upstash database. The preview uses `harbinger:fired:v1:preview`. If the URL matches the shared database, the configuration is refused.

Set `FIRED_LOG_ENABLED=false` to disable both logging and the read endpoint. The default is enabled.

## Read endpoint

`GET /v1/fired` (also `/api/v1/fired`) is free and crew-only. It requires `Authorization: Bearer <FIRED_LOG_READ_TOKEN>`. Set `FIRED_LOG_READ_TOKEN` as a secret of at least 32 random characters. If it is missing or too short, reads return 503. A missing or incorrect token returns 403.

| Query | Meaning |
| --- | --- |
| `since` | Inclusive ISO-8601 UTC timestamp ending in `Z`. |
| `until` | Exclusive ISO-8601 UTC timestamp ending in `Z`. |
| `symbol` | Catalog symbol, case-insensitive. Matches any entry in `symbols`. |
| `watchId` | Exact watch id. |
| `kind` | `notify` or `patrol`. |
| `limit` | 1–200, default 50. |
| `cursor` | `nextCursor` from the previous page. |

Response:

```json
{ "records": [], "nextCursor": null, "storage": "upstash" }
```

Records are returned in append order. The first page captures a snapshot, and following pages reuse it, so concurrent appends do not change the current scan. Start a new scan without a cursor to include newer records. Each request scans at most 5,000 entries; a page can contain fewer than `limit` records, or none, while still returning a `nextCursor`. Keep the same filters and continue until `nextCursor` is null. Invalid queries return 400.

POST, PUT, PATCH and DELETE return 405. No existing paid route or price changes.

Records written by the preview-only `POST /v1/fired/selftest` also contain `test: true` and `settlement: "self-test"`. Normal records keep the original fields. See [MOCK-HARNESS.md](MOCK-HARNESS.md).
