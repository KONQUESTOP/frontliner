// Frontliner on GameMonetize: the upload is a wrapper page that loads
// GameMonetize's ad SDK and frames the live game (scripts/frontliner/
// portalWrapper.ts); the game asks the wrapper for an ad between matches
// (src/client/WrapperAds.ts); the Worker lets GameMonetize's partner sites
// frame those page loads (edge/src/embedFraming.ts).

import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GAMEMONETIZE_BRIDGE,
  gameUrl,
  isGameMonetizeId,
  wrapperHtml,
} from "../../../scripts/frontliner/portalWrapper";
import {
  type FrameContext,
  openWebFrameSiteOf,
} from "../../../src/client/OpenWebFrame";
import {
  isPagePath,
  openFrameAncestors,
  opensFraming,
  withEmbedFraming,
} from "../../src/embedFraming";

const GAME_ORIGIN = "https://playfrontliner.com";
const WRAPPER_ORIGIN = "https://html5.gamemonetize.co";
const GM_ID = "0123456789abcdef0123456789abcdef";

const frame = (over: Partial<FrameContext>): FrameContext => ({
  framed: true,
  ancestors: [],
  referrer: "",
  search: "",
  remembered: null,
  ...over,
});

describe("GameMonetize frame detection", () => {
  it("reads the wrapper's ref, and never at top level", () => {
    expect(openWebFrameSiteOf(frame({ search: "?ref=gamemonetize" }))).toBe(
      "gamemonetize",
    );
    expect(
      openWebFrameSiteOf(frame({ framed: false, search: "?ref=gamemonetize" })),
    ).toBeNull();
  });

  it("knows GameMonetize's hosts among the framing origins", () => {
    expect(
      openWebFrameSiteOf(
        frame({ ancestors: [WRAPPER_ORIGIN, "https://some-partner.example"] }),
      ),
    ).toBe("gamemonetize");
    expect(
      openWebFrameSiteOf(
        frame({ ancestors: undefined, referrer: "https://gamemonetize.com/x" }),
      ),
    ).toBe("gamemonetize");
    expect(
      openWebFrameSiteOf(frame({ ancestors: ["https://notgamemonetize.co"] })),
    ).toBeNull();
  });

  it("remembers the site across in-frame navigations", () => {
    expect(openWebFrameSiteOf(frame({ remembered: "gamemonetize" }))).toBe(
      "gamemonetize",
    );
  });
});

describe("wrapper page", () => {
  it("frames the game with ?ref=gamemonetize and loads the SDK with the id", () => {
    const html = wrapperHtml({
      site: "gamemonetize",
      origin: GAME_ORIGIN,
      gameMonetizeId: GM_ID,
    });
    expect(html).toContain(`src="${gameUrl(GAME_ORIGIN, "gamemonetize")}"`);
    expect(html).toContain("https://api.gamemonetize.com/sdk.js");
    expect(html).toContain(`"${GM_ID}"`);
    expect(html).toContain(JSON.stringify(GAME_ORIGIN));
  });

  it("refuses a missing or malformed game id", () => {
    expect(() =>
      wrapperHtml({ site: "gamemonetize", origin: GAME_ORIGIN }),
    ).toThrow();
    expect(() =>
      wrapperHtml({
        site: "gamemonetize",
        origin: GAME_ORIGIN,
        gameMonetizeId: '"></script><script>alert(1)</script>',
      }),
    ).toThrow();
    expect(isGameMonetizeId(GM_ID)).toBe(true);
    expect(isGameMonetizeId("short")).toBe(false);
  });

  it("keeps the itch.io / Newgrounds page free of any ad SDK", () => {
    const html = wrapperHtml({ site: "itch", origin: GAME_ORIGIN });
    expect(html).toContain(`src="${gameUrl(GAME_ORIGIN, "itch")}"`);
    expect(html).toContain(gameUrl(GAME_ORIGIN, "newgrounds"));
    expect(html).not.toContain("gamemonetize");
  });
});

// Runs the wrapper's bridge against a fake page and SDK.
function runBridge() {
  const toGame: unknown[] = [];
  const gameWindow = {
    postMessage: (msg: unknown, origin: string) => {
      expect(origin).toBe(GAME_ORIGIN);
      toGame.push(msg);
    },
  };
  let onMessage:
    | ((e: { source: unknown; origin: string; data: unknown }) => void)
    | null = null;
  const inserted: { id?: string; src?: string }[] = [];
  const win: Record<string, unknown> = {
    addEventListener: (type: string, fn: typeof onMessage) => {
      if (type === "message") onMessage = fn;
    },
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (t: ReturnType<typeof setTimeout>) => clearTimeout(t),
  };
  const doc = {
    getElementById: (id: string) =>
      id === "game"
        ? { contentWindow: gameWindow }
        : (inserted.find((s) => s.id === id) ?? null),
    getElementsByTagName: () => [
      {
        parentNode: { insertBefore: (s: { id?: string }) => inserted.push(s) },
      },
    ],
    createElement: () => ({}),
  };
  // As the wrapper runs it: (function (window, document, GAME_ORIGIN, GAME_ID) {...}).
  runInNewContext(
    `(function (window, document, GAME_ORIGIN, GAME_ID) {${GAMEMONETIZE_BRIDGE}})`,
  )(win, doc, GAME_ORIGIN, GM_ID);
  const options = win.SDK_OPTIONS as {
    gameId: string;
    onEvent: (a: { name: string }) => void;
  };
  const sdkEvent = (name: string) => options.onEvent({ name });
  const fromGame = (
    data: unknown,
    origin = GAME_ORIGIN,
    source: unknown = gameWindow,
  ) => onMessage!({ source, origin, data });
  return { win, toGame, inserted, options, sdkEvent, fromGame };
}

