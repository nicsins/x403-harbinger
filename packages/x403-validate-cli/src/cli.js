import { open } from "node:fs/promises";
import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
export const VERSION = pkg.version;
export const DEFAULT_API = "https://www.x403-harbinger.com";
export const USER_AGENT = "x403-validate-cli/" + VERSION;
const MAX_BYTES = 512 * 1024;

export const HELP = [
  "x403-validate " + VERSION + " - free client for the hosted x403 validator",
  "",
  "Usage:",
  "  x403-validate probe <https-url> [options]",
  "  x403-validate trace <file|-> [options]     Use - to read the trace from stdin",
  "",
  "Options:",
  "  --json              Print the raw report as JSON",
  "  --api <base>        Service base URL (default " + DEFAULT_API + ")",
  "  --timeout <time>    Request timeout in seconds, or with ms/s suffix (default 30)",
  "  -h, --help          Show this help",
  "  -v, --version       Show the version",
  "",
  "Exit codes: 0 no MUST checks failed, 1 one or more MUST checks failed, 2 usage or service/network error.",
  "Colors are disabled by NO_COLOR or when output is not a terminal.",
].join("\n");

class CliError extends Error {}

function fail(message) {
  throw new CliError(message);
}

export function clean(value) {
  return String(value ?? "")
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, " ");
}

function parseTimeout(value) {
  const m = /^(\d+(?:\.\d+)?)(ms|s)?$/.exec(value);
  if (!m) fail("--timeout must be a positive number of seconds, for example 30, 30s or 5000ms.");
  const ms = Math.round(Number(m[1]) * (m[2] === "ms" ? 1 : 1000));
  if (!Number.isFinite(ms) || ms < 1 || ms > 2147483647) fail("--timeout is out of range.");
  return ms;
}

export function endpointFor(base) {
  let u;
  try {
    u = new URL(base);
  } catch {
    fail("--api must be an absolute HTTP or HTTPS URL.");
  }
  if (u.username || u.password || u.search || u.hash) {
    fail("--api must not contain credentials, a query string or a fragment.");
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) {
    fail("--api must use https:// (http:// is allowed only for localhost).");
  }
  const path = u.pathname.replace(/\/+$/, "");
  u.pathname = path.endsWith("/api/validate") ? path : path + "/api/validate";
  return u.toString();
}

export function parseArgs(argv) {
  const opts = { json: false, api: DEFAULT_API, timeoutMs: 30000, help: false, version: false };
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") {
      pos.push(...argv.slice(i + 1));
      break;
    }
    if (arg === "--json") opts.json = true;
    else if (arg === "-h" || arg === "--help") opts.help = true;
    else if (arg === "-v" || arg === "--version") opts.version = true;
    else if (arg === "--api" || arg === "--timeout" || arg.startsWith("--api=") || arg.startsWith("--timeout=")) {
      const eq = arg.indexOf("=");
      const name = eq === -1 ? arg : arg.slice(0, eq);
      let value;
      if (eq !== -1) value = arg.slice(eq + 1);
      else {
        value = argv[++i];
        if (value === undefined || value.startsWith("--")) fail(name + " requires a value.");
      }
      if (!value) fail(name + " requires a value.");
      if (name === "--api") opts.api = value;
      else opts.timeoutMs = parseTimeout(value);
    } else if (arg.startsWith("-") && arg !== "-") {
      fail("Unknown option: " + clean(arg));
    } else pos.push(arg);
  }
  if (opts.help || opts.version) return opts;
  if (pos[0] === "help") {
    opts.help = true;
    return opts;
  }
  const [command, input, ...extra] = pos;
  if (command !== "probe" && command !== "trace") {
    fail(command ? "Unknown command: " + clean(command) : "A command is required.");
  }
  if (!input) fail(command + " requires " + (command === "probe" ? "an https:// URL." : "a file or - for stdin."));
  if (extra.length) fail("Unexpected argument: " + clean(extra[0]));
  if (command === "probe") {
    let u;
    try {
      u = new URL(input);
    } catch {
      fail("Probe target must be an absolute https:// URL.");
    }
    if (u.protocol !== "https:") fail("Probe target must use https://.");
    if (u.username || u.password) fail("Probe target must not contain a username or password.");
  }
  opts.command = command;
  opts.input = input;
  opts.endpoint = endpointFor(opts.api);
  return opts;
}

