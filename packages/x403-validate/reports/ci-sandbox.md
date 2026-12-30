# x403 validate report

| Field | Value |
| --- | --- |
| Tool | 0.1.0 |
| Spec | 1.1 |
| Mode | sandbox |
| Target | `sandbox://local` |
| Time | 2026-12-30T16:08:32.648Z |
| Content hash | `f2d1327c35f94176121b1aedd41c775c9bfe11478f9a6e57888408d8e6d4a3c3` |

## Summary

- MUST: 12 pass, 0 fail, 1 skip
- SHOULD: 1 pass, 0 fail, 0 skip

## Checks

| ID | § | Level | Status | Run | Reason |
| --- | --- | --- | --- | --- | --- |
| sandbox.expiry.no-move | §5.5 | MUST | pass | sandbox |  |
| sandbox.flow.challenge | §6 | MUST | pass | sandbox |  |
| sandbox.grant.replay | §5.4 | MUST | pass | sandbox |  |
| sandbox.grant.route-match | §5.2 | MUST | pass | sandbox | grant-bad-signature |
| sandbox.grant.stale | §5.4 | MUST | pass | sandbox | grant-stale |
| sandbox.grant.watch-binding | §5.5 | MUST | pass | sandbox | grant-bound-to-other-watch |
| sandbox.paid-path.note | §6 | SHOULD | pass | sandbox |  |
| sandbox.webhook.hmac | §10 | MUST | pass | sandbox |  |
| server.challenge.403-grant-required | §3 | MUST | n/a | live |  |
| server.citation | SPEC | SHOULD | n/a | live |  |
| server.discovery.payto-consistency | §4 | MUST | n/a | live |  |
| server.discovery.shape | §8 | MUST | n/a | live |  |
| server.headers.version | §7 | MUST | n/a | live |  |
| server.malformed-grant | §5 | MUST | n/a | live |  |
| server.network.asset | §4 | MUST | n/a | live |  |
| server.no-402 | §3 | MUST | n/a | live |  |
| static.hp21.pending | §5 (hp2.1) | MUST | skip | static |  |
| static.report.hash-stable | tooling | MUST | pass | static |  |
| static.spec.pin | meta | MUST | pass | static |  |
| static.vector.mixed-case-tx | §5.2 | MUST | pass | static |  |
| static.vector.patrol-strip-api | §5.2 | MUST | pass | static |  |
| static.vector.stream-basic | §5.3 | MUST | pass | static |  |