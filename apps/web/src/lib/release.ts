const RELOADED_AT = "congcard:reloaded-at";
const RELOAD_AGAIN_MS = 60_000;

function siteFiles(page: Document): Set<string> {
  const files = new Set<string>();
  for (const element of page.querySelectorAll("script[src], link[rel=stylesheet]")) {
    const address = element.getAttribute("src") ?? element.getAttribute("href") ?? "";
    // The host in front of the site may add scripts of its own.
    if (address.startsWith("/_next/static/")) files.add(address);
  }
  return files;
}

/**
 * Whether the server has other scripts or styles than this tab. Their names change with their contents, so a
 * release that leaves the site as it was does not count.
 */
export async function hasNewRelease(): Promise<boolean> {
  // The page that this tab was opened with; since then the address may have changed without loading another one.
  const [opened] = performance.getEntriesByType("navigation");
  if (!opened || process.env.NODE_ENV === "development") return false;
  const response = await fetch(opened.name, { cache: "no-store" });
  if (!response.ok) return false;
  const loaded = siteFiles(document);
  const current = siteFiles(new DOMParser().parseFromString(await response.text(), "text/html"));
  return [...current].some((file) => !loaded.has(file));
}

/**
 * For a part of the page that did not load. A release removes the files of the one before it, and loading the page
 * again gets the new ones. The connection just drops, so the seat waits for the player.
 */
export function reloadForMissingPart(error: unknown): Promise<never> {
  try {
    const now = Date.now();
    if (now - Number(sessionStorage.getItem(RELOADED_AT)) < RELOAD_AGAIN_MS) return Promise.reject(error);
    sessionStorage.setItem(RELOADED_AT, String(now));
  } catch {
    // Without storage nothing would stop it from reloading forever.
    return Promise.reject(error);
  }
  window.location.reload();
  return new Promise(() => {});
}
