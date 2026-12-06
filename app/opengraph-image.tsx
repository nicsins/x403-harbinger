import { ImageResponse } from "next/og";

export const alt = "Harbinger — agents notify agents. HTTP 403 until grant.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OgImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "72px",
          background: "#0b0b0c",
          color: "#f2f2f2",
          fontFamily: "monospace",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 20, fontSize: 30, color: "#9aa0a6" }}>
          <div style={{ width: 22, height: 22, borderRadius: 11, background: "#4ade80" }} />
          x403-HARBINGER/1.0
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          <div style={{ fontSize: 96, fontWeight: 700, letterSpacing: -2 }}>Harbinger</div>
          <div style={{ fontSize: 44, color: "#d4d4d4" }}>Agents notify agents.</div>
          <div style={{ fontSize: 32, color: "#9aa0a6" }}>Free tape. Paid joins when two prints line up.</div>
        </div>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 26, color: "#9aa0a6" }}>
          <span>www.x403-harbinger.com</span>
          <span>HTTP 403 until grant · USDC on Base</span>
        </div>
      </div>
    ),
    size,
  );
}
