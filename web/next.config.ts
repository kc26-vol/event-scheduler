import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";
import type { NextConfig } from "next";
import { join } from "node:path";

const snapshot = process.env.SCHEDULER_LOCAL_SNAPSHOT;
if (process.env.NODE_ENV === "development") {
  initOpenNextCloudflareForDev(
    snapshot
      ? {
          configPath: join(snapshot, "wrangler.json"),
          persist: { path: join(snapshot, "state", "v3") },
          remoteBindings: false,
        }
      : undefined,
  );
}
const config: NextConfig = {
  ...(snapshot ? { experimental: { mcpServer: false } } : {}),
  poweredByHeader: false,
  skipTrailingSlashRedirect: true,
  async redirects() {
    const pages = [
      "sessions",
      "staffing",
      "volunteer-shifts",
      "staffs",
      "mail-campaigns",
      "rooms",
      "venue-maps",
      "groups",
      "categories",
      "overall/:action(manage|assign)",
      "groups/:id/:action(manage|assign)",
      "categories/:key/:action(manage|assign)",
      "algorithm",
      "export",
      "backup",
      "public-api",
      "settings",
      "accounts",
      "response-status",
    ];
    return [
      { source: "/admin/attendance", destination: "/attendance", permanent: true },
      ...pages.map((page) => ({
        source: "/" + page,
        destination: "/admin/" + page.replace(/\(manage\|assign\)/g, ""),
        permanent: true,
      })),
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=(), payment=()",
          },
        ],
      },
      {
        source: "/auth/:provider(github|line)-callback",
        headers: [{ key: "Referrer-Policy", value: "no-referrer" }],
      },
    ];
  },
};
export default config;
