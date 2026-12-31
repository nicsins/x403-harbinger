import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { run, USER_AGENT, parseArgs } from "../src/cli.js";

const sample = fileURLToPath(new URL("../examples/sample-trace.json", import.meta.url));
const bin = fileURLToPath(new URL("../bin/x403-validate.js", import.meta.url));

function report(failMust = false, meta = {}) {
  return {
    ok: true,
    mode: "probe",
    report: {
      target: "https://example.com/",
      checks: [
        { id: "a.pass", level: "MUST", status: "pass", evidence: { summary: "ok" } },
        { id: "b.check", level: failMust ? "MUST" : "SHOULD", status: "fail", evidence: { summary: "missing header" } },
        { id: "c.skip", level: "MUST", status: "skip" },
      ],
      counts: {
        MUST: { pass: 1, fail: failMust ? 1 : 0, skip: 1 },
        SHOULD: { pass: 0, fail: failMust ? 0 : 1, skip: 0 },
      },
    },
    meta: { partial: false, ...meta },
  };
}

async function invoke(args, { body = report(), status = 200, headers = {}, fetchImpl, stdin = "", stdoutTTY = false, env = {} } = {}) {
  let out = "", err = "";
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    if (fetchImpl) return fetchImpl(url, init);
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers });
  };
  const code = await run(args, {
    stdout: { isTTY: stdoutTTY, write(s) { out += s; } },
    stderr: { isTTY: false, write(s) { err += s; } },
    stdin: Readable.from([Buffer.from(stdin)]),
    env,
    fetch,
  });
  return { code, out, err, calls };
}

describe("x403-validate CLI", () => {
  it("probes through the default hosted API and exits 0 when only SHOULD fails", async () => {
    const r = await invoke(["probe", "https://example.com"]);
    assert.equal(r.code, 0);
    assert.equal(r.calls.length, 1);
    assert.equal(r.calls[0].url, "https://www.x403-harbinger.com/api/validate");
    assert.equal(r.calls[0].init.method, "POST");
    assert.equal(r.calls[0].init.headers["user-agent"], "x403-validate-cli/0.1.0");
    assert.equal(USER_AGENT, "x403-validate-cli/0.1.0");
    assert.deepEqual(JSON.parse(r.calls[0].init.body), { mode: "probe", url: "https://example.com" });
    assert.match(r.out, /PASS/);
    assert.match(r.out, /MUST\s+1 passed, 0 failed, 1 skipped/);
    assert.match(r.out, /SHOULD\s+0 passed, 1 failed, 0 skipped/);
    assert.ok(!r.out.includes("\u001b["));
  });

  it("exits 1 on MUST failures and uses terminal colors unless NO_COLOR is set", async () => {
    const r = await invoke(["probe", "https://example.com"], { body: report(true), stdoutTTY: true });
    assert.equal(r.code, 1);
    assert.ok(r.out.includes("\u001b[31mFAIL"));
    const plain = await invoke(["probe", "https://example.com"], { body: report(true), stdoutTTY: true, env: { NO_COLOR: "1" } });
    assert.ok(!plain.out.includes("\u001b["));
  });

  it("sends trace files and stdin, with a custom API", async () => {
    const trace = JSON.parse(readFileSync(sample, "utf8"));
    const file = await invoke(["trace", sample, "--api", "https://validator.example/base/", "--json"]);
    assert.equal(file.code, 0);
    assert.equal(file.calls[0].url, "https://validator.example/base/api/validate");
    assert.deepEqual(JSON.parse(file.calls[0].init.body), { mode: "trace", trace });
    assert.deepEqual(JSON.parse(file.out), report().report);

    const piped = await invoke(["--json", "trace", "-", "--api=http://127.0.0.1:3000"], { stdin: JSON.stringify(trace), body: report(true) });
    assert.equal(piped.code, 1);
    assert.deepEqual(JSON.parse(piped.calls[0].init.body), { mode: "trace", trace });
  });

  it("shows incomplete reports in both output modes", async () => {
    const body = report(false, { partial: true, partialReason: "run_deadline" });
    const pretty = await invoke(["probe", "https://example.com"], { body });
    assert.match(pretty.out, /Incomplete \(run_deadline\): the target was too slow, some checks did not run\./);
    assert.doesNotMatch(pretty.out, /Result: no MUST checks failed/);
    const json = await invoke(["probe", "https://example.com", "--json"], { body });
    assert.deepEqual(JSON.parse(json.out), body.report);
    assert.match(json.err, /Incomplete/);
  });

  it("reports rate limits, unavailable service and blocked targets", async () => {
    const limited = await invoke(["probe", "https://example.com"], { status: 429, headers: { "retry-after": "17" }, body: { error: "rate_limited" } });
    assert.equal(limited.code, 2);
    assert.match(limited.err, /Rate limited.*Retry after 17 seconds/);

    const fallback = await invoke(["probe", "https://example.com"], { status: 429, body: { error: "rate_limited", retryAfterSeconds: 9 } });
    assert.match(fallback.err, /Retry after 9 seconds/);

    for (const body of [{ error: "rate_limit_unavailable", message: "Try again later." }, "Service Unavailable"]) {
      const r = await invoke(["probe", "https://example.com"], { status: 503, headers: { "retry-after": "5" }, body });
      assert.equal(r.code, 2);
      assert.match(r.err, /temporarily unavailable/);
      assert.match(r.err, /Retry after 5 seconds/);
    }
    const disabled = await invoke(["probe", "https://example.com"], { status: 503, body: { error: "probe_disabled" } });
    assert.match(disabled.err, /Probe mode is currently disabled/);

    for (const error of ["blocked_ip", "blocked_host", "self_host_blocked"]) {
      const r = await invoke(["probe", "https://127.0.0.1/"], { status: 400, body: { error, message: "Target address is not allowed." } });
      assert.equal(r.code, 2);
      assert.ok(r.err.includes("Target blocked (" + error + ", HTTP 400)"));
    }
  });

  it("rejects bad usage and bad input without calling the API", async () => {
    const cases = [
      [], ["unknown"], ["probe"], ["probe", "http://example.com"], ["probe", "https://user:pass@example.com"],
      ["probe", "https://example.com", "extra"], ["probe", "https://example.com", "--wat"],
      ["probe", "https://example.com", "--timeout", "0"], ["probe", "https://example.com", "--timeout"],
      ["probe", "https://example.com", "--api", "http://example.com"],
      ["trace", "/definitely/missing/trace.json"],
    ];
    for (const args of cases) {
      const r = await invoke(args);
      assert.equal(r.code, 2, JSON.stringify(args));
      assert.equal(r.calls.length, 0, JSON.stringify(args));
    }
    for (const stdin of ["", "not json", "x".repeat(512 * 1024 + 1)]) {
      const r = await invoke(["trace", "-"], { stdin });
      assert.equal(r.code, 2);
      assert.equal(r.calls.length, 0);
    }
    assert.equal(parseArgs(["trace", "-", "--timeout", "250ms"]).timeoutMs, 250);
    assert.equal((await invoke(["--help"])).code, 0);
  });

  it("handles network errors, timeouts, redirects and invalid responses", async () => {
    const network = await invoke(["probe", "https://example.com"], { fetchImpl: async () => { throw new TypeError("fetch failed"); } });
    assert.equal(network.code, 2);
    assert.match(network.err, /Network error/);

    let aborted = false;
    const timeout = await invoke(["probe", "https://example.com", "--timeout", "20ms"], {
      fetchImpl: (_url, init) => new Promise((_, reject) => {
        init.signal.addEventListener("abort", () => { aborted = true; reject(new Error("aborted")); });
      }),
    });
    assert.equal(timeout.code, 2);
    assert.equal(aborted, true);
    assert.match(timeout.err, /timed out/);

    const redirect = await invoke(["probe", "https://example.com"], { status: 308, headers: { location: "https://www.example.com/api/validate" }, body: "" });
    assert.equal(redirect.code, 2);
    assert.match(redirect.err, /redirected/);

    const bad = await invoke(["probe", "https://example.com"], { body: "<html>" });
    assert.equal(bad.code, 2);
    assert.match(bad.err, /invalid JSON/);
  });

  it("strips terminal control sequences from remote reports", async () => {
    const body = report();
    body.report.target = "https://example.com/\u001b[2J\u0007";
    const r = await invoke(["probe", "https://example.com"], { body });
    assert.ok(!r.out.includes("\u001b"));
    assert.ok(!r.out.includes("\u0007"));
  });

  it("runs the executable against a local HTTP server", async () => {
    let received;
    const server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => { body += c; });
      req.on("end", () => {
        received = { path: req.url, agent: req.headers["user-agent"], body: JSON.parse(body) };
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(report(true)));
      });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const child = spawn(process.execPath, [bin, "trace", "-", "--json", "--api", "http://127.0.0.1:" + server.address().port]);
      let out = "", err = "";
      child.stdout.on("data", (c) => { out += c; });
      child.stderr.on("data", (c) => { err += c; });
      child.stdin.end(readFileSync(sample));
      const code = await new Promise((resolve, reject) => { child.on("error", reject); child.on("close", resolve); });
      assert.equal(code, 1, err);
      assert.deepEqual(JSON.parse(out), report(true).report);
      assert.equal(received.path, "/api/validate");
      assert.equal(received.agent, USER_AGENT);
      assert.equal(received.body.mode, "trace");
    } finally {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
