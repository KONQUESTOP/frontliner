// src/client/StaleChunkReload.ts: a page older than the live build reloads
// once when a lazy chunk is gone, but never mid-game and never in a loop.

import { describe, expect, it } from "vitest";
import {
  isStaleChunkError,
  reloadForStaleChunk,
} from "../../../src/client/StaleChunkReload";

function fakeWindow(inGame = false) {
  const store = new Map<string, string>();
  let reloads = 0;
  const win = {
    document: {
      body: {
        classList: { contains: (c: string) => inGame && c === "in-game" },
      },
    },
    sessionStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    },
    location: { reload: () => void reloads++ },
  };
  return { win: win as unknown as Window, reloads: () => reloads };
}

describe("stale chunk reload", () => {
  it("recognises the browsers' failed dynamic import errors", () => {
    expect(
      isStaleChunkError(new TypeError("Importing a module script failed.")),
    ).toBe(true);
    expect(
      isStaleChunkError(
        new TypeError(
          "Failed to fetch dynamically imported module: https://x/a.js",
        ),
      ),
    ).toBe(true);
    expect(
      isStaleChunkError(
        new TypeError("error loading dynamically imported module"),
      ),
    ).toBe(true);
    expect(isStaleChunkError(new Error("bad_password"))).toBe(false);
  });

  it("reloads once, then not again within a minute", () => {
    const w = fakeWindow();
    expect(reloadForStaleChunk(1_000_000, w.win)).toBe(true);
    expect(reloadForStaleChunk(1_030_000, w.win)).toBe(false);
    expect(w.reloads()).toBe(1);
    expect(reloadForStaleChunk(1_061_000, w.win)).toBe(true);
    expect(w.reloads()).toBe(2);
  });

  it("never reloads during a game", () => {
    const w = fakeWindow(true);
    expect(reloadForStaleChunk(1_000_000, w.win)).toBe(false);
    expect(w.reloads()).toBe(0);
  });
});
