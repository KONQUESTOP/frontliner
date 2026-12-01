/**
 * The menu has been reported usable (Main.ts, the portal loadingStop). Until
 * then background work waits: game portals time the page from loadingStart to
 * loadingStop, and the prefetches (the game client and every modal, about 70
 * chunks) and the menu audio used to land inside that window, on the main
 * thread and on the network. A page that never reports it (a direct game URL
 * that skips the menu, an error before it) still runs the work after
 * MENU_READY_FALLBACK_MS.
 */
let menuReadyResolve: (() => void) | null = null;
const menuReady = new Promise<void>((resolve) => {
  menuReadyResolve = resolve;
});
const MENU_READY_FALLBACK_MS = 8000;
let fallbackArmed = false;

export function markMenuReady(): void {
  menuReadyResolve?.();
  menuReadyResolve = null;
}

function armFallback(): void {
  if (fallbackArmed) return;
  fallbackArmed = true;
  setTimeout(markMenuReady, MENU_READY_FALLBACK_MS);
}

/**
 * Runs `task` once the page has loaded, the menu is ready and the browser is
 * idle, for background work that shouldn't compete with the page's own load.
 * Safari has no requestIdleCallback, so there it waits a second instead.
 */
export function whenPageIdle(task: () => void): void {
  armFallback();
  const whenIdle = () => {
    void menuReady.then(() => {
      if ("requestIdleCallback" in window) {
        requestIdleCallback(task, { timeout: 5000 });
      } else {
        setTimeout(task, 1000);
      }
    });
  };
  if (document.readyState === "complete") {
    whenIdle();
  } else {
    window.addEventListener("load", whenIdle, { once: true });
  }
}
