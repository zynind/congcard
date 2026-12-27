/**
 * The address of a file in public/. Browsers may keep these files for hours, so the address changes with their
 * contents; next.config.ts makes the version. Files that the bundler names, like scripts and styles, need no version.
 */
export function asset(path: `/${string}`): string {
  const version = process.env.ASSET_VERSION;
  return version ? `${path}?v=${version}` : path;
}
