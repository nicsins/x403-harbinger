/**
 * Test-only clock pin. The hp1 grant sunset (lib/grant.ts DEFAULT_HP1_SUNSET, 2026-11-04) has passed,
 * so suites that still exercise the hp1 binding/TTL/consume paths started failing on wall-clock time
 * alone. Pin HP1_SUNSET far in the future for tests unless a suite sets it itself. Suites that test the
 * sunset (tests/hp2.test.ts) clear it with withEnv and pass an explicit `now`, so they are unaffected.
 * Production behavior is unchanged: this file is only loaded by `npm test` / `npm run test:unit`.
 */
if (!process.env.HP1_SUNSET) process.env.HP1_SUNSET = "2099-01-01T00:00:00Z";
