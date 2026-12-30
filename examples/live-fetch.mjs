/** Shared fetch headers for live harness scripts (optional Vercel bypass). */
export function liveJsonHeaders() {
  const h = { accept: "application/json" };
  const raw = process.env.HARBINGER_FETCH_HEADERS ?? process.env.HARBINGER_LIVE_EXTRA_HEADERS ?? "";
  for (const part of raw.split(/\s+/).filter(Boolean)) {
    const i = part.indexOf(":");
    if (i > 0) h[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim();
  }
  return h;
}

export async function liveGetJson(origin, path, extra = {}) {
  const base = origin.replace(/\/$/, "");
  const r = await fetch(`${base}${path}`, { headers: { ...liveJsonHeaders(), ...extra } });
  const body = await r.json();
  return { r, body };
}