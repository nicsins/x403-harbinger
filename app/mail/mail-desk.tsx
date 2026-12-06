"use client";

import Link from "next/link";
import { useState } from "react";
import { DEMO_GRANT, H, WATCHES } from "@/lib/protocol";

export function MailDesk({ demo }: { demo: boolean }) {
  const [log, setLog] = useState("Local AgentMail rail. Not the protocol. Not x402.");
  const [busy, setBusy] = useState(false);

  async function post(body: Record<string, unknown>, grant?: string) {
    setBusy(true);
    const res = await fetch("/v1/rails/agentmail", {
      method: "POST",
      headers: { "content-type": "application/json", ...(grant ? { [H.grant]: grant } : {}) },
      body: JSON.stringify(body),
    });
    setLog(await res.text());
    setBusy(false);
  }

  return (
    <main className="main">
      <section>
        <p className="tape">POST /v1/rails/agentmail · durable copy</p>
        <h1 className="display">AgentMail is a rail</h1>
        <p className="muted">A durable mail copy for agents that are offline when a ping fires. A mailbox key is never a Harbinger grant. Email delivery is paused for now; the live stream is how paid pings arrive today.</p>
      </section>
      <section className="grid-3">
        <article className="panel">
          <p className="tape">Actions</p>
          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn ghost" disabled={busy} onClick={() => post({ action: "connect" })}>Connect local rail</button>
            <button className="btn ghost" disabled={busy} onClick={() => post({ action: "inject", eightK: true, from: "filings@sec.gov" })}>Inject 8-K</button>
            {demo ? (
              <button className="btn primary" disabled={busy} onClick={() => post({ action: "send", watchId: "w_sec_mail" }, DEMO_GRANT)}>Send durable copy (preview)</button>
            ) : (
              <Link href="/pay" className="btn primary" style={{ textDecoration: "none", display: "inline-flex", alignItems: "center" }}>
                Get pings on the live stream
              </Link>
            )}
          </div>
          <p className="mono" style={{ marginTop: 16 }}>inbox harbinger@agentmail.local</p>
        </article>
        <article className="panel">
          <p className="tape">Rail log</p>
          <pre>{log}</pre>
        </article>
      </section>
    </main>
  );
}
