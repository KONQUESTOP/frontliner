// Frontliner embedded on other sites: the CSP's frame-ancestors lets the
// portals frame the game (scripts/frontliner/frameAncestors.ts), and inside an
// itch.io / Newgrounds upload the client knows where it is
// (src/client/OpenWebFrame.ts), so it doesn't take the frame for CrazyGames.

import { describe, expect, it } from "vitest";
import {
  FRAME_ANCESTORS,
  frameAncestorsDirective,
} from "../../../scripts/frontliner/frameAncestors";
import {
  type FrameContext,
  openWebFrameSiteOf,
} from "../../../src/client/OpenWebFrame";

describe("frame-ancestors", () => {
  it("lets this site, CrazyGames, itch.io, Newgrounds and Poki frame the game", () => {
    expect(frameAncestorsDirective()).toBe(
      "frame-ancestors 'self' https://crazygames.com https://*.crazygames.com capacitor://*.crazygames.com https://itch.io https://*.itch.io https://*.itch.zone https://www.newgrounds.com https://*.newgrounds.com https://*.ngfiles.com https://uploads.ungrounded.net https://poki.com https://*.poki.com https://*.poki-gdn.com",
    );
  });

  it("names only https hosts (plus the CrazyGames app) and no wildcard site", () => {
    for (const src of FRAME_ANCESTORS) {
      if (src === "'self'") continue;
      expect(src).toMatch(
        /^(https|capacitor):\/\/(\*\.)?[a-z0-9-]+\.[a-z.-]+$/,
      );
    }
  });
});

const ctx = (over: Partial<FrameContext>): FrameContext => ({
  framed: true,
  ancestors: [],
  referrer: "",
  search: "",
  remembered: null,
  ...over,
});

describe("open-web frame detection", () => {
  it("is never an upload site at top level, whatever the URL says", () => {
    expect(
      openWebFrameSiteOf(ctx({ framed: false, search: "?ref=itch" })),
    ).toBeNull();
  });

  it("reads the wrapper's ref", () => {
    expect(openWebFrameSiteOf(ctx({ search: "?ref=itch" }))).toBe("itch");
    expect(openWebFrameSiteOf(ctx({ search: "?x=1&ref=newgrounds" }))).toBe(
      "newgrounds",
    );
    expect(openWebFrameSiteOf(ctx({ search: "?ref=crazygames" }))).toBeNull();
  });

  it("knows the upload hosts from the framing origins or the referrer", () => {
    expect(
      openWebFrameSiteOf(
        ctx({ ancestors: ["https://html-classic.itch.zone"] }),
      ),
    ).toBe("itch");
    expect(
      openWebFrameSiteOf(
        ctx({
          ancestors: [
            "https://uploads.ungrounded.net",
            "https://www.newgrounds.com",
          ],
        }),
      ),
    ).toBe("newgrounds");
    // Firefox has no ancestorOrigins: the referrer stands in.
    expect(
      openWebFrameSiteOf(
        ctx({
          ancestors: undefined,
          referrer: "https://kon.itch.io/frontliner",
        }),
      ),
    ).toBe("itch");
  });

  it("leaves CrazyGames, Poki and look-alike hosts alone", () => {
    for (const origin of [
      "https://www.crazygames.com",
      "https://games.poki.com",
      "https://notitch.io",
      "https://itch.io.evil.example",
    ]) {
      expect(openWebFrameSiteOf(ctx({ ancestors: [origin] }))).toBeNull();
    }
  });

  it("keeps the answer for in-frame navigations", () => {
    expect(openWebFrameSiteOf(ctx({ remembered: "newgrounds" }))).toBe(
      "newgrounds",
    );
  });
});
