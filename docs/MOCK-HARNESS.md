# Mock-user test harness

Crew-only. Preview and local by default. $0: no payments, no real grants.

## Test token

Send \`Authorization: Bearer <HARBINGER_TEST_TOKEN>\` on the normal routes: \`GET /v1/stream\`, \`GET|POST /v1/hooks\`, \`POST /v1/patrol\`, \`POST /v1/rails/agentmail\`.
Optional \`X-Harbinger-Test-User: <mock user>\` (lowercase letters, digits, \`_\`, \`-\`; max 32) isolates mock users from each other.

Rules:
- The token lives only in the \`HARBINGER_TEST_TOKEN\` secret env var, at least 32 characters. It is never logged or returned.
- It must differ from \`CRON_SECRET\` and \`FIRED_LOG_READ_TOKEN\`.
- Preview and local: active when set.
- Production: OFF unless \`HARBINGER_TEST_TOKEN_PROD_ENABLED=true\`, and then a future \`HARBINGER_TEST_TOKEN_EXPIRES_AT\` is required. Production enablement needs Nic's go.
- Revoke: set \`HARBINGER_TEST_TOKEN_REVOKED=true\`, or remove the env var, and redeploy. Any revoke value other than empty, false or 0 (trimmed, case-insensitive) revokes the token. An inactive token behaves exactly like a wrong bearer.
- Rate limit: 120 requests per minute. Preview uses a per-instance counter; production uses the existing Upstash database and fails closed if it is unavailable.
- A wrong bearer is ignored and the normal grant gate answers.

Self-test behavior:
- The authenticated self-test identity goes directly to the grant gate, independently of the demo grant: no payment check, no grant binding, no quota consumption, no payout.
- Outside production, self-test monitors are kept in memory and are never written to the shared Upstash database.
- The production cron pump skips self-test and test-labeled monitors and their deliveries.
- Every self-test fire, including patrol, and every SSE self-test event is labeled test: true and settlement: self-test.
- Responses carry \`test: true\`, \`settlement: "self-test"\`, and \`X-Harbinger-Test: self-test\`.
- Monitors are keyed \`selftest:<mock user>\`.
- Hook deliveries for self-test monitors are skipped by the cron pump, so nothing is sent to real people.
- AgentMail send stays paused.

## Preview fired-log self-test

`POST /v1/fired/selftest` with `Authorization: Bearer <HARBINGER_TEST_TOKEN>` is available only when `VERCEL_ENV=preview`. Every other environment returns 404, even if the crew test token is enabled in production.

The endpoint opens and polls a monitor through the normal stream path using synthetic BTC quotes (100, then 115). The monitor exists only in a request-local memory store, and no callback is registered or sent. The fired record is stored with `test: true` and `settlement: "self-test"` in the preview's shared memory log. The same invocation reads it back through the read function used by `GET /v1/fired` and returns the written record and the read-back. That memory log is per instance and is lost when the instance stops.

## Hook request size

`POST /v1/hooks` accepts at most 16 KiB (16,384 bytes). A larger body returns 413 before the JSON is parsed or a monitor is created. This applies to both declared `Content-Length` and chunked bodies.

## Harness

\`\`\`bash
HARBINGER_TEST_TOKEN=<secret> node --import tsx scripts/mock-harness/run.ts \
  --survey /workspace/harbinger-tests/survey.jsonl \
  --fired-out /workspace/harbinger-tests/fired-log-export.json
\`\`\`

It calls the route handlers in-process with fixture quotes, refuses production semantics, and appends one JSON line per scenario to the survey: \`scenario\`, \`category\`, \`user\`, \`request\`, \`expected\`, \`actual\`, \`latencyMs\`, \`pass\`, and \`firedSeqs\` linking to \`seq\` in the fired-watch log.

Categories: token, replay, malformed, oversized, unicode, injection, tz-dst, clock-skew, source-outage, slow-source, delisted-renamed, halted, weekend-holiday, empty-data, concurrency, rate-flood, notify-fire, patrol, simulation.

Simulation feeds synthetic series (gaps, flash crash, slow drift, news spike, join legs, threshold edges) through the stream path and compares the API fire step, the pure trigger decision, and the fired-watch log.
