// The store page's refetch after the daily rotation ends (src/client/
// StoreRollover.ts, used by Store.ts): one request at a time, and backing off
// while the answer is still the old day instead of refetching every second.

import { describe, expect, it } from "vitest";
import {
  ROLLOVER_RETRY_MAX_MS,
  ROLLOVER_RETRY_MIN_MS,
  RolloverGate,
  sameOffers,
} from "../../../src/client/StoreRollover";

describe("RolloverGate", () => {
  it("never refetches a rotation that has not ended", () => {
    const g = new RolloverGate();
    expect(g.due(1000, 999)).toBe(false);
    expect(g.due(null, 5000)).toBe(false);
    expect(g.due(1000, 1000)).toBe(true);
  });

  it("starts one fetch at a time", () => {
    const g = new RolloverGate();
    g.started();
    expect(g.due(1000, 5000)).toBe(false);
    g.finished(100_000, 5000); // the new day
    expect(g.due(100_000, 6000)).toBe(false);
  });

  it("backs off, doubling to the cap, while the server still answers the old day", () => {
    const g = new RolloverGate();
    const ended = 1000;
    let now = 2000;
    // A 1 s ticker over 10 minutes of clock skew.
    let fetches = 0;
    for (; now < 2000 + 600_000; now += 1000) {
      if (!g.due(ended, now)) continue;
      fetches++;
      g.started();
      g.finished(ended, now); // still the ended rotation
    }
    // 15 + 30 + 60 + 120 + 120 ... s: a handful, not 600.
    expect(fetches).toBeLessThanOrEqual(
      4 + Math.ceil(600_000 / ROLLOVER_RETRY_MAX_MS),
    );
    expect(fetches).toBeGreaterThanOrEqual(4);
  });

  it("treats a failed fetch like a stale one, and resets after a current answer", () => {
    const g = new RolloverGate();
    g.started();
    g.finished(null, 10_000);
    expect(g.due(5000, 10_000 + ROLLOVER_RETRY_MIN_MS - 1)).toBe(false);
    expect(g.due(5000, 10_000 + ROLLOVER_RETRY_MIN_MS)).toBe(true);
    g.started();
    g.finished(1_000_000, 30_000); // the new day arrived
    // Its end, later: refetched at once again.
    expect(g.due(1_000_000, 1_000_000)).toBe(true);
    g.started();
    g.finished(1_000_000, 1_000_000);
    expect(g.due(1_000_000, 1_000_000 + ROLLOVER_RETRY_MIN_MS - 1)).toBe(false);
  });
});

describe("sameOffers", () => {
  const rot = (day: number, price: number) => ({
    day,
    startsAt: 0,
    endsAt: 1,
    offers: [
      {
        skinId: "field_olive",
        rarity: "common" as const,
        plutonium: price,
        caps: null,
      },
    ],
  });

  it("is true only for the same day, skins and prices", () => {
    expect(sameOffers(rot(1, 75), rot(1, 75))).toBe(true);
    expect(sameOffers(rot(1, 75), rot(2, 75))).toBe(false);
    expect(sameOffers(rot(1, 75), rot(1, 80))).toBe(false);
    expect(sameOffers(null, rot(1, 75))).toBe(false);
  });
});
