import type { NextConfig } from "next";
import { createRequire } from "node:module";
import path from "node:path";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";

const require = createRequire(import.meta.url);
const nextPackageDir = path.dirname(require.resolve("next/package.json"));
const turbopackRoot = path.dirname(path.dirname(nextPackageDir));

const nextConfig: NextConfig = {
  // AGENTS.md is written by hand; `next dev` would add its own sections on every start.
  agentRules: false,
  experimental: {
    agentUpgrade: false,
    optimizePackageImports: ["lucide-react"]
  },
  turbopack: {
    root: turbopackRoot
  },
  transpilePackages: ["@congcard/shared"]
};

/**
 * The build is plain files in `out/`, without a Next.js server. One page serves every room, so whatever
 * serves the files has to answer /room/CODE with /room: scripts/serve.ts in production, a rewrite in development.
 */
export default (phase: string): NextConfig =>
  phase === PHASE_DEVELOPMENT_SERVER
    ? { ...nextConfig, rewrites: async () => [{ source: "/room/:code", destination: "/room" }] }
    : { ...nextConfig, output: "export" };
