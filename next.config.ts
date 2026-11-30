import type { NextConfig } from "next";

const config: NextConfig = {
  turbopack: { root: import.meta.dirname },
  poweredByHeader: false,
  devIndicators: false,
  // The demo (npm run demo) builds into its own folder so it can run next to the real app.
  distDir: process.env.SPENDCAP_DIST || ".next",
};

export default config;
