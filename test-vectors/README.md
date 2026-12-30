# X403-HP-2 signature test vectors

Throwaway key material lives in `keys.json`. **Do not fund these keys.**

| Command | Purpose |
|---|---|
| `node test-vectors/generate.mjs` | Regenerate `signatures.json` |
| `node test-vectors/verify.mjs` | Verify signatures locally (no npm install) |

`vendor/secp256k1.mjs` is vendored from [noble-secp256k1](https://github.com/paulmillr/noble-secp256k1) (MIT) for offline tooling.

CI and reviewers with `npm install` may also run `npm run vectors:verify`, which runs the same verifier.