// Boot Camp's two device flags (docs/BootCamp.md). Plain localStorage keys,
// not UserSettings' per-player keys: they describe this device's first visit,
// whoever signs in later. Every read and write is wrapped, because storage can
// throw (private mode, a portal iframe with blocked site data) and Boot Camp
// must work without it. Imports nothing, so the homepage, the offer modal and
// the in-game overlay can all share it.
//
// The key strings match DONE_KEY / OFFERED_KEY in hud/BootCamp.ts (checked by
// edge/test/node/bootCampEntry.test.ts); that module stays import-free.

/** Set when the player reaches Boot Camp's end card. */
export const BOOTCAMP_DONE_KEY = "fl_bootcamp_done";
/** Set when the player has been offered Boot Camp, or skipped it. */
export const BOOTCAMP_OFFERED_KEY = "fl_bootcamp_offered";

function read(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function write(key: string): void {
  try {
    localStorage.setItem(key, "1");
  } catch {
    // Storage blocked: nothing to remember, and nothing breaks.
  }
}

export function bootcampDone(): boolean {
  return read(BOOTCAMP_DONE_KEY);
}

export function setBootcampDone(): void {
  write(BOOTCAMP_DONE_KEY);
}

export function bootcampOffered(): boolean {
  return read(BOOTCAMP_OFFERED_KEY);
}

export function setBootcampOffered(): void {
  write(BOOTCAMP_OFFERED_KEY);
}

/** Phase 1 analytics: gtag when the page has it, and the console. */
export function trackBootCamp(
  name: string,
  params: Record<string, unknown> = {},
): void {
  console.debug(`[bootcamp] ${name}`, params);
  try {
    (globalThis as unknown as { gtag?: (...args: unknown[]) => void }).gtag?.(
      "event",
      name,
      params,
    );
  } catch {
    // Analytics never breaks the page.
  }
}