describe("wrapper bridge", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("loads GameMonetize's SDK with our game id", () => {
    const { inserted, options } = runBridge();
    expect(options.gameId).toBe(GM_ID);
    expect(inserted).toEqual([
      { id: "gamemonetize-sdk", src: "https://api.gamemonetize.com/sdk.js" },
    ]);
  });

  it("shows an ad on request, mutes the game, and answers when it ends", () => {
    const b = runBridge();
    const showBanner = vi.fn(() => b.sdkEvent("SDK_GAME_PAUSE"));
    b.win.sdk = { showBanner };
    b.fromGame({ type: "frontliner:ad-request", id: 7 });
    expect(showBanner).toHaveBeenCalledOnce();
    expect(b.toGame).toEqual([{ type: "frontliner:ad-pause" }]);
    vi.advanceTimersByTime(30_000); // a long creative: no early answer
    expect(b.toGame).toHaveLength(1);
    b.sdkEvent("SDK_GAME_START");
    expect(b.toGame).toEqual([
      { type: "frontliner:ad-pause" },
      { type: "frontliner:ad-resume" },
      { type: "frontliner:ad-done", id: 7 },
    ]);
  });

  it("answers at once without an SDK (ad blocker) or when the SDK throws", () => {
    const b = runBridge();
    b.fromGame({ type: "frontliner:ad-request", id: 1 });
    b.win.sdk = {
      showBanner: () => {
        throw new Error("boom");
      },
    };
    b.fromGame({ type: "frontliner:ad-request", id: 2 });
    expect(b.toGame).toEqual([
      { type: "frontliner:ad-done", id: 1 },
      { type: "frontliner:ad-done", id: 2 },
    ]);
  });

  it("answers after a short wait when the SDK skips the ad (rate limit)", () => {
    const b = runBridge();
    b.win.sdk = { showBanner: vi.fn() };
    b.fromGame({ type: "frontliner:ad-request", id: 3 });
    vi.advanceTimersByTime(3_999);
    expect(b.toGame).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(b.toGame).toEqual([{ type: "frontliner:ad-done", id: 3 }]);
  });

  it("passes the preroll's pause and resume on, and lets it answer a request", () => {
    const b = runBridge();
    const showBanner = vi.fn();
    b.win.sdk = { showBanner };
    b.sdkEvent("SDK_GAME_PAUSE");
    b.fromGame({ type: "frontliner:ad-request", id: 4 });
    expect(showBanner).not.toHaveBeenCalled();
    b.sdkEvent("SDK_BLOCKED");
    expect(b.toGame).toEqual([
      { type: "frontliner:ad-pause" },
      { type: "frontliner:ad-resume" },
      { type: "frontliner:ad-done", id: 4 },
    ]);
  });

  it("ignores messages from other frames, origins or shapes", () => {
    const b = runBridge();
    const showBanner = vi.fn();
    b.win.sdk = { showBanner };
    b.fromGame(
      { type: "frontliner:ad-request", id: 5 },
      "https://evil.example",
    );
    b.fromGame({ type: "frontliner:ad-request", id: 5 }, GAME_ORIGIN, {});
    b.fromGame({ type: "frontliner:ad-request", id: "5" });
    b.fromGame(null);
    expect(showBanner).not.toHaveBeenCalled();
    expect(b.toGame).toEqual([]);
  });
});

