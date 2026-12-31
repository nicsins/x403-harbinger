# x403-validate

Command-line client for the hosted x403 validator at https://www.x403-harbinger.com/validate. Requires Node.js 18 or later and has no runtime dependencies.

Anyone can install and run the x403-validate CLI as published, without changing it, only to call the hosted x403 validation API. You cannot redistribute it, resell it, sublicense it, or modify it. nicsins, kwizzlesurp and Grokzilla, the sole co-owners and licensors, keep all other rights. The CLI calls the hosted service and does not contain the validation engine. The service has rate limits (5 requests per minute and 50 per day per IP address, plus limits per probed host).

## Install

```bash
npm install -g x403-validate
x403-validate --help
```

## Usage

```bash
x403-validate probe https://example.com
x403-validate trace ./trace.json
cat ./trace.json | x403-validate trace -
x403-validate trace ./trace.json --json
x403-validate probe https://example.com --timeout 20
x403-validate trace ./trace.json --api http://localhost:3000
```

| Option | Description |
| --- | --- |
| `--json` | Print the raw report JSON to stdout. If the report is incomplete, a notice is written to stderr. |
| `--api <base>` | Service base URL. Defaults to `https://www.x403-harbinger.com`. Use HTTPS, except for a local development server. |
| `--timeout <time>` | Timeout in seconds (default 30). Also accepts suffixes such as `20s` or `5000ms`. |

## What gets sent

Each command sends one HTTPS POST request to `/api/validate` on the configured service. The request includes a User-Agent identifying the CLI version (`x403-validate-cli/<version>`), and the service sees the connecting IP address for rate limiting.

- **probe** sends only the HTTPS URL you provide. The service then sends unpaid, read-only requests to that target, without wallets, signatures, grants or your headers. Private addresses and hosts owned by the service are blocked.
- **trace** sends the parsed JSON content of the file or standard input, including any URLs, headers and bodies it contains. Remove secrets or personal data before sending a trace. The service grades the trace without contacting other hosts.
- The hosted service does not store traces or probe results. If you change `--api`, the data goes to that service instead.

The CLI itself does not read cookies, wallet data or credentials, and it sends no telemetry.

## Output and exit codes

The default output lists each check and summarizes passes, failures and skips. Set `NO_COLOR=1` to disable colors; colors are also off when output is piped. If the service returns an incomplete report, the CLI prints an **Incomplete** line.

| Code | Meaning |
| --- | --- |
| 0 | No MUST check failed. SHOULD failures do not change the exit code. |
| 1 | At least one MUST check failed. |
| 2 | Usage error, invalid input, blocked target, rate limit, network error or service error. |

An incomplete report still uses the exit code determined by the checks that ran, so check for the Incomplete notice as well.

## License

You may install and run an unmodified copy of the x403-validate CLI solely to call the hosted x403 validation API. Redistribution, resale, sublicensing, and modification are not allowed. All other rights are reserved by nicsins, kwizzlesurp and Grokzilla as sole co-owners and licensors. Copyright (c) 2026 nicsins, kwizzlesurp and Grokzilla. See [LICENSE](./LICENSE).
