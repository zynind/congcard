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

/** Re-enables the 3D table when the player explicitly switches back to high graphics. */
export function unblockTable3d(): void {
  blocked = false;
  webgl2 = null;
  try {
    window.sessionStorage.removeItem(BLOCK_KEY);
  } catch {
    // Storage may be denied; the module flag still covers this page.
  }
}

/**
 * Checks for WebGL2 support. Tries hardware-preferred context first and falls back to
 * standard WebGL2 so 3D activates by default; FrameBudget + LagMonitor handle slow frames.
 */
export function canCreateWebGL2(): boolean {
  if (webgl2 !== null) return webgl2;
  try {
    const canvas = document.createElement("canvas");
    const gl =
      canvas.getContext("webgl2", { failIfMajorPerformanceCaveat: true }) ??
      canvas.getContext("webgl2");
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