async function collect(stream, signal) {
  const chunks = [];
  let size = 0;
  const abort = () => stream.destroy?.(new Error("aborted"));
  if (signal) signal.addEventListener("abort", abort, { once: true });
  try {
    for await (const chunk of stream) {
      const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += b.length;
      if (size > MAX_BYTES) fail("Input exceeds the 512 KB limit.");
      chunks.push(b);
    }
  } finally {
    if (signal) signal.removeEventListener("abort", abort);
  }
  return Buffer.concat(chunks);
}

async function readTrace(input, stdin, signal) {
  let buf;
  try {
    if (input === "-") {
      buf = await collect(stdin, signal);
    } else {
      const handle = await open(input, "r");
      try {
        const stat = await handle.stat();
        if (!stat.isFile()) fail("Trace input is not a regular file: " + clean(input));
        if (stat.size > MAX_BYTES) fail("Input exceeds the 512 KB limit.");
        buf = await collect(handle.createReadStream(), signal);
      } finally {
        await handle.close();
      }
    }
  } catch (err) {
    if (err instanceof CliError) throw err;
    if (signal.aborted) throw err;
    fail("Could not read " + (input === "-" ? "stdin" : clean(input)) + ": " + clean(err.code || err.message));
  }
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    fail("Trace input must be valid UTF-8.");
  }
  if (!text.trim()) fail("Trace input is empty.");
  try {
    return JSON.parse(text);
  } catch {
    fail("Trace input must be valid JSON.");
  }
}

function retryMessage(res, data) {
  const header = res.headers.get("retry-after");
  if (header) {
    if (/^\d+(\.\d+)?$/.test(header.trim())) return " Retry after " + clean(header.trim()) + " seconds.";
    return " Retry after " + clean(header) + ".";
  }
  if (typeof data?.retryAfterSeconds === "number") return " Retry after " + clean(data.retryAfterSeconds) + " seconds.";
  return " Retry later.";
}

function apiError(res, data) {
  const code = typeof data?.error === "string" ? clean(data.error) : "";
  const detail = typeof data?.message === "string" ? " " + clean(data.message) : "";
  const suffix = " (" + (code ? code + ", " : "") + "HTTP " + res.status + ")";
  if (res.status === 429) return "Rate limited" + suffix + "." + retryMessage(res, data);
  if (res.status === 503) {
    if (code === "probe_disabled") return "Probe mode is currently disabled" + suffix + ". Use trace mode or try again later.";
    return "The validation service is temporarily unavailable" + suffix + "." + detail + retryMessage(res, data);
  }
  if (code === "blocked" || code.startsWith("blocked_") || code === "self_host_blocked" || code === "loop_blocked") {
    return "Target blocked" + suffix + "." + detail;
  }
  if (res.status === 504) return "The validation service timed out" + suffix + "." + detail;
  return "Validation request failed" + suffix + "." + detail;
}

function useColor(stream, env) {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return false;
  if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== "") return env.FORCE_COLOR !== "0";
  return Boolean(stream.isTTY) && env.TERM !== "dumb";
}

export function incompleteMessage(meta) {
  const reason = meta?.partialReason ? " (" + clean(meta.partialReason) + ")" : "";
  return "Incomplete" + reason + ": the target was too slow, some checks did not run.";
}

export function formatReport(data, color = false) {
  const paint = (code) => (s) => color ? "\u001b[" + code + "m" + s + "\u001b[0m" : s;
  const red = paint("31"), green = paint("32"), yellow = paint("33"), bold = paint("1"), dim = paint("2");
  const report = data.report;
  const lines = [];
  lines.push(bold("x403 validation") + " - " + clean(data.mode || report.mode) + " - " + clean(report.target));
  lines.push("");
  for (const c of report.checks) {
    let label;
    if (c.status === "pass") label = green("PASS");
    else if (c.status === "fail") label = c.level === "MUST" ? red("FAIL") : yellow("FAIL");
    else if (c.status === "skip") label = dim("SKIP");
    else label = dim(clean(c.status || "?").toUpperCase().padEnd(4));
    const summary = c.evidence?.summary || c.reasonCode || "";
    lines.push("  " + label + "  " + clean(c.level).padEnd(6) + "  " + clean(c.id) + (summary ? dim(" - " + clean(summary)) : ""));
  }
  lines.push("");
  for (const level of Object.keys(report.counts || {})) {
    const n = report.counts[level] || {};
    let line = clean(level).padEnd(6) + "  " +
      green((n.pass || 0) + " passed") + ", " +
      ((n.fail || 0) > 0 ? (level === "MUST" ? red : yellow)(n.fail + " failed") : "0 failed") + ", " +
      (n.skip || 0) + " skipped";
    if (n["n/a"]) line += ", " + n["n/a"] + " n/a";
    lines.push(line);
  }
  if (data.meta?.partial) {
    lines.push("");
    lines.push(yellow(bold(incompleteMessage(data.meta))));
  }
  lines.push("");
  lines.push(hasMustFailure(report) ? red(bold("Result: MUST checks failed")) :
    data.meta?.partial ? yellow(bold("Result: incomplete; no MUST failure was reported")) :
    green(bold("Result: no MUST checks failed")));
  return lines.join("\n") + "\n";
}

