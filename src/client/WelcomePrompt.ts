import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { WELCOME_BONUS_CAPS } from "@openfront/shared/FrontlinerWelcome";
import { hasLinkedIdentity } from "./AccountIdentity";
import { isFrontlinerApi } from "./FrontlinerFlag";
import { gamePortal } from "./GamePortal";

// The "Sign in and get 3,000 CAPS" prompt for guests, and the one-time
// "+3,000 CAPS" toast once the server has paid the welcome bonus
// (edge/src/core/economy/welcome.ts). This module is on the homepage, so it
// only schedules: the modal and the toast live in WelcomeSignIn.ts, loaded
// with import() when one of them shows.
//
// The prompt shows a few seconds after a guest lands, never over a game,
// at most once per browser session and once a day (localStorage; without
// storage it still shows at most once per page). The desktop nav's
// "Sign in · +3,000 CAPS" chip opens it again any time.

export const WELCOME_PROMPT_DELAY_MS = 3_000;
export const WELCOME_PROMPT_EVERY_MS = 86_400_000;
/** The toast only celebrates a bonus paid this recently. */
export const WELCOME_TOAST_WINDOW_MS = 86_400_000;

const LAST_SHOWN_KEY = "fl_welcome_prompt_at";
const SESSION_KEY = "fl_welcome_prompt_seen";
const TOAST_KEY = "fl_welcome_toast_at";

export { WELCOME_BONUS_CAPS };

/** The bonus as players read it ("3,000"). */
export function welcomeBonusText(caps: number = WELCOME_BONUS_CAPS): string {
  return caps.toLocaleString("en-US");
}

/** No linked identity: what the prompt and the chip call a guest. */
export function isGuest(response: UserMeResponse | false | null): boolean {
  if (response === null) return false;
  if (response === false) return true;
  return !hasLinkedIdentity(response.user);
}

/** Whether the prompt may open now (pure). */
export function welcomePromptDue(
  lastShownAt: number | null,
  seenThisSession: boolean,
  now: number,
): boolean {
  if (seenThisSession) return false;
  if (lastShownAt === null || !Number.isFinite(lastShownAt)) return true;
  return now - lastShownAt >= WELCOME_PROMPT_EVERY_MS || now < lastShownAt;
}

type WelcomeBonus = { caps: number; at: number } | null | undefined;

/** Whether the "+3,000 CAPS" toast is due for this response (pure). */
export function welcomeToastDue(
  bonus: WelcomeBonus,
  toastShownFor: string | null,
  now: number,
): boolean {
  if (!bonus || bonus.caps <= 0) return false;
  if (toastShownFor === String(bonus.at)) return false;
  return now - bonus.at < WELCOME_TOAST_WINDOW_MS && now >= bonus.at - 60_000;
}

function readLocal(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeLocal(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function readSession(key: string): boolean {
  try {
    return sessionStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function writeSession(key: string): void {
  try {
    sessionStorage.setItem(key, "1");
  } catch {
    // No storage: the per-page flag below still holds.
  }
}

/** Whether the prompt and the chip apply here at all (Frontliner, no portal). */
export function welcomePromptAvailable(): boolean {
  // On a game portal (CrazyGames) the portal owns sign-in: no Discord prompt.
  return isFrontlinerApi() && !gamePortal.isOnGamePortal();
}

/** Opens the sign-in prompt (the chip, or the timer). */
export function openWelcomeSignIn(): void {
  void import("./WelcomeSignIn").then(
    (m) => m.showWelcomeSignIn(),
    (e) => console.warn("welcome sign-in failed to load", e),
  );
}

let started = false;
let shownThisPage = false;
let timer: ReturnType<typeof setTimeout> | null = null;
let latest: UserMeResponse | false | null = null;

function inGame(): boolean {
  return document.body.classList.contains("in-game");
}

function onTimer(): void {
  timer = null;
  if (shownThisPage || !isGuest(latest)) return;
  // Never over a game: the next visit (or the chip) gets another chance.
  if (inGame()) return;
  // A brand-new player's Boot Camp offer (BootCampOffer.ts) goes first: try
  // again once it has been answered (Start leads into a game, see above).
  if (document.querySelector("boot-camp-offer") !== null) {
    timer = setTimeout(onTimer, WELCOME_PROMPT_DELAY_MS);
    return;
  }
  const last = Number(readLocal(LAST_SHOWN_KEY) ?? NaN);
  const now = Date.now();
  if (
    !welcomePromptDue(
      Number.isFinite(last) ? last : null,
      readSession(SESSION_KEY),
      now,
    )
  ) {
    return;
  }
  shownThisPage = true;
  writeSession(SESSION_KEY);
  writeLocal(LAST_SHOWN_KEY, String(now));
  openWelcomeSignIn();
}

function onUserMe(response: UserMeResponse | false): void {
  latest = response;
  if (isGuest(response)) {
    if (!shownThisPage && timer === null) {
      timer = setTimeout(onTimer, WELCOME_PROMPT_DELAY_MS);
    }
    return;
  }
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
  const bonus =
    response === false ? null : response.player.frontliner?.welcomeBonus;
  const now = Date.now();
  if (!welcomeToastDue(bonus, readLocal(TOAST_KEY), now) || !bonus) return;
  // Without storage the toast could repeat on every load, so it then only
  // celebrates a bonus paid in the last few minutes.
  if (!writeLocal(TOAST_KEY, String(bonus.at)) && now - bonus.at > 5 * 60_000) {
    return;
  }
  void import("./WelcomeSignIn").then(
    (m) => m.celebrateWelcomeBonus(bonus.caps),
    (e) => console.warn("welcome toast failed to load", e),
  );
}

/** Starts listening for userMeResponse (call before the first broadcast). */
export function startWelcomePrompt(): void {
  if (started || !welcomePromptAvailable()) return;
  started = true;
  document.addEventListener("userMeResponse", (event) => {
    onUserMe((event as CustomEvent<UserMeResponse | false>).detail);
  });
}
