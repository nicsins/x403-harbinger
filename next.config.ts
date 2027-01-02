import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  webpack(config) {
    config.resolve.extensionAlias = {
      ".js": [".ts", ".tsx", ".js"],
      ...(config.resolve.extensionAlias ?? {}),
    };
    return config;
  },
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [{ key: "X-Content-Type-Options", value: "nosniff" }],
      },
    ];
  },
  async rewrites() {
    return [
      { source: "/.well-known/harbinger", destination: "/api/harbinger" },
      { source: "/.well-known/x403.json", destination: "/api/x403" },
      { source: "/v1/stream", destination: "/api/v1/stream" },
      { source: "/v1/index", destination: "/api/v1/index" },
      { source: "/v1/watches", destination: "/api/v1/watches" },
      { source: "/v1/fired", destination: "/api/v1/fired" },
      { source: "/v1/fired/selftest", destination: "/api/v1/fired/selftest" },
      { source: "/v1/hooks", destination: "/api/v1/hooks" },
      { source: "/v1/agency", destination: "/api/v1/agency" },
      { source: "/v1/patrol", destination: "/api/v1/patrol" },
      { source: "/v1/tape", destination: "/api/v1/tape" },
      { source: "/v1/context", destination: "/api/v1/context" },
      { source: "/v1/catalog/cards", destination: "/api/v1/catalog/cards" },
      { source: "/v1/rails/agentmail", destination: "/api/v1/agentmail" },
      { source: "/v1/notify-human", destination: "/api/v1/notify-human" },
      { source: "/v1/notify-human/recipients", destination: "/api/v1/notify-human/recipients" },
      { source: "/v1/notify-human/confirm", destination: "/api/v1/notify-human/confirm" },
      { source: "/v1/notify-human/unsubscribe", destination: "/api/v1/notify-human/unsubscribe" },
      { source: "/v1/notify-human/stub-outbox", destination: "/api/v1/notify-human/stub-outbox" },
    ];
  },
};

export default nextConfig;
