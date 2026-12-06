"use client";

import { useMemo, useState } from "react";

type Row = { id: string; name: string; thesis: string; priceUsdc: number; windowMinutes: number; billing: string; hot: boolean };

export function PayPicker({ rows, payTo, initial }: { rows: Row[]; payTo: string; initial: string }) {
  const [q, setQ] = useState("");
  const [id, setId] = useState(rows.some((r) => r.id === initial) ? initial : "");
  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return rows.filter((r) => !s || `${r.name} ${r.id} ${r.thesis}`.toLowerCase().includes(s));
  }, [rows, q]);
  const sel = rows.find((r) => r.id === id) ?? null;

  return (
    <div>
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <input
          aria-label="Search watches"
          type="search"
          placeholder="Search, e.g. BTC, EUR, Tesla"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          style={{ flex: 1, minWidth: 240, padding: 10 }}
        />
        <select aria-label="Watch" value={id} onChange={(e) => setId(e.target.value)} style={{ flex: 1, minWidth: 240, padding: 10 }}>
          <option value="">Choose a watch ({list.length} shown)</option>
          {list.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name} · {r.priceUsdc} USDC
            </option>
          ))}
        </select>
      </div>

      {sel ? (
        <section className="panel" style={{ marginTop: 16 }} aria-live="polite">
          <h2 className="display">{sel.name}</h2>
          <p className="muted">{sel.thesis}</p>
          <p>
            <b>{sel.priceUsdc} USDC</b> {sel.billing === "per-ping" ? "per ping that fires" : "per session"}. Watch window: {sel.windowMinutes} minutes. If the move
            never happens, nothing is used up.
          </p>
          <ol>
            <li>Have USDC on <b>Base</b> in a wallet you control.</li>
            <li>
              Send at least {sel.priceUsdc} USDC on Base to <code>{payTo}</code>. Check the whole address in your wallet before you approve.
            </li>
            <li>
              Prove it was you: sign the message described in the <a href="/spec">spec</a> with the same wallet. That gives you a one-time access code that starts with{" "}
              <code>hp2.</code>
            </li>
            <li>
              Open the live stream with that code: <code>GET /v1/stream?watch={sel.id}</code> and send the code in the <code>X-Harbinger-Grant</code> header.
              Email delivery is paused for now, so the live stream is how you receive pings.
            </li>
          </ol>
          <p className="muted">
            Steps 3 and 4 are easiest from an agent or a short script. The <a href="/docs">docs</a> have a copy-paste curl example.
          </p>
        </section>
      ) : null}
    </div>
  );
}
