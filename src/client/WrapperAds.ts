// Ads between matches inside a GameMonetize upload.
//
// GameMonetize hosts our wrapper page (scripts/frontliner/buildPortalZip.ts
// --site gamemonetize), which loads their ad SDK and frames the live game.
// The SDK and its video ads live in the wrapper, so the game asks the wrapper
// for an ad with postMessage and waits for the answer:
//
//   game    -> wrapper  { type: "frontliner:hello" }           on load
//   game    -> wrapper  { type: "frontliner:ad-request", id }
//   wrapper -> game     { type: "frontliner:ad-ack", id }      request seen
//   wrapper -> game     { type: "frontliner:ad-done", id }     ad over or none
//   wrapper -> game     { type: "frontliner:ad-pause" }        SDK_GAME_PAUSE
//   wrapper -> game     { type: "frontliner:ad-resume" }       SDK_GAME_START
//
// Pause and resume also arrive for the SDK's own ads (a preroll), and the
// wrapper repeats a pause in answer to hello, so a page loaded under an ad
// mutes too, as GameMonetize requires. A parent that doesn't ack is not our
// wrapper: the game goes on after ACK_MS. The owner allows these ads only
// between matches (2026-12-02): callers are the solo start, the in-game exit
// of a player already out, and the end-of-match exit, never a running match.
// Nowhere else (the open web, CrazyGames, itch.io) does any of this run.

import { openWebFrameSite } from "./OpenWebFrame";
import { setAdPlaying } from "./PortalSettings";

export const AD_REQUEST = "frontliner:ad-request";
export const AD_DONE = "frontliner:ad-done";
export const AD_PAUSE = "frontliner:ad-pause";
export const AD_RESUME = "frontliner:ad-resume";
export const AD_ACK = "frontliner:ad-ack";
export const HELLO = "frontliner:hello";

/** How long a parent has to ack a request before we go on without an ad. */
export const ACK_MS = 2_000;
/** After the ack, how long to wait for the ad (the wrapper answers by 18 s). */
export const WRAPPER_AD_DEADLINE_MS = 30_000;
/** Ceiling on the whole wait, ad playing or not (a wrapper that died). */
export const WRAPPER_AD_MAX_MS = 180_000;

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
  | { type: typeof AD_ACK; id: number }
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
    (msg.type === AD_DONE || msg.type === AD_ACK) &&
    typeof msg.id === "number" &&
    Number.isSafeInteger(msg.id)
  ) {
    return { type: msg.type, id: msg.id };
  }
  return null;
}

let listening = false;
let nextId = 1;
/** An ad is on screen (between the wrapper's pause and resume). */
let adShowing = false;
let pending: {
  id: number;
  acked: () => void;
  showing: () => void;
  finish: () => void;
} | null = null;
let inFlight: Promise<void> | null = null;

function onMessage(event: MessageEvent): void {
  if (event.source !== window.parent || !isWrapperOrigin(event.origin)) return;
  const msg = parseWrapperMessage(event.data);
  if (msg === null) return;
  switch (msg.type) {
    case AD_PAUSE:
      adShowing = true;
      setAdPlaying(true);
      pending?.showing();
      return;
    case AD_RESUME:
      adShowing = false;
      setAdPlaying(false);
      return;
    case AD_ACK:
      if (pending !== null && pending.id === msg.id) pending.acked();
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

/** Starts following the wrapper's pause/resume (call once, early). */
export function installWrapperAds(): void {
  if (listening || !wrapperAdsAvailable()) return;
  listening = true;
  window.addEventListener("message", onMessage);
  // The wrapper answers with a pause if an ad is already on screen.
  post({ type: HELLO });
}

function post(msg: object): boolean {
  try {
    // Nothing private crosses (a type and a request id), so any parent may
    // read it. Answers are checked by source and origin in onMessage.
    window.parent.postMessage(msg, "*");
    return true;
  } catch {
    return false;
  }
}

/**
 * Asks the wrapper for an ad and resolves once it is over, or at once when
 * there is no wrapper. Never rejects. A second call while one ad runs shares
 * it. Only the wrapper's resume unmutes: an ad still on screen keeps the
 * caller waiting (up to WRAPPER_AD_MAX_MS).
 */
export function requestWrapperAd(): Promise<void> {
  if (!wrapperAdsAvailable()) return Promise.resolve();
  installWrapperAds();
  if (inFlight !== null) return inFlight;
  const id = nextId++;
  inFlight = new Promise<void>((resolve) => {
    let timer = setTimeout(() => finish(), ACK_MS);
    const ceiling = setTimeout(() => finish(true), WRAPPER_AD_MAX_MS);
    const rearm = () => {
      clearTimeout(timer);
      timer = setTimeout(onDeadline, WRAPPER_AD_DEADLINE_MS);
    };
    function onDeadline(): void {
      if (adShowing) rearm();
      else finish();
    }
    function finish(giveUp = false): void {
      clearTimeout(timer);
      clearTimeout(ceiling);
      if (pending?.id === id) pending = null;
      inFlight = null;
      if (giveUp) {
        adShowing = false;
        setAdPlaying(false);
      }
      resolve();
    }
    pending = { id, acked: rearm, showing: rearm, finish: () => finish() };
    if (!post({ type: AD_REQUEST, id })) finish();
  });
  return inFlight;
}
