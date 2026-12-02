// The pure economy rules: where crate tickets and Plutonium come from
// (FrontlinerRewards.ts), and the daily store rotation and prices
// (FrontlinerStore.ts). The D1 side (purchases, claims, grants) is in
// test/store.test.ts.

import {
  EPIC_SKIN_ID,
  FRONTLINER_SKINS,
  LEGENDARY_SKIN_ID,
  storeEligibleSkins,
} from "@openfront/shared/FrontlinerCatalog";
import {
  BP_MAX_LEVEL,
  PASS_TRACKS,
  passPlutonium,
  passReward,
  passRewardDelta,
  RANKED_MAX_LEVEL,
  rankedPlutonium,
  rankedReward,
  seasonPlutonium,
  trackDuplicatePlutonium,
} from "@openfront/shared/FrontlinerRewards";
import {
  DEFAULT_STORE_ROTATION_SEED,
  findOffer,
  offerPrice,
  STORE_CAPS_PRICES,
  STORE_OFFERS_PER_DAY,
  STORE_PRICES,
  storeDay,
  storeRotation,
} from "@openfront/shared/FrontlinerStore";
import { describe, expect, it } from "vitest";

const levels = (max: number) => Array.from({ length: max }, (_, i) => i + 1);

describe("crate tickets come only from the pass tracks", () => {
  it("free: common every 5th level, rare at 13/25/38/50; premium: two of each", () => {
    expect(BP_MAX_LEVEL).toBe(50);
    for (const track of PASS_TRACKS) {
      const n = track === "premium" ? 2 : 1;
      for (const level of levels(BP_MAX_LEVEL)) {
        const d = passRewardDelta(track, level);
        const skinLevel = track === "premium" && level === 50;
        if (level === 3) expect(d.skin, `${track} 3`).not.toBeNull();
        const rareLevel = [13, 25, 38, 50].includes(level);
        const rare = rareLevel && !skinLevel;
        const common = !rareLevel && level % 5 === 0;
        expect(d.rare, `${track} ${level}`).toBe(rare ? n : 0);
        expect(d.common, `${track} ${level}`).toBe(common ? n : 0);
      }
    }
  });

  it("a 50-level season pays the tickets and Plutonium the 100-level one did, and a common skin at level 3", () => {
    const totals = (track: "free" | "premium") => {
      const t = { caps: 0, common: 0, rare: 0, plutonium: 0, skins: 0 };
      for (const level of levels(BP_MAX_LEVEL)) {
        const d = passRewardDelta(track, level);
        t.caps += d.caps;
        t.common += d.common;
        t.rare += d.rare;
        t.plutonium += d.plutonium;
        if (d.skin) t.skins++;
      }
      return t;
    };
    // Was 4,400 / 13,200 CAPS over 100 levels (4,408 / 13,224 over 50);
    // level 3 now pays a common skin instead of its 116 / 348 CAPS.
    expect(totals("free")).toEqual({
      caps: 4292,
      common: 8,
      rare: 4,
      plutonium: 50,
      skins: 1,
    });
    expect(totals("premium")).toEqual({
      caps: 12876,
      common: 16,
      rare: 6,
      plutonium: 400,
      skins: 2,
    });
    // Past the last level nothing is paid.
    expect(passPlutonium("premium", BP_MAX_LEVEL + 1)).toBe(0);
  });

  it("the ranked track never pays a ticket", () => {
    for (const level of levels(RANKED_MAX_LEVEL)) {
      const r = rankedReward(level);
      expect(["caps", "skin"], `ranked ${level}`).toContain(r.type);
    }
  });
});

describe("Plutonium (earn-only)", () => {
  it("the Free Pass pays 5-10 on a few levels, 50 over the season", () => {
    const paying = levels(BP_MAX_LEVEL).filter(
      (l) => passPlutonium("free", l) > 0,
    );
    expect(paying).toEqual([2, 8, 18, 23, 28, 33, 43, 48]);
    for (const l of paying) {
      expect(passPlutonium("free", l)).toBeGreaterThanOrEqual(5);
      expect(passPlutonium("free", l)).toBeLessThanOrEqual(10);
    }
    expect(seasonPlutonium("free")).toBe(50);
  });

  it("the Frontliner Pass pays 15-25 on some levels, 400 over the season", () => {
    for (const l of levels(BP_MAX_LEVEL)) {
      const p = passPlutonium("premium", l);
      if (p === 0) continue;
      expect(p, `level ${l}`).toBeGreaterThanOrEqual(15);
      expect(p, `level ${l}`).toBeLessThanOrEqual(25);
    }
    expect(seasonPlutonium("premium")).toBe(400);
  });

  it("both tracks together buy exactly two rares plus the epic", () => {
    const season = seasonPlutonium("free") + seasonPlutonium("premium");
    expect(season).toBe(2 * STORE_PRICES.rare + STORE_PRICES.epic);
  });

  it("is never paid on a ticket or skin level, and rides on top of the level's reward", () => {
    for (const track of PASS_TRACKS) {
      for (const l of levels(BP_MAX_LEVEL)) {
        if (passPlutonium(track, l) === 0) continue;
        expect(passReward(track, l).type, `${track} ${l}`).toBe("caps");
        expect(passRewardDelta(track, l).plutonium).toBe(
          passPlutonium(track, l),
        );
      }
    }
    expect(passPlutonium("free", 0)).toBe(0);
    expect(passPlutonium("free", BP_MAX_LEVEL + 1)).toBe(0);
  });

  it("ranked pays 25 every 25 levels, 100 over the track", () => {
    const paying = levels(RANKED_MAX_LEVEL).filter(
      (l) => rankedPlutonium(l) > 0,
    );
    expect(paying).toEqual([25, 50, 75, 100]);
    for (const l of paying) expect(rankedPlutonium(l)).toBe(25);
    expect(rankedPlutonium(0)).toBe(0);
    expect(rankedPlutonium(125)).toBe(0);
  });
});

