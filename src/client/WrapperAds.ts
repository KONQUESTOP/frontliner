// Ads between matches inside a GameMonetize upload.
//
// GameMonetize hosts our wrapper page (scripts/frontliner/buildPortalZip.ts
// --site gamemonetize), which loads their ad SDK and frames the live game.
// The SDK and its video ads live in the wrapper, so the game asks the wrapper
// for an ad with postMessage and waits for the answer:
//
//   game    -> wrapper  { type: "frontliner:ad-request", id }
//   wrapper -> game     { type: "frontliner:ad-done", id }     ad over or none
//   wrapper -> game     { type: "frontliner:ad-pause" }        SDK_GAME_PAUSE
//   wrapper -> game     { type: "frontliner:ad-resume" }       SDK_GAME_START
//
// Pause and resume also arrive for the SDK's own preroll, so the game mutes
// for every ad, as GameMonetize requires. The owner allows these ads only
// between matches (2026-12-02): callers are the solo start, the in-game exit
// and the end-of-match exit, never a running multiplayer match. Nowhere else
// (the open web, CrazyGames, itch.io) does any of this run.

import { openWebFrameSite } from "./OpenWebFrame";
import { setAdPlaying } from "./PortalSettings";

export const AD_REQUEST = "frontliner:ad-request";
export const AD_DONE = "frontliner:ad-done";
export const AD_PAUSE = "frontliner:ad-pause";
export const AD_RESUME = "frontliner:ad-resume";

/** Ceiling on one ad, for a wrapper that never answers. */
export const WRAPPER_AD_DEADLINE_MS = 45_000;

/** Hosts the GameMonetize wrapper is served from. */
const WRAPPER_HOST = /(^|\.)gamemonetize\.(com|co)$/;

export function isWrapperOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return url.protocol === "https:" && WRAPPER_HOST.test(url.hostname);
  } catch {
    return false;
  }
}

export type WrapperMessage =
  | { type: typeof AD_DONE; id: number }
  | { type: typeof AD_PAUSE }
  | { type: typeof AD_RESUME };

/** The wrapper's message, or null for anything else. */
export function parseWrapperMessage(data: unknown): WrapperMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const msg = data as { type?: unknown; id?: unknown };
  if (msg.type === AD_PAUSE || msg.type === AD_RESUME) {
    return { type: msg.type };
  }
  if (
    msg.type === AD_DONE &&
    typeof msg.id === "number" &&
    Number.isSafeInteger(msg.id)
  ) {
    return { type: AD_DONE, id: msg.id };
  }
  return null;
}

let listening = false;
let nextId = 1;
let pending: { id: number; finish: () => void } | null = null;
let inFlight: Promise<void> | null = null;

function onMessage(event: MessageEvent): void {
  if (event.source !== window.parent || !isWrapperOrigin(event.origin)) return;
  const msg = parseWrapperMessage(event.data);
  if (msg === null) return;
  switch (msg.type) {
    case AD_PAUSE:
      setAdPlaying(true);
      return;
    case AD_RESUME:
      setAdPlaying(false);
      return;
    case AD_DONE:
      if (pending !== null && pending.id === msg.id) pending.finish();
      return;
  }
}

/** Whether this page sits in a wrapper that serves ads. */
export function wrapperAdsAvailable(): boolean {
  return openWebFrameSite() === "gamemonetize";
}

/** Starts following the wrapper's pause/resume (call once at startup). */
export function installWrapperAds(): void {
  if (listening || !wrapperAdsAvailable()) return;
  listening = true;
  window.addEventListener("message", onMessage);
}

/**
 * Asks the wrapper for an ad and resolves once it is over, or at once when
 * there is no wrapper. Never rejects. A second call while one ad runs shares
 * it. The game stays muted until the wrapper says the ad is done.
 */
export function requestWrapperAd(): Promise<void> {
  if (!wrapperAdsAvailable()) return Promise.resolve();
  installWrapperAds();
  if (inFlight !== null) return inFlight;
  const id = nextId++;
  inFlight = new Promise<void>((resolve) => {
    const timer = setTimeout(() => finish(), WRAPPER_AD_DEADLINE_MS);
    function finish(): void {
      clearTimeout(timer);
      if (pending?.id === id) pending = null;
      inFlight = null;
      setAdPlaying(false);
      resolve();
    }
    pending = { id, finish };
    try {
      // The payload is a bare request id: nothing private crosses, so any
      // parent may read it. Answers are checked by source and origin above.
      window.parent.postMessage({ type: AD_REQUEST, id }, "*");
    } catch {
      finish();
    }
  });
  return inFlight;
}
