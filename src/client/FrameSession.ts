// The session of the game framed by another site (itch.io, Newgrounds,
// GameMonetize: OpenWebFrame.ts). There the fl_rt refresh cookie never
// arrives (a cross-site frame), so sign-in runs in a pop-up on our own site
// (edge/src/auth/frameSession.ts), which hands this page a session of its own.
// It lives in this frame's localStorage, which browsers keep apart per
// embedding site, and is sent in the body of /auth/frame/refresh.
//
// Only Auth.ts uses this, and only when openWebFrameSite() is not null: the
// game on our own site keeps its cookie session and never reaches this code.

const STORAGE_KEY = "fl_frame_session";
const SESSION_MESSAGE = "frontliner:frame-session";
const SESSION_RE = /^[A-Za-z0-9_-]{10,64}\.[A-Za-z0-9_-]{20,128}$/;

export function isFrameSessionString(value: unknown): value is string {
  return typeof value === "string" && SESSION_RE.test(value);
}

export function frameSession(): string | null {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return isFrameSessionString(value) ? value : null;
  } catch {
    return null;
  }
}

export function setFrameSession(value: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, value);
  } catch {
    // Storage blocked: the session lasts this page load only.
  }
}

export function clearFrameSession(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing stored.
  }
}

/** Reloads now on the menu, or once a running match is left. */
function reloadWhenNotInGame(): void {
  const inGame = () => document.body.classList.contains("in-game");
  if (!inGame()) {
    window.location.reload();
    return;
  }
  const observer = new MutationObserver(() => {
    if (inGame()) return;
    observer.disconnect();
    window.location.reload();
  });
  observer.observe(document.body, {
    attributes: true,
    attributeFilter: ["class"],
  });
}

/**
 * Opens the sign-in pop-up. Once it hands over a session, stores it and
 * reloads (after the match, if one is running), so the game starts again
 * signed in. False when the browser blocked
 * the pop-up (the caller falls back to opening the site in a new tab).
 */
export function startFrameSignIn(apiBase: string): boolean {
  const popup = window.open(
    `${apiBase}/auth/frame`,
    "frontliner-sign-in",
    "popup,width=480,height=640",
  );
  if (popup === null) return false;
  const onMessage = (event: MessageEvent) => {
    if (event.origin !== window.location.origin) return;
    if (event.source !== popup) return;
    const data = event.data as { type?: unknown; session?: unknown } | null;
    if (data?.type !== SESSION_MESSAGE) return;
    if (!isFrameSessionString(data.session)) return;
    window.removeEventListener("message", onMessage);
    setFrameSession(data.session);
    reloadWhenNotInGame();
  };
  window.addEventListener("message", onMessage);
  return true;
}
