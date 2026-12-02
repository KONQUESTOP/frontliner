// The wrapper page an upload site hosts (built into a zip by
// buildPortalZip.ts): it fills the site's game frame with an iframe of the
// live game, so updates need no new upload.
//
//   itch          itch.io and Newgrounds (one upload works on both: the page
//                 switches the ref to ?ref=newgrounds on a Newgrounds host).
//   gamemonetize  GameMonetize: also loads their ad SDK and bridges it to the
//                 game (src/client/WrapperAds.ts holds the other half).
//
// Node built-ins only; no I/O here, so tests can render and run it.

export type WrapperSite = "itch" | "gamemonetize";

export interface WrapperOptions {
  site: WrapperSite;
  /** Bare origin of the live game, e.g. https://playfrontliner.com */
  origin: string;
  /** GameMonetize's game id (the hash from its dashboard). */
  gameMonetizeId?: string;
}

/** The game's address inside the wrapper for one site. */
export function gameUrl(origin: string, ref: string): string {
  return `${origin}/?ref=${ref}`;
}

/** A GameMonetize game id: their dashboard hash (letters and digits). */
export function isGameMonetizeId(id: string): boolean {
  return /^[A-Za-z0-9]{16,64}$/.test(id);
}

/** A JSON value safe inside an inline <script>. */
function scriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

/**
 * The GameMonetize bridge, run inside the wrapper as
 * `(function (window, document, GAME_ORIGIN, GAME_ID) { ... })`.
 *
 * - Sets window.SDK_OPTIONS and loads https://api.gamemonetize.com/sdk.js
 *   (their documented snippet).
 * - SDK_GAME_PAUSE / SDK_GAME_START (every ad, a preroll included) are
 *   passed to the game, which mutes and unmutes. A game page that loads
 *   while an ad is up says hello and is told to pause.
 * - A game's "frontliner:ad-request" is acked at once, calls
 *   sdk.showBanner(), and is answered with "frontliner:ad-done" once the ad
 *   is over: SETTLE_MS after the SDK resumes (it can chain a second ad), or
 *   when it fails, or when no ad starts within NO_AD_MS (the SDK rate-limits
 *   its ads; its own ad start gives up after about 12 s).
 * - Only messages from the game frame at GAME_ORIGIN count.
 */
export const GAMEMONETIZE_BRIDGE = `
  var NO_AD_MS = 15000;
  var SETTLE_MS = 2500;
  var frame = document.getElementById("game");
  var pendingId = null;
  var adShowing = false;
  var noAdTimer = null;
  var settleTimer = null;

  function toGame(msg) {
    try {
      frame.contentWindow.postMessage(msg, GAME_ORIGIN);
    } catch (e) {}
  }
  function clearTimers() {
    if (noAdTimer !== null) {
      window.clearTimeout(noAdTimer);
      noAdTimer = null;
    }
    if (settleTimer !== null) {
      window.clearTimeout(settleTimer);
      settleTimer = null;
    }
  }
  function adDone() {
    clearTimers();
    if (pendingId !== null) {
      toGame({ type: "frontliner:ad-done", id: pendingId });
      pendingId = null;
    }
  }
  function adOver(settle) {
    if (adShowing) {
      adShowing = false;
      toGame({ type: "frontliner:ad-resume" });
    }
    clearTimers();
    if (settle && pendingId !== null) {
      settleTimer = window.setTimeout(adDone, SETTLE_MS);
    } else {
      adDone();
    }
  }

  window.SDK_OPTIONS = {
    gameId: GAME_ID,
    onEvent: function (a) {
      switch (a && a.name) {
        case "SDK_GAME_PAUSE":
          adShowing = true;
          clearTimers();
          toGame({ type: "frontliner:ad-pause" });
          break;
        case "SDK_GAME_START":
          adOver(true);
          break;
        case "SDK_ERROR":
        case "SDK_BLOCKED":
          adOver(false);
          break;
      }
    },
  };

  window.addEventListener("message", function (e) {
    if (e.source !== frame.contentWindow || e.origin !== GAME_ORIGIN) return;
    var d = e.data;
    if (!d) return;
    if (d.type === "frontliner:hello") {
      if (adShowing) toGame({ type: "frontliner:ad-pause" });
      return;
    }
    if (d.type !== "frontliner:ad-request" || typeof d.id !== "number") {
      return;
    }
    // A newer request replaces one still waiting: answer the old one.
    if (pendingId !== null) {
      toGame({ type: "frontliner:ad-done", id: pendingId });
    }
    pendingId = d.id;
    toGame({ type: "frontliner:ad-ack", id: d.id });
    if (adShowing) return; // an ad is on: its end answers.
    clearTimers();
    var sdk = window.sdk;
    if (!sdk || typeof sdk.showBanner !== "function") {
      adDone();
      return;
    }
    try {
      sdk.showBanner();
    } catch (err) {
      adDone();
      return;
    }
    if (!adShowing && pendingId !== null) {
      noAdTimer = window.setTimeout(adDone, NO_AD_MS);
    }
  });

  (function (a, b, c) {
    var d = a.getElementsByTagName(b)[0];
    a.getElementById(c) ||
      ((a = a.createElement(b)),
      (a.id = c),
      (a.src = "https://api.gamemonetize.com/sdk.js"),
      d.parentNode.insertBefore(a, d));
  })(document, "script", "gamemonetize-sdk");
`;

export function wrapperHtml(opts: WrapperOptions): string {
  const { site, origin } = opts;
  const ref = site === "gamemonetize" ? "gamemonetize" : "itch";
  let script: string;
  if (site === "gamemonetize") {
    const id = opts.gameMonetizeId ?? "";
    if (!isGameMonetizeId(id)) {
      throw new Error(`not a GameMonetize game id: ${JSON.stringify(id)}`);
    }
    script = `(function (window, document, GAME_ORIGIN, GAME_ID) {${GAMEMONETIZE_BRIDGE}})(window, document, ${scriptJson(origin)}, ${scriptJson(id)});`;
  } else {
    // Same upload on Newgrounds: tell the game where it is.
    script = `if (
        /(^|\\.)(newgrounds\\.com|ngfiles\\.com|ungrounded\\.net)$/.test(
          location.hostname,
        )
      ) {
        document.getElementById("game").src = ${scriptJson(gameUrl(origin, "newgrounds"))};
      }`;
  }
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta
      name="viewport"
      content="width=device-width, initial-scale=1, viewport-fit=cover"
    />
    <title>Frontliner</title>
    <style>
      html,
      body {
        margin: 0;
        width: 100%;
        height: 100%;
        overflow: hidden;
        background: #000;
      }
      #loading {
        position: fixed;
        inset: 0;
        display: flex;
        align-items: center;
        justify-content: center;
        color: #9ca3af;
        font: 14px system-ui, -apple-system, "Segoe UI", sans-serif;
      }
      #game {
        position: fixed;
        inset: 0;
        width: 100%;
        height: 100%;
        border: 0;
        display: block;
        background: transparent;
      }
    </style>
  </head>
  <body>
    <div id="loading">Loading Frontliner...</div>
    <iframe
      id="game"
      title="Frontliner"
      src="${gameUrl(origin, ref)}"
      allow="fullscreen; autoplay; clipboard-write"${
        site === "gamemonetize"
          ? `
      referrerpolicy="origin"`
          : ""
      }
      allowfullscreen
      scrolling="no"
    ></iframe>
    <script>
      ${script}
    </script>
  </body>
</html>
`;
}
