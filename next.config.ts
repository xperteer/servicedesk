import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()" },
  // Fremde Seiten erhalten keinen Verweis auf das eigene Fenster (und umgekehrt).
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "X-Permitted-Cross-Domain-Policies", value: "none" },
  // Wirkt nur über HTTPS; verhindert danach den Rückfall auf unverschlüsselte Verbindungen.
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  // Server-seitige Pakete, die nicht gebündelt werden sollen.
  serverExternalPackages: ["pino", "pino-pretty", "bullmq", "ioredis", "pg", "web-push"],
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // Service Worker (nur Web Push): immer frisch prüfen, damit eine neue Version sofort gilt.
      { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache, no-store, must-revalidate" }, { key: "Service-Worker-Allowed", value: "/" }] },
    ];
  },
};

export default nextConfig;
