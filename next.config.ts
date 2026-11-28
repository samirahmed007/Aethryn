import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // `pg` must stay a real CommonJS dependency (Neon/Supabase/Railway all need it).
  // `pglite` is only loaded when no DATABASE_URL is configured.
  serverExternalPackages: ["pg", "sharp", "systray2", "@electric-sql/pglite"],
  outputFileTracingIncludes: {
    // The runtime applies migrations from disk, so the SQL folder has to travel with the bundle.
    "/**": ["./drizzle/**/*.sql", "./drizzle/**/*.json"],
  },
  async headers() {
    const cors = [
      { key: "Access-Control-Allow-Origin", value: "*" },
      { key: "Access-Control-Allow-Methods", value: "GET,POST,PUT,PATCH,DELETE,OPTIONS" },
      { key: "Access-Control-Allow-Headers", value: "*" },
    ];
    return [
      { source: "/v1/:path*", headers: cors },
      { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache" }, { key: "Service-Worker-Allowed", value: "/" }] },
    ];
  },
};

export default nextConfig;
