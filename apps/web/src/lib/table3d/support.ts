const BLOCK_KEY = "congcard:table3d-off";
let blocked = false;
let webgl2Strict: boolean | null = null;
let webgl2Relaxed: boolean | null = null;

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
  webgl2Strict = null;
  webgl2Relaxed = null;
  try {
    window.sessionStorage.removeItem(BLOCK_KEY);
  } catch {
    // Storage may be denied; the module flag still covers this page.
  }
}

/**
 * Checks for WebGL2 support. By default refuses software renderers (`failIfMajorPerformanceCaveat`),
 * but when `allowCaveat` is true (user explicitly chose High), falls back to standard WebGL2 so
 * GPUs on Chromium's caveat list can still render 3D while FrameBudget guards frame rate.
 */
export function canCreateWebGL2(allowCaveat = false): boolean {
  if (webgl2Strict === null) {
    try {
      const gl = document.createElement("canvas").getContext("webgl2", { failIfMajorPerformanceCaveat: true });
      webgl2Strict = Boolean(gl);
      gl?.getExtension("WEBGL_lose_context")?.loseContext();
    } catch {
      webgl2Strict = false;
    }
  }
  if (webgl2Strict || !allowCaveat) return webgl2Strict;
  if (webgl2Relaxed === null) {
    try {
      const gl = document.createElement("canvas").getContext("webgl2");
      webgl2Relaxed = Boolean(gl);
      gl?.getExtension("WEBGL_lose_context")?.loseContext();
    } catch {
      webgl2Relaxed = false;
    }
  }
  return webgl2Relaxed;
}

export function resetTable3dSupport(): void {
  blocked = false;
  webgl2Strict = null;
  webgl2Relaxed = null;
}
