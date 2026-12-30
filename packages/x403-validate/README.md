# x403-validate (preview)

Conformance test engine for **Harbinger** (`x403-HARBINGER/1.0`). Independent of the production server implementation in `lib/`; CI cross-checks grant math against `lib/grant.ts` and `test-vectors/`.

**License:** [LICENSE-SERVICE](../../LICENSE-SERVICE) (hosted/service-side conformance engine; all rights reserved). Co-owners: nicsins, kwizzlesurp, Grokzilla. See [LICENSE](./LICENSE) for the path pointer.

## Install (monorepo)

```bash
cd packages/x403-validate && npm install && npm run build
```

## CLI

```bash
node --import tsx src/cli.ts sandbox --spec 1.1
node --import tsx src/cli.ts server https://www.x403-harbinger.com/ --spec 1.1
node --import tsx src/cli.ts client -- node ../../examples/harbinger-client.mjs --origin $ORIGIN --watch w_test_fast
```

### Modes

| Mode | Purpose |
| --- | --- |
| `sandbox` | Local reference server + mock USDC; full grant/monitor/webhook flows |
| `server <url>` | Live **unpaid** probes only (discovery, 403 shape, headers, payTo); rate-limited |
| `client -- <cmd>` | Starts sandbox, runs your client against it, grades `X-Harbinger-Grant` headers |

## Spec pinning

`--spec 1.1` runs checks registered for document revision 1.1, including hp2.1 binding, nonce replay, discovery `grant.preferred`, and stream 403 challenge shape (sandbox + live server).

## Report

JSON Schema: [schema/x403-validate-report-1.schema.json](./schema/x403-validate-report-1.schema.json)

Each run emits `x403-validate-report/1` with per-check status, `run` (`live` | `sandbox` | `static`), reason codes, redacted evidence, level counts, and a **contentHash** over canonical JSON (for future badge signing).

## Adding checks for a new spec version

1. Add `src/checks/vX.Y/` with `RegisteredCheck` entries (`specVersions: ["X.Y"]`).
2. Register in `src/checks/vX.Y/index.ts` and append to `checks/registry.ts`.
3. Add mutation `targets` for every new **MUST** sandbox check.
4. Extend `schema` if new fields are required.

## npm scripts

- `validate:all` — cross-check, sandbox, mutations, examples
- `validate:mutations` — MUST/mutant coverage
- `validate:examples` — run example flows and write `reports/examples/`