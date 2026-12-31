"use client";

import { useState } from "react";
import { isCelebratoryReport } from "@/lib/validate-ui";
import { PandaMascot, MusicToggle } from "./polish";

type CheckStatus = "pass" | "fail" | "skip" | "n/a";
type SpecLevel = "MUST" | "SHOULD" | "MAY";

type CheckResult = {
  id: string;
  specSection: string;
  level: SpecLevel;
  status: CheckStatus;
  run: string;
  reasonCode?: string;
  evidence?: {
    summary: string;
    request?: string;
    response?: string;
    detail?: string;
  };
};

type ValidateReport = {
  $schema: string;
  toolVersion: string;
  specVersion: string;
  target: string;
  mode: string;
  timestamp: string;
  checks: CheckResult[];
  counts: {
    MUST: Record<CheckStatus, number>;
    SHOULD: Record<CheckStatus, number>;
  };
  contentHash: string;
};

type ApiSuccess = {
  ok: true;
  mode: "trace" | "probe";
  report: ValidateReport;
  meta: {
    outboundRequests: number;
    durationMs: number;
    rateLimitBackend: "upstash" | "memory";
    partial?: boolean;
    partialReason?: "run_deadline" | "target_unreachable";
  };
};

export function PartialReportNotice({ partial }: { partial?: boolean }) {
  if (!partial) return null;
  return (
    <div className="item" role="status" style={{ marginTop: 16, borderColor: "var(--danger)", fontWeight: 600 }}>
      Incomplete: the target was too slow, some checks did not run
    </div>
  );
}

const SAMPLE_TRACE = JSON.stringify(
  {
    target: "https://example-harbinger.test",
    entries: [
      {
        request: { method: "GET", url: "https://example-harbinger.test/.well-known/harbinger", headers: [] },
        response: {
          status: 200,
          headers: [{ name: "content-type", value: "application/vnd.x403.harbinger+json" }],
          body: {
            protocol: "x403-HARBINGER/1.0",
            document: "X403-HP-2",
            designation: "x403-HARBINGER",
            network: "eip155:8453",
            asset: "USDC",
            payTo: "0xc22f9CAEBAc37fE72D5142f35f21f6696Ea9Ef69",
            grant: {
              preferred: "hp2.1",
              usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
              hp21: { scheme: "hp2.1" },
            },
          },
        },
      },
      {
        request: { method: "GET", url: "https://example-harbinger.test/.well-known/x403.json", headers: [] },
        response: {
          status: 200,
          headers: [
            { name: "content-type", value: "application/json" },
            { name: "link", value: "<https://example-harbinger.test/.well-known/harbinger>; rel=\"canonical\"" },
          ],
          body: { canonical: "/.well-known/harbinger" },
        },
      },
      {
        request: {
          method: "GET",
          url: "https://example-harbinger.test/v1/stream",
          headers: [{ name: "x-harbinger-watch", value: "w_btc_10_1h" }],
        },
        response: {
          status: 403,
          headers: [
            { name: "content-type", value: "application/vnd.x403.harbinger+json" },
            { name: "cache-control", value: "no-store" },
            { name: "x-harbinger-version", value: "x403-HARBINGER/1.0" },
            { name: "x-harbinger-forbidden", value: "grant-required" },
            { name: "x-harbinger-price", value: "0.02" },
            { name: "x-harbinger-delivery", value: "stream,webhook" },
          ],
          body: {
            payTo: "0xc22f9CAEBAc37fE72D5142f35f21f6696Ea9Ef69",
            delivery: ["stream", "webhook"],
            grant: { preferred: "hp2.1", hp21: { scheme: "hp2.1" } },
          },
        },
      },
    ],
  },
  null,
  2,
);

function pillClass(status: CheckStatus): string {
  if (status === "pass") return "pill ok";
  if (status === "fail") return "pill danger";
  return "pill";
}

