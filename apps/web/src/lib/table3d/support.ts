const BLOCK_KEY = "congcard:table3d-off";
let blocked = false;
let webgl2: boolean | null = null;

export function isTable3dBlocked(): boolean {
  if (blocked) return true;
  try {
    blocked = window.sessionStorage.getItem(BLOCK_KEY) === "1";
  } catch {
    // Storage may be denied; the module flag still covers this page.
  }
  return blocked;
}

export function blockTable3d(): void {
  blocked = true;
  try {
    window.sessionStorage.setItem(BLOCK_KEY, "1");
  } catch {
    // Same as above.
  }
}

/** Software renderers count as unsupported: the flat table is faster there. */
export function canCreateWebGL2(): boolean {
  if (webgl2 !== null) return webgl2;
  try {
    const gl = document.createElement("canvas").getContext("webgl2", { failIfMajorPerformanceCaveat: true });
    webgl2 = Boolean(gl);
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    webgl2 = false;
  }
  return webgl2;
}

export function resetTable3dSupport(): void {
  blocked = false;
  webgl2 = null;
}