describe("game side (WrapperAds)", () => {
  let site: string | null;
  const setAdPlaying = vi.fn();
  let posted: unknown[];
  let listener: ((e: MessageEvent) => void) | null;
  const parent = {
    postMessage: (msg: unknown) => posted.push(msg),
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
    site = "gamemonetize";
    posted = [];
    listener = null;
    setAdPlaying.mockClear();
    vi.doMock("../../../src/client/OpenWebFrame", () => ({
      openWebFrameSite: () => site,
    }));
    vi.doMock("../../../src/client/PortalSettings", () => ({ setAdPlaying }));
    vi.stubGlobal("window", {
      parent,
      addEventListener: (type: string, fn: (e: MessageEvent) => void) => {
        if (type === "message") listener = fn;
      },
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.doUnmock("../../../src/client/OpenWebFrame");
    vi.doUnmock("../../../src/client/PortalSettings");
  });

  const load = () => import("../../../src/client/WrapperAds");
  const fromWrapper = (
    data: unknown,
    origin = WRAPPER_ORIGIN,
    source: unknown = parent,
  ) => listener!({ data, origin, source } as unknown as MessageEvent);

  it("resolves at once outside GameMonetize, posting nothing", async () => {
    site = "itch";
    const ads = await load();
    await ads.requestWrapperAd();
    expect(posted).toEqual([]);
  });

  it("waits for the wrapper's answer to its own request", async () => {
    const ads = await load();
    let done = false;
    const p = ads.requestWrapperAd().then(() => (done = true));
    expect(posted).toEqual([{ type: ads.AD_REQUEST, id: 1 }]);
    fromWrapper({ type: ads.AD_PAUSE });
    expect(setAdPlaying).toHaveBeenLastCalledWith(true);
    fromWrapper({ type: ads.AD_DONE, id: 99 }); // not ours
    await Promise.resolve();
    expect(done).toBe(false);
    fromWrapper({ type: ads.AD_DONE, id: 1 });
    await p;
    expect(setAdPlaying).toHaveBeenLastCalledWith(false);
  });

  it("shares one ad between overlapping calls", async () => {
    const ads = await load();
    const a = ads.requestWrapperAd();
    const b = ads.requestWrapperAd();
    expect(a).toBe(b);
    expect(posted).toHaveLength(1);
    fromWrapper({ type: ads.AD_DONE, id: 1 });
    await a;
  });

  it("gives up after the deadline and unmutes", async () => {
    const ads = await load();
    const p = ads.requestWrapperAd();
    fromWrapper({ type: ads.AD_PAUSE });
    vi.advanceTimersByTime(ads.WRAPPER_AD_DEADLINE_MS);
    await p;
    expect(setAdPlaying).toHaveBeenLastCalledWith(false);
  });

  it("ignores messages that are not from the GameMonetize wrapper", async () => {
    const ads = await load();
    ads.installWrapperAds();
    fromWrapper({ type: ads.AD_PAUSE }, "https://evil.example");
    fromWrapper({ type: ads.AD_PAUSE }, "http://html5.gamemonetize.co");
    fromWrapper({ type: ads.AD_PAUSE }, WRAPPER_ORIGIN, {});
    fromWrapper({ type: "something" });
    expect(setAdPlaying).not.toHaveBeenCalled();
    expect(ads.isWrapperOrigin(WRAPPER_ORIGIN)).toBe(true);
    expect(ads.isWrapperOrigin("https://gamemonetize.co.evil.example")).toBe(
      false,
    );
  });
});

describe("Worker framing for GameMonetize", () => {
  const CSP =
    "default-src 'self'; frame-ancestors 'self' https://crazygames.com; object-src 'none'";
  const req = (
    path: string,
    headers: Record<string, string> = {},
    method = "GET",
  ) => new Request(`${GAME_ORIGIN}${path}`, { method, headers });

  it("opens framing for the wrapper's first load", () => {
    expect(opensFraming(req("/?ref=gamemonetize"))).toBe(true);
    expect(opensFraming(req("/index.html?ref=gamemonetize"))).toBe(true);
    expect(opensFraming(req("/?ref=itch"))).toBe(false);
    expect(opensFraming(req("/"))).toBe(false);
    expect(opensFraming(req("/?ref=gamemonetize", {}, "POST"))).toBe(false);
  });

  it("opens framing for our own page navigating inside its frame", () => {
    const inFrame = {
      "sec-fetch-dest": "iframe",
      "sec-fetch-site": "same-origin",
    };
    expect(opensFraming(req("/", inFrame))).toBe(true);
    expect(opensFraming(req("/game/AbC123", inFrame))).toBe(true);
    expect(
      opensFraming(req("/", { ...inFrame, "sec-fetch-site": "cross-site" })),
    ).toBe(false);
    expect(
      opensFraming(req("/", { ...inFrame, "sec-fetch-dest": "document" })),
    ).toBe(false);
  });

  it("only touches page paths", () => {
    expect(isPagePath("/")).toBe(true);
    expect(isPagePath("/game/x1")).toBe(true);
    expect(isPagePath("/game/x1/extra")).toBe(false);
    expect(isPagePath("/papi/me")).toBe(false);
    expect(opensFraming(req("/papi/me?ref=gamemonetize"))).toBe(false);
  });

  it("rewrites only frame-ancestors", () => {
    expect(openFrameAncestors(CSP)).toBe(
      "default-src 'self'; frame-ancestors *; object-src 'none'",
    );
    expect(openFrameAncestors("default-src 'self'")).toBeNull();
  });

  it("serves the opened policy, and the static one otherwise", async () => {
    const asset = () =>
      new Response("<html></html>", {
        headers: {
          "content-security-policy": CSP,
          "content-type": "text/html",
        },
      });
    const opened = withEmbedFraming(req("/?ref=gamemonetize"), asset());
    expect(opened.headers.get("content-security-policy")).toContain(
      "frame-ancestors *",
    );
    expect(opened.headers.get("vary")).toContain("sec-fetch-dest");
    expect(await opened.text()).toBe("<html></html>");
    const kept = withEmbedFraming(req("/"), asset());
    expect(kept.headers.get("content-security-policy")).toBe(CSP);
  });
});
