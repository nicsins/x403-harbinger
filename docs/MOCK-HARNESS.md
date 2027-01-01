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
- Revoke: set \`HARBINGER_TEST_TOKEN_REVOKED=true\`, or remove the env var, and redeploy.
- Rate limit: 120 requests per minute. Preview uses a per-instance counter; production uses the existing Upstash database and fails closed if it is unavailable.
- A wrong bearer is ignored and the normal grant gate answers.

Self-test behavior:
- Treated like the demo grant: no payment check, no grant binding, no quota consumption, no payout.
- Responses carry \`test: true\`, \`settlement: "self-test"\`, and \`X-Harbinger-Test: self-test\`.
- Monitors are keyed \`selftest:<mock user>\`.
- Hook deliveries for self-test monitors are skipped by the cron pump, so nothing is sent to real people.
- AgentMail send stays paused.

## Harness

\`\`\`bash
HARBINGER_TEST_TOKEN=<secret> node --import tsx scripts/mock-harness/run.ts \
  --survey /workspace/harbinger-tests/survey.jsonl \
  --fired-out /workspace/harbinger-tests/fired-log-export.json
\`\`\`

It calls the route handlers in-process with fixture quotes, refuses production semantics, and appends one JSON line per scenario to the survey: \`scenario\`, \`category\`, \`user\`, \`request\`, \`expected\`, \`actual\`, \`latencyMs\`, \`pass\`, and \`firedSeqs\` linking to \`seq\` in the fired-watch log.

Categories: token, replay, malformed, oversized, unicode, injection, tz-dst, clock-skew, source-outage, slow-source, delisted-renamed, halted, weekend-holiday, empty-data, concurrency, rate-flood, notify-fire, patrol, simulation.

Simulation feeds synthetic series (gaps, flash crash, slow drift, news spike, join legs, threshold edges) through the stream path and compares the API fire step, the pure trigger decision, and the fired-watch log.
