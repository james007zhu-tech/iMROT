import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

const nextConfig: NextConfig = {
  devIndicators: false, // the trial system runs `next dev`; its badge covered the page on a phone
  // 2026-12-22: the server's build ran out of its 2 GB heap ("Creating an optimized production build" → heap out of
  // memory) and the system fell back to `next dev`. With a plugin's webpack config (next-intl) Next compiles server,
  // client and edge in ONE process; the build worker gives each its own, and the memory option frees what webpack keeps.
  experimental: { serverActions: { bodySizeLimit: "10mb" }, webpackBuildWorker: true, webpackMemoryOptimizations: true, serverSourceMaps: false },
  productionBrowserSourceMaps: false,
  // The build keeps no webpack cache: writing it was what took the compile over the limit, and a release builds from clean anyway.
  webpack: (config, { dev }) => { if (!dev) config.cache = false; return config; },
  // The AWS server is small (1 GB): the type check alone took over 12 minutes of swapping there. Types are checked
  // before every release (tsc + the test run), so the server's build leaves that step out when told to.
  typescript: { ignoreBuildErrors: process.env.BUILD_SKIP_TYPECHECK === "1" },
};

export default withNextIntl(nextConfig);