describe("store prices", () => {
  it("Plutonium: 75 / 100 / 250 / 600; CAPS: 3,000 / 9,000", () => {
    expect(STORE_PRICES).toEqual({
      common: 75,
      rare: 100,
      epic: 250,
      legendary: 600,
    });
    expect(STORE_CAPS_PRICES).toEqual({ common: 3000, rare: 9000 });
  });
});

describe("daily store rotation", () => {
  const seed = DEFAULT_STORE_ROTATION_SEED;
  const day0 = storeDay(Date.UTC(2026, 10, 29));

  it("is the same for everyone on a day and starts at UTC midnight", () => {
    const a = storeRotation(day0, seed);
    const b = storeRotation(day0, seed);
    expect(a).toEqual(b);
    expect(a.startsAt).toBe(Date.UTC(2026, 10, 29));
    expect(a.endsAt).toBe(Date.UTC(2026, 10, 30));
    expect(storeDay(a.endsAt - 1)).toBe(day0);
    expect(storeDay(a.endsAt)).toBe(day0 + 1);
  });

  it("depends on the seed and the day", () => {
    const ids = (d: number, s: string) =>
      storeRotation(d, s)
        .offers.map((o) => o.skinId)
        .join();
    const days = levels(30).map((i) => ids(day0 + i, seed));
    expect(new Set(days).size).toBeGreaterThan(20);
    const other = levels(30).map((i) => ids(day0 + i, "another-seed"));
    expect(other).not.toEqual(days);
  });

  it("offers 3 commons, 2 rares and 1 epic-or-legendary, with the right currencies", () => {
    for (let d = day0; d < day0 + 400; d++) {
      const r = storeRotation(d, seed);
      expect(r.offers).toHaveLength(STORE_OFFERS_PER_DAY);
      const by = (rarity: string) =>
        r.offers.filter((o) => o.rarity === rarity);
      expect(by("common")).toHaveLength(3);
      expect(by("rare")).toHaveLength(2);
      expect(by("epic").length + by("legendary").length).toBe(1);
      expect(new Set(r.offers.map((o) => o.skinId)).size).toBe(6);
      for (const o of r.offers) {
        expect(o.plutonium).toBe(STORE_PRICES[o.rarity]);
        expect(offerPrice(o, "plutonium")).toBe(o.plutonium);
        expect(offerPrice(o, "caps")).toBe(o.caps);
        expect(findOffer(r, o.skinId)).toBe(o);
      }
      // Two of the commons and one of the rares also take CAPS.
      expect(by("common").filter((o) => o.caps === 3000)).toHaveLength(2);
      expect(by("common").filter((o) => o.caps === null)).toHaveLength(1);
      expect(by("rare").filter((o) => o.caps === 9000)).toHaveLength(1);
      expect(by("rare").filter((o) => o.caps === null)).toHaveLength(1);
      // The epic and the legendary are Plutonium only.
      for (const o of [...by("epic"), ...by("legendary")])
        expect(o.caps).toBeNull();
    }
  });

  it("never offers a ranked-only skin, and offers every other skin over time", () => {
    const seen = new Set<string>();
    let legendaryDays = 0;
    const N = 3000;
    for (let d = day0; d < day0 + N; d++) {
      for (const o of storeRotation(d, seed).offers) {
        seen.add(o.skinId);
        expect(
          FRONTLINER_SKINS.find((s) => s.id === o.skinId)?.rankedOnly,
        ).toBe(false);
        if (o.skinId === LEGENDARY_SKIN_ID) legendaryDays++;
      }
    }
    const eligible = (["common", "rare", "epic", "legendary"] as const).flatMap(
      (r) => storeEligibleSkins(r).map((s) => s.id),
    );
    expect([...seen].sort()).toEqual([...eligible].sort());
    expect(seen.has(EPIC_SKIN_ID)).toBe(true);
    // The top slot is the legendary about one day in three.
    expect(Math.abs(legendaryDays / N - 1 / 3)).toBeLessThan(0.04);
  });

  it("rejects a bad day", () => {
    expect(() => storeRotation(-1, seed)).toThrow(RangeError);
    expect(() => storeRotation(1.5, seed)).toThrow(RangeError);
  });
});

describe("level 100 skins already owned", () => {
  it("pay their store price in Plutonium", () => {
    expect(trackDuplicatePlutonium(LEGENDARY_SKIN_ID)).toBe(
      STORE_PRICES.legendary,
    );
    expect(trackDuplicatePlutonium(EPIC_SKIN_ID)).toBe(STORE_PRICES.epic);
    expect(trackDuplicatePlutonium("no_such_skin")).toBe(0);
  });

  it("the legendary costs more than a maxed season pays (the store says so)", () => {
    const season =
      seasonPlutonium("free") +
      seasonPlutonium("premium") +
      levels(RANKED_MAX_LEVEL).reduce((s, l) => s + rankedPlutonium(l), 0);
    expect(season).toBe(550);
    expect(STORE_PRICES.legendary).toBeGreaterThan(season);
  });
});