function hasMustFailure(report) {
  return report.checks.some((c) => c.level === "MUST" && c.status === "fail") ||
    Number(report.counts?.MUST?.fail || 0) > 0;
}

export async function run(argv, io = {}) {
  const stdout = io.stdout || process.stdout;
  const stderr = io.stderr || process.stderr;
  const stdin = io.stdin || process.stdin;
  const env = io.env || process.env;
  const fetchImpl = io.fetch || globalThis.fetch;
  const errColor = useColor(stderr, env);
  const printError = (message) => stderr.write((errColor ? "\u001b[31m" : "") + message + (errColor ? "\u001b[0m" : "") + "\n");

  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    if (!(err instanceof CliError)) throw err;
    printError("Error: " + err.message);
    stderr.write("Run x403-validate --help for usage.\n");
    return 2;
  }
  if (opts.help) {
    stdout.write(HELP + "\n");
    return 0;
  }
  if (opts.version) {
    stdout.write(VERSION + "\n");
    return 0;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  const timeout = new Promise((_, reject) => {
    controller.signal.addEventListener("abort", () => reject(new CliError("Request timed out after " + opts.timeoutMs / 1000 + " seconds.")), { once: true });
  });
  try {
    const work = async () => {
      let payload;
      if (opts.command === "probe") payload = { mode: "probe", url: opts.input };
      else payload = { mode: "trace", trace: await readTrace(opts.input, stdin, controller.signal) };
      const body = JSON.stringify(payload);
      if (Buffer.byteLength(body) > MAX_BYTES) fail("The request exceeds the service's 512 KB limit.");

      let res;
      try {
        res = await fetchImpl(opts.endpoint, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
            "user-agent": USER_AGENT,
          },
          body,
          redirect: "manual",
          signal: controller.signal,
        });
      } catch (err) {
        if (controller.signal.aborted) throw err;
        fail("Network error calling " + clean(opts.endpoint) + ": " + clean(err?.cause?.code || err?.message || err));
      }

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        fail("The service redirected the request (HTTP " + res.status + ")." +
          (location ? " Set --api to the redirected service: " + clean(location) : ""));
      }

      let data = null;
      try {
        data = await res.json();
      } catch (err) {
        if (controller.signal.aborted) throw err;
        if (res.ok) fail("The service returned an invalid JSON response (HTTP " + res.status + ").");
      }
      if (!res.ok) fail(apiError(res, data));
      if (!data || data.ok !== true || !data.report || !Array.isArray(data.report.checks)) {
        fail("The service returned an unexpected response.");
      }
      if (opts.json) {
        stdout.write(JSON.stringify(data.report, null, 2) + "\n");
        if (data.meta?.partial) stderr.write(incompleteMessage(data.meta) + "\n");
      } else {
        stdout.write(formatReport(data, useColor(stdout, env)));
      }
      return hasMustFailure(data.report) ? 1 : 0;
    };
    return await Promise.race([work(), timeout]);
  } catch (err) {
    if (controller.signal.aborted) {
      printError("Error: Request timed out after " + opts.timeoutMs / 1000 + " seconds.");
      return 2;
    }
    if (err instanceof CliError) {
      printError("Error: " + err.message);
      return 2;
    }
    printError("Error: " + clean(err?.message || err));
    return 2;
  } finally {
    clearTimeout(timer);
  }
}
