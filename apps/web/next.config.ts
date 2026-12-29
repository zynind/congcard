import type { NextConfig } from "next";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";

const require = createRequire(import.meta.url);
const nextPackageDir = path.dirname(require.resolve("next/package.json"));
const turbopackRoot = path.dirname(path.dirname(nextPackageDir));

/** Changes with any file whose name stays the same; see src/lib/asset.ts. */
function assetVersion(): string {
  const names = readdirSync("public", { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name));
  const hash = createHash("sha256");
  for (const name of [...names, "src/app/icon.svg"].sort()) hash.update(name).update(readFileSync(name));
  return hash.digest("hex").slice(0, 8);
}

const nextConfig: NextConfig = {
  env: { ASSET_VERSION: assetVersion() },
  // Without this, `next dev` writes an AGENTS.md. The rules of this repository are tests in test/.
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
