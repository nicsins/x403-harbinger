import type { MetadataRoute } from "next";

// Bump when public copy changes. (/services is noindex while it is a preview draft, so it is not listed.)
const LAST_MODIFIED = new Date("2026-12-06");

export default function sitemap(): MetadataRoute.Sitemap {
  const base = "https://www.x403-harbinger.com";
  const rows: Array<{ path: string; freq: MetadataRoute.Sitemap[number]["changeFrequency"]; priority: number }> = [
    { path: "", freq: "daily", priority: 1 },
    { path: "/desk", freq: "hourly", priority: 0.95 },
    { path: "/edge", freq: "hourly", priority: 0.9 },
    { path: "/agency", freq: "hourly", priority: 0.9 },
    { path: "/pay", freq: "daily", priority: 0.8 },
    { path: "/spec", freq: "weekly", priority: 0.8 },
    { path: "/docs", freq: "weekly", priority: 0.8 },
    { path: "/directory", freq: "daily", priority: 0.75 },
    { path: "/crawlers", freq: "weekly", priority: 0.6 },
    { path: "/notify", freq: "weekly", priority: 0.6 },
    { path: "/mail", freq: "weekly", priority: 0.5 },
    { path: "/terms", freq: "yearly", priority: 0.3 },
    { path: "/privacy", freq: "yearly", priority: 0.3 },
  ];
  return rows.map((r) => ({
    url: `${base}${r.path}`,
    lastModified: LAST_MODIFIED,
    changeFrequency: r.freq,
    priority: r.priority,
  }));
}
