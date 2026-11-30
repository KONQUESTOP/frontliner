// A page opened before a deploy still names the old build's lazy chunks
// (modals, editors, the game client). The deploy replaced those files, so
// the import fails and the click that needed it silently does nothing.
// Reload once to pick up the new build, never during a game (that would drop
// the player) and at most once a minute (a chunk that is really missing must
// not loop).

const KEY = "fl-stale-chunk-reload";
const MIN_GAP_MS = 60_000;

const CHUNK_ERROR =
  /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS/i;

export function isStaleChunkError(reason: unknown): boolean {
  const text =
    reason instanceof Error
      ? `${reason.name}: ${reason.message}`
      : String(reason ?? "");
  return CHUNK_ERROR.test(text);
}

export function reloadForStaleChunk(
  now: number = Date.now(),
  win: Window = window,
): boolean {
  if (win.document.body?.classList.contains("in-game")) return false;
  let last = 0;
  try {
    last = Number(win.sessionStorage.getItem(KEY) ?? 0) || 0;
  } catch {
    // Storage blocked: still reload, the gap below cannot be kept.
  }
  if (now - last < MIN_GAP_MS) return false;
  try {
    win.sessionStorage.setItem(KEY, String(now));
  } catch {
    // ignore
  }
  win.location.reload();
  return true;
}

export function installStaleChunkReload(win: Window = window): void {
  win.addEventListener("vite:preloadError", (e) => {
    const reason = (e as Event & { payload?: unknown }).payload;
    if (reloadForStaleChunk(Date.now(), win)) e.preventDefault();
    else console.warn("lazy chunk failed to load", reason);
  });
  win.addEventListener("unhandledrejection", (e) => {
    if (isStaleChunkError(e.reason)) reloadForStaleChunk(Date.now(), win);
  });
}
