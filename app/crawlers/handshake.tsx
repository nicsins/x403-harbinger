"use client";

import Link from "next/link";
import { useState } from "react";
import { DEMO_GRANT, H } from "@/lib/protocol";

type Shot = { status: number; body: string };

async function shot(path: string, init?: RequestInit): Promise<Shot> {
  const res = await fetch(path, init);
  return { status: res.status, body: await res.text() };
}

export function CrawlerHandshake({ demo }: { demo: boolean }) {
  const [discover, setDiscover] = useState<Shot | null>(null);
  const [tape, setTape] = useState<Shot | null>(null);
  const [forbidden, setForbidden] = useState<Shot | null>(null);
  const [granted, setGranted] = useState<Shot | null>(null);
  const [busy, setBusy] = useState(false);

  async function run() {
    setBusy(true);
    setDiscover(await shot("/.well-known/harbinger"));
    setTape(await shot("/v1/tape", { headers: { [H.crawl]: "1" } }));
    setForbidden(await shot("/v1/stream?watch=w_eth_funding", { headers: { [H.crawl]: "1" } }));
    if (demo) setGranted(await shot("/v1/stream?watch=w_eth_funding", { headers: { [H.crawl]: "1", [H.grant]: DEMO_GRANT } }));
    setBusy(false);
  }

  return (
    <main className="main">
      <section>
        <p className="tape">X-Harbinger-Crawl</p>
        <h1 className="display">Run the 403 handshake</h1>
        <p className="muted">Discovery and the free tape are public. The stream is forbidden until a paid access code (hp2) is sent.</p>
        <div className="row" style={{ marginTop: 20 }}>
          <button className="btn primary" disabled={busy} onClick={run}>
            {busy ? "Speaking the wire" : demo ? "Discover, 403, then grant" : "Discover, then 403"}
          </button>
        </div>
      </section>
      <Card title="1  /.well-known/harbinger" shot={discover} expect={200} />
      <Card title="2  GET /v1/tape — free, even with crawl flag" shot={tape} expect={200} />
      <Card title="3  GET /v1/stream without grant" shot={forbidden} expect={403} />
      {demo ? (
        <Card title={"4  retry with " + DEMO_GRANT + " (preview only)"} shot={granted} expect={200} />
      ) : (
        <article className="panel">
          <p className="tape">4  retry with your access code</p>
          <p className="muted">
            Send your hp2 code in the <span className="mono">X-Harbinger-Grant</span> header. <Link href="/pay">Get a code on /pay</Link>.
          </p>
        </article>
      )}
    </main>
  );
}

function Card(props: { title: string; shot: Shot | null; expect: number }) {
  const ok = props.shot ? props.shot.status === props.expect : null;
  const badgeClass = ok ? "pill ok" : "pill danger";
  return (
    <article className="panel">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <p className="tape">{props.title}</p>
        {props.shot ? <span className={badgeClass}>HTTP {props.shot.status}</span> : <span className="pill">waiting</span>}
      </div>
      {props.shot ? <pre style={{ marginTop: 12 }}>{props.shot.body}</pre> : <p className="muted">Run the handshake to fill this frame.</p>}
    </article>
  );
}
