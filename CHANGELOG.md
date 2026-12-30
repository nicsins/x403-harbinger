# Changelog

## [1.1.0] — 2026-12-30

### Release and security

- Tagged [v1.1](https://github.com/nicsins/x403-harbinger/releases/tag/v1.1).
  hp2.1 is the preferred signed grant; hp2 remains accepted during the transition.
- Added the x403-validate conformance engine (preview): 67 of 71 MUST rules
  covered and 4 exempt.
- Deployed security fixes for signature canonicalization, replay protection,
  the crawl gate and expired grants. Thanks to Frankie for the security review
  and to Kiln for deploying the fixes (#31).
- Linked the [Agentic Commerce Deep Dive](https://nicsins.github.io/agentic-commerce-deep-dive/).

### Licensing

From **v1.1** onward:

- Hosted **service code** (Next.js app, `lib/`, operational `scripts/`, service
  tests, and related deploy configuration) is under **LICENSE-SERVICE** (all
  rights reserved; co-owned by nicsins, kwizzlesurp and Grokzilla).
- The **x403-validate** conformance engine (`packages/x403-validate/` when
  present) is under **LICENSE-SERVICE**.
- The **specification**, **docs**, **examples**, **test vectors**, and
  **client SDK examples** remain under **MIT** (see `LICENSE` path list).

Prior releases that were published under MIT remain MIT; this split applies
**going forward only** and does not retroactively relicense earlier MIT
releases.

See `NOTICE`, `TRADEMARKS.md`, and the License section in `README.md`.