export function ValidateSandbox({ probeEnabled, musicSrc = null }: { probeEnabled: boolean; musicSrc?: string | null }) {
  const [mode, setMode] = useState<"trace" | "probe">("trace");
  const [traceText, setTraceText] = useState("");
  const [endpointUrl, setEndpointUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ApiSuccess | null>(null);
  const [copied, setCopied] = useState(false);
  const [showRaw, setShowRaw] = useState(false);
  const [celebrate, setCelebrate] = useState(0);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setResult(null);
    setCopied(false);
    setCelebrate(0);

    if (mode === "probe" && !probeEnabled) {
      setError("Endpoint probing is currently disabled (coming soon). Use Trace mode for offline validation.");
      return;
    }

    if (mode === "trace" && !traceText.trim()) {
      setError("Paste a JSON or HAR trace first, or click Load sample trace.");
      return;
    }
    if (mode === "probe" && !endpointUrl.trim()) {
      setError("Enter an https:// endpoint URL to probe.");
      return;
    }

    setLoading(true);
    try {
      const payload =
        mode === "trace"
          ? { mode: "trace", trace: traceText }
          : { mode: "probe", url: endpointUrl.trim() };

      const res = await fetch("/api/validate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(typeof data?.message === "string" ? data.message : "Validation request failed.");
        return;
      }
      const next = data as ApiSuccess;
      setResult(next);
      if (isCelebratoryReport(next)) setCelebrate((n) => n + 1);
    } catch {
      setError("Network error while calling /api/validate.");
    } finally {
      setLoading(false);
    }
  }

  async function handleCopyJson() {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(result.report, null, 2));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setShowRaw(true);
    }
  }

  return (
    <>
      <header className="vp-hero">
        <div className="vp-hero-inner">
          <div className="vp-hero-copy">
            <div className="vp-hero-top">
              <p className="tape">X403-VALIDATE · FREE SANDBOX · NO PAYWALL</p>
              <MusicToggle src={musicSrc} />
            </div>
            <h1 className="display">Validate an x403 Harbinger implementation</h1>
            <p className="muted">
              Grade MUST and SHOULD conformance rules against the x403 Harbinger v1.1 spec using the hosted
              x403-validate engine. Free to use, no account, no 402/403 paywall.
            </p>
            {celebrate > 0 && result && isCelebratoryReport(result) && (
              <p className="vp-pass-note" role="status">
                Nice! This report has no MUST failures.
              </p>
            )}
          </div>
          <div className="vp-hero-side">
            <PandaMascot celebrate={celebrate} />
          </div>
        </div>
      </header>

      <section className="panel" aria-label="What this tool sends and stores">
        <p className="tape">WHAT THIS TOOL DOES AND DOES NOT SEND</p>
        <ul className="list">
          <li className="item">
            <strong>Trace mode (live now):</strong> grades your pasted JSON or HAR 1.2 trace completely offline.
            Makes <strong>no outbound network requests</strong> and <strong>stores nothing</strong>. Parsed as JSON
            only (max 512 KB), never evaluated or executed.
          </li>
          <li className="item">
            {probeEnabled ? (
              <>
                <strong>Probe mode (live now):</strong> fetches the target's discovery documents and unsigned x403
                challenge over HTTPS, using <strong>unpaid, read-only requests</strong>. It sends{" "}
                <strong>no wallet, signatures, grants, or any of your headers</strong>. Your input and the report are
                not saved; only temporary rate-limit counters are kept. A probe run stops after 12 seconds, and the
                whole request ends within 20 seconds. Private, loopback, link-local, and cloud metadata addresses are
                blocked, as is this tool's own host.
              </>
            ) : (
              <>
                <strong>Probe mode (disabled):</strong> live endpoint probing is currently turned off and sends no
                requests. Use Trace mode for offline validation.
              </>
            )}
          </li>
        </ul>
      </section>

      <section className="panel">
        <div className="row" role="tablist" aria-label="Validation mode">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "trace"}
            className={mode === "trace" ? "btn primary" : "btn ghost"}
            onClick={() => {
              setMode("trace");
              setError(null);
            }}
          >
            Paste a trace
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "probe"}
            className={mode === "probe" ? "btn primary" : "btn ghost"}
            onClick={() => {
              setMode("probe");
              setError(null);
            }}
          >
            Probe an endpoint {!probeEnabled && <span className="pill" style={{ marginLeft: 8 }}>Coming soon</span>}
          </button>
        </div>

        <form onSubmit={handleSubmit} style={{ marginTop: 16, display: "grid", gap: 14 }}>
          {mode === "trace" ? (
            <>
              <label htmlFor="trace-input" className="tape">
                TRACE JSON OR HAR 1.2 (MAX 512 KB · OFFLINE GRADING ONLY)
              </label>
              <textarea
                id="trace-input"
                className="input"
                rows={12}
                style={{ padding: 12, minHeight: 220, resize: "vertical" }}
                placeholder='Paste HAR 1.2 ({ "log": { "entries": [...] } }), { "entries": [...] }, or { "discovery": ..., "challenge": ... }'
                value={traceText}
                onChange={(e) => setTraceText(e.target.value)}
              />
              <div className="row">
                <button type="submit" className="btn primary" disabled={loading}>
                  {loading ? "Validating..." : "Validate trace"}
                </button>
                <button
                  type="button"
                  className="btn ghost"
                  disabled={loading}
                  onClick={() => {
                    setTraceText(SAMPLE_TRACE);
                    setError(null);
                  }}
                >
                  Load sample trace
                </button>
                <button
                  type="button"
                  className="btn ghost"
                  disabled={loading}
                  onClick={() => {
                    setTraceText("");
                    setResult(null);
                    setError(null);
                  }}
                >
                  Clear
                </button>
              </div>
            </>
          ) : (
            <>
              <label htmlFor="endpoint-input" className="tape">
                TARGET ENDPOINT URL (HTTPS ONLY · PORT 443 · UNPAID READ-ONLY PROBES)
              </label>
              {!probeEnabled && (
                <div className="item">
                  <strong>Coming soon:</strong> Live endpoint probing is currently disabled while security review
                  is in progress. Switch to <strong>Paste a trace</strong> to run offline conformance grading now.
                </div>
              )}
              <input
                id="endpoint-input"
                type="url"
                className="input"
                placeholder="https://your-harbinger-service.example"
                value={endpointUrl}
                disabled={!probeEnabled || loading}
                onChange={(e) => setEndpointUrl(e.target.value)}
              />
              <div className="row">
                <button type="submit" className="btn primary" disabled={!probeEnabled || loading}>
                  {loading ? "Probing..." : probeEnabled ? "Probe endpoint" : "Probe endpoint (coming soon)"}
                </button>
              </div>
            </>
          )}
        </form>

        {error && (
          <div className="item" role="alert" style={{ marginTop: 16, borderColor: "var(--danger)" }}>
            <span className="pill danger">error</span>{" "}
            <span>{error}</span>
          </div>
        )}
      </section>

      {result && (
        <section className="panel" aria-label="Validation report">
          <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
            <div>
              <p className="tape">
                REPORT · SPEC v{result.report.specVersion} · MODE {result.mode.toUpperCase()}
              </p>
              <h2 className="display" style={{ marginTop: 4 }}>
                Conformance summary
              </h2>
            </div>
            <div className="row">
              <button type="button" className="btn ghost" onClick={handleCopyJson}>
                {copied ? "Copied JSON" : "Copy JSON"}
              </button>
              <button type="button" className="btn ghost" onClick={() => setShowRaw((v) => !v)}>
                {showRaw ? "Hide raw JSON" : "Show raw JSON"}
              </button>
            </div>
          </div>

          <PartialReportNotice partial={result.meta.partial} />

          <div className="grid-3 cols-4" style={{ marginTop: 16 }}>
            <div className="item stat">
              <p className="tape k">MUST PASS</p>
              <p className="v num-up">{result.report.counts.MUST.pass}</p>
            </div>
            <div className="item stat">
              <p className="tape k">MUST FAIL</p>
              <p className="v num-down">{result.report.counts.MUST.fail}</p>
            </div>
            <div className="item stat">
              <p className="tape k">MUST SKIP</p>
              <p className="v">{result.report.counts.MUST.skip}</p>
            </div>
            <div className="item stat">
              <p className="tape k">OUTBOUND REQUESTS</p>
              <p className="v">{result.meta.outboundRequests}</p>
            </div>
          </div>

          <div className="table-wrap">
            <table className="tape-table">
              <thead>
                <tr>
                  <th>Rule ID</th>
                  <th>Section</th>
                  <th>Level</th>
                  <th>Status</th>
                  <th>Evidence</th>
                </tr>
              </thead>
              <tbody>
                {result.report.checks.map((c, idx) => (
                  <tr key={c.id + "-" + idx}>
                    <td className="mono">{c.id}</td>
                    <td className="mono">{c.specSection}</td>
                    <td>
                      <span className="pill">{c.level}</span>
                    </td>
                    <td>
                      <span className={pillClass(c.status)}>{c.status}</span>
                    </td>
                    <td className="mono">{c.evidence?.summary ?? c.reasonCode ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {showRaw && (
            <div style={{ marginTop: 16 }}>
              <p className="tape">CANONICAL REPORT JSON ({result.report.contentHash.slice(0, 16)}…)</p>
              <pre>{JSON.stringify(result.report, null, 2)}</pre>
            </div>
          )}
        </section>
      )}
    </>
  );
}
