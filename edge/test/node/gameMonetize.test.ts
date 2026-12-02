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
    expect(html).toContain('referrerpolicy="origin"');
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
    expect(html).not.toContain("referrerpolicy");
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
  const ack = (id: number) => ({ type: "frontliner:ad-ack", id });
  const done = (id: number) => ({ type: "frontliner:ad-done", id });
  const PAUSE = { type: "frontliner:ad-pause" };
  const RESUME = { type: "frontliner:ad-resume" };

  it("loads GameMonetize's SDK with our game id", () => {
    const { inserted, options } = runBridge();
    expect(options.gameId).toBe(GM_ID);
    expect(inserted).toEqual([
      { id: "gamemonetize-sdk", src: "https://api.gamemonetize.com/sdk.js" },
    ]);
  });

  it("acks, shows an ad, and answers once it has settled", () => {
    const b = runBridge();
    const showBanner = vi.fn(() => b.sdkEvent("SDK_GAME_PAUSE"));
    b.win.sdk = { showBanner };
    b.fromGame({ type: "frontliner:ad-request", id: 7 });
    expect(showBanner).toHaveBeenCalledOnce();
    expect(b.toGame).toEqual([ack(7), PAUSE]);
    vi.advanceTimersByTime(60_000); // a long creative: no early answer
    b.sdkEvent("SDK_GAME_START");
    expect(b.toGame).toEqual([ack(7), PAUSE, RESUME]);
    vi.advanceTimersByTime(2_500);
    expect(b.toGame).toEqual([ack(7), PAUSE, RESUME, done(7)]);
  });

  it("counts a chained second ad as part of the same request", () => {
    const b = runBridge();
    b.win.sdk = { showBanner: () => b.sdkEvent("SDK_GAME_PAUSE") };
    b.fromGame({ type: "frontliner:ad-request", id: 8 });
    b.sdkEvent("SDK_GAME_START");
    vi.advanceTimersByTime(1_000);
    b.sdkEvent("SDK_GAME_PAUSE");
    vi.advanceTimersByTime(10_000);
    expect(b.toGame).toEqual([ack(8), PAUSE, RESUME, PAUSE]);
    b.sdkEvent("SDK_GAME_START");
    vi.advanceTimersByTime(2_500);
    expect(b.toGame.at(-1)).toEqual(done(8));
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
    expect(b.toGame).toEqual([ack(1), done(1), ack(2), done(2)]);
  });

  it("waits for a slow ad, and gives up when none starts (rate limit)", () => {
    const b = runBridge();
    b.win.sdk = { showBanner: vi.fn() };
    b.fromGame({ type: "frontliner:ad-request", id: 3 });
    vi.advanceTimersByTime(14_999);
    expect(b.toGame).toEqual([ack(3)]);
    vi.advanceTimersByTime(1);
    expect(b.toGame).toEqual([ack(3), done(3)]);
  });

  it("lets an ad already on (the preroll) answer a request, and re-pauses a new page", () => {
    const b = runBridge();
    const showBanner = vi.fn();
    b.win.sdk = { showBanner };
    b.sdkEvent("SDK_GAME_PAUSE");
    b.fromGame({ type: "frontliner:hello" });
    b.fromGame({ type: "frontliner:ad-request", id: 4 });
    expect(showBanner).not.toHaveBeenCalled();
    b.sdkEvent("SDK_BLOCKED");
    expect(b.toGame).toEqual([PAUSE, PAUSE, ack(4), RESUME, done(4)]);
    b.fromGame({ type: "frontliner:hello" }); // no ad now: no answer
    expect(b.toGame).toHaveLength(5);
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
  const settled = async (p: Promise<void>) => {
    let done = false;
    void p.then(() => (done = true));
    await Promise.resolve();
    await Promise.resolve();
    return done;
  };

  it("resolves at once outside GameMonetize, posting nothing", async () => {
    site = "itch";
    const ads = await load();
    await ads.requestWrapperAd();
    expect(posted).toEqual([]);
  });

  it("says hello once installed", async () => {
    const ads = await load();
    ads.installWrapperAds();
    ads.installWrapperAds();
    expect(posted).toEqual([{ type: ads.HELLO }]);
  });

  it("waits for the wrapper's answer to its own request", async () => {
    const ads = await load();
    const p = ads.requestWrapperAd();
    expect(posted).toEqual([
      { type: ads.HELLO },
      { type: ads.AD_REQUEST, id: 1 },
    ]);
    fromWrapper({ type: ads.AD_ACK, id: 1 });
    fromWrapper({ type: ads.AD_PAUSE });
    expect(setAdPlaying).toHaveBeenLastCalledWith(true);
    fromWrapper({ type: ads.AD_DONE, id: 99 }); // not ours
    expect(await settled(p)).toBe(false);
    fromWrapper({ type: ads.AD_RESUME });
    fromWrapper({ type: ads.AD_DONE, id: 1 });
    await p;
    expect(setAdPlaying).toHaveBeenLastCalledWith(false);
  });

  it("goes on quickly when the parent never acks (not our wrapper)", async () => {
    const ads = await load();
    const p = ads.requestWrapperAd();
    vi.advanceTimersByTime(ads.ACK_MS - 1);
    expect(await settled(p)).toBe(false);
    vi.advanceTimersByTime(1);
    await p;
  });

  it("shares one ad between overlapping calls", async () => {
    const ads = await load();
    const a = ads.requestWrapperAd();
    const b = ads.requestWrapperAd();
    expect(a).toBe(b);
    expect(posted).toHaveLength(2);
    fromWrapper({ type: ads.AD_DONE, id: 1 });
    await a;
  });

  it("keeps waiting, muted, while an ad is on screen", async () => {
    const ads = await load();
    const p = ads.requestWrapperAd();
    fromWrapper({ type: ads.AD_ACK, id: 1 });
    fromWrapper({ type: ads.AD_PAUSE });
    vi.advanceTimersByTime(ads.WRAPPER_AD_DEADLINE_MS * 3);
    expect(await settled(p)).toBe(false);
    expect(setAdPlaying).not.toHaveBeenCalledWith(false);
  });

  it("goes on after the deadline when an acked ad never starts", async () => {
    const ads = await load();
    const p = ads.requestWrapperAd();
    fromWrapper({ type: ads.AD_ACK, id: 1 });
    vi.advanceTimersByTime(ads.WRAPPER_AD_DEADLINE_MS);
    await p;
  });

  it("gives up and unmutes at the ceiling (a wrapper that died mid-ad)", async () => {
    const ads = await load();
    const p = ads.requestWrapperAd();
    fromWrapper({ type: ads.AD_ACK, id: 1 });
    fromWrapper({ type: ads.AD_PAUSE });
    vi.advanceTimersByTime(ads.WRAPPER_AD_MAX_MS);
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

  const fromWrapper = {
    "sec-fetch-dest": "iframe",
    "sec-fetch-site": "cross-site",
    referer: "https://html5.gamemonetize.co/",
  };

  it("opens framing for the wrapper's first load, framed by GameMonetize", () => {
    expect(opensFraming(req("/?ref=gamemonetize", fromWrapper))).toBe(true);
    expect(opensFraming(req("/index.html?ref=gamemonetize", fromWrapper))).toBe(
      true,
    );
    expect(opensFraming(req("/?ref=itch", fromWrapper))).toBe(false);
    expect(opensFraming(req("/", { ...fromWrapper }))).toBe(false);
    expect(opensFraming(req("/?ref=gamemonetize", fromWrapper, "POST"))).toBe(
      false,
    );
  });

  it("keeps the ref closed to any other embedder", () => {
    const noReferer = {
      "sec-fetch-dest": "iframe",
      "sec-fetch-site": "cross-site",
    };
    expect(opensFraming(req("/?ref=gamemonetize"))).toBe(false);
    expect(opensFraming(req("/?ref=gamemonetize", noReferer))).toBe(false);
    for (const referer of [
      "https://evil.example/",
      "https://gamemonetize.co.evil.example/",
      "http://html5.gamemonetize.co/",
      "not a url",
    ]) {
      expect(
        opensFraming(req("/?ref=gamemonetize", { ...fromWrapper, referer })),
        referer,
      ).toBe(false);
    }
    expect(
      opensFraming(
        req("/?ref=gamemonetize", {
          ...fromWrapper,
          "sec-fetch-dest": "document",
        }),
      ),
    ).toBe(false);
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
    const opened = withEmbedFraming(
      req("/?ref=gamemonetize", fromWrapper),
      asset(),
    );
    expect(opened.headers.get("content-security-policy")).toContain(
      "frame-ancestors *",
    );
    expect(opened.headers.get("vary")).toContain("sec-fetch-dest");
    expect(await opened.text()).toBe("<html></html>");
    const kept = withEmbedFraming(req("/"), asset());
    expect(kept.headers.get("content-security-policy")).toBe(CSP);
  });
});
