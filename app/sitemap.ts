import type { MetadataRoute } from "next";

export default function sitemap(): MetadataRoute.Sitemap {
  const base = "https://www.x403-harbinger.com";
  const rows: Array<{ path: string; freq: MetadataRoute.Sitemap[number]["changeFrequency"]; priority: number }> = [
    { path: "", freq: "daily", priority: 1 },
    { path: "/services", freq: "weekly", priority: 0.92 },
    { path: "/desk", freq: "hourly", priority: 0.95 },
    { path: "/edge", freq: "hourly", priority: 0.9 },
    { path: "/agency", freq: "hourly", priority: 0.9 },
    { path: "/validate", freq: "weekly", priority: 0.85 },
    { path: "/spec", freq: "weekly", priority: 0.8 },
    { path: "/docs", freq: "weekly", priority: 0.8 },
    { path: "/directory", freq: "daily", priority: 0.75 },
    { path: "/crawlers", freq: "weekly", priority: 0.6 },
    { path: "/notify", freq: "weekly", priority: 0.6 },
    { path: "/mail", freq: "weekly", priority: 0.5 },
  ];
  return rows.map((r) => ({
    url: `${base}${r.path}`,
    lastModified: new Date("2026-12-30"),
    changeFrequency: r.freq,
    priority: r.priority,
  }));
}
