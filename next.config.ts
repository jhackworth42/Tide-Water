import type { NextConfig } from "next";

const config: NextConfig = {
  agentRules: false,
  experimental: { agentUpgrade: false },
  serverExternalPackages: ["@electric-sql/pglite", "pg"],
  // `next build` and `next dev` would otherwise fight over one output folder on this machine.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  devIndicators: false,
  allowedDevOrigins: ["127.0.0.1", "localhost"],
};

export default config;
