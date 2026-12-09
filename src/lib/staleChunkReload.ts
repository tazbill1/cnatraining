/**
 * After a publish, a tab that was already open can ask for a lazy-loaded page
 * file that no longer exists. Reload once to pick up the new version; the
 * timestamp stops a reload loop when the reload does not fix it.
 */
export const STALE_CHUNK_RELOAD_KEY = "stale-chunk-reload-at";
export const STALE_CHUNK_RELOAD_WINDOW_MS = 10_000;

const STALE_CHUNK_PATTERNS = [
  /Failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /Importing a module script failed/i,
];

export function isStaleChunkError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return STALE_CHUNK_PATTERNS.some((pattern) => pattern.test(message));
}

/** Reloads and returns true unless a forced reload already happened within the window. */
export function reloadOnceForStaleChunk(
  reload: () => void = () => window.location.reload(),
  now: number = Date.now(),
): boolean {
  try {
    const last = Number(sessionStorage.getItem(STALE_CHUNK_RELOAD_KEY));
    if (Number.isFinite(last) && last > 0 && now - last < STALE_CHUNK_RELOAD_WINDOW_MS) return false;
    sessionStorage.setItem(STALE_CHUNK_RELOAD_KEY, String(now));
  } catch {
    // Without storage the loop guard cannot work, so let the error surface.
    return false;
  }
  reload();
  return true;
}

export function installStaleChunkReload(target: Window = window, reload?: () => void): void {
  target.addEventListener("vite:preloadError", (event) => {
    // Handled: stop Vite from rethrowing while the page reloads.
    if (reloadOnceForStaleChunk(reload)) event.preventDefault();
  });
}
