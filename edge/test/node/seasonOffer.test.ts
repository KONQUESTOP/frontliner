// The Battle Pass Collection tab and explainer (src/client/battlepass/
// SeasonOffer.ts) show what this season's passes and crates give. They must
// say exactly what the server grants: the same reward tables and odds.

import {
  cratePoolSkins,
  FRONTLINER_SKINS,
  LEGENDARY_SKIN_ID,
} from "@openfront/shared/FrontlinerCatalog";
import { FRONTLINER_EXTRAS } from "@openfront/shared/FrontlinerCosmetics";
import {
  BP_DAILY_XP_CAP,
  BP_DAILY_XP_UNLIMITED,
  BP_MAX_LEVEL,
  CRATE_BONUS,
  CRATE_ODDS,
  passReward,
} from "@openfront/shared/FrontlinerRewards";
import { describe, expect, it } from "vitest";
import {
  crateOddsLine,
  crateOffer,
  firstTicketLevel,
  formatChance,
  nextTicketLevel,
  passExtrasAt,
  passOffer,
  seasonSkinIds,
  xpRules,
} from "../../../src/client/battlepass/SeasonOffer";

describe("seasonOffer", () => {
  it("lists every pass reward on the level that pays it", () => {
    for (const track of ["free", "premium"] as const) {
      const o = passOffer(track);
      let caps = 0;
      for (let level = 1; level <= BP_MAX_LEVEL; level++) {
        const r = passReward(track, level);
        if (r.type === "skin")
          expect(o.cosmetics).toContainEqual({ level, skinId: r.skinId });
        else if (r.type === "ticket")
          expect(o.milestones).toContainEqual({
            level,
            crate: r.crate,
            count: r.count,
          });
        else caps += r.amount;
      }
      expect(o.capsTotal).toBe(caps);
      expect(o.cosmetics.length + o.milestones.length + o.capsLevels).toBe(
        BP_MAX_LEVEL,
      );
    }
  });

  it("puts a common skin at level 3 on both passes, the legendary at Frontliner Pass level 50", () => {
    expect(passOffer("free").cosmetics).toEqual([
      { level: 3, skinId: "field_olive" },
    ]);
    const premium = passOffer("premium").cosmetics;
    expect(premium).toEqual([
      { level: 3, skinId: "desert_ops" },
      { level: 50, skinId: LEGENDARY_SKIN_ID },
    ]);
  });

  it("lists every pass flag, crown and bomb effect on its track and level", () => {
    for (const track of ["free", "premium"] as const) {
      const premium = track === "premium";
      const expected = FRONTLINER_EXTRAS.filter(
        (e) => e.source.type === "pass" && e.source.premium === premium,
      );
      const listed = passOffer(track).extras;
      expect(new Set(listed)).toEqual(new Set(expected));
      // In level order, and each one found again at its own level.
      const levels = listed.map((e) =>
        e.source.type === "pass" ? e.source.level : 0,
      );
      expect(levels).toEqual([...levels].sort((a, b) => a - b));
      for (const e of listed)
        expect(
          passExtrasAt(track, e.source.type === "pass" ? e.source.level : 0),
        ).toContain(e);
    }
    expect(passExtrasAt("free", 5).map((e) => e.id)).toEqual([
      "effect_shockwave",
    ]);
    expect(passExtrasAt("free", 9).map((e) => e.id)).toEqual(["flag_vanguard"]);
    expect(passExtrasAt("premium", 50).map((e) => e.id)).toContain(
      "effect_stellar_core",
    );
    expect(passExtrasAt("free", 1)).toEqual([]);
  });

  it("shows each crate's real odds, pool and bonus skin", () => {
    for (const kind of ["common", "rare"] as const) {
      const o = crateOffer(kind);
      expect(o.nothing).toBe(CRATE_ODDS.nothing);
      expect(o.pool).toBe(CRATE_ODDS.sameRarity);
      expect(o.bonus).toBe(CRATE_ODDS.bonus);
      expect(o.nothing + o.pool + o.bonus).toBeCloseTo(1, 12);
      expect(o.poolSkinIds).toEqual(cratePoolSkins(kind).map((s) => s.id));
      expect(o.perSkin * o.poolSkinIds.length).toBeCloseTo(o.pool, 12);
      expect(o.bonusSkinId).toBe(CRATE_BONUS[kind].skinId);
      expect(o.bonusRarity).toBe(CRATE_BONUS[kind].rarity);
    }
  });

  it("lists only skins a pass or crate gives, each once", () => {
    const ids = seasonSkinIds();
    expect(new Set(ids).size).toBe(ids.length);
    const expected = new Set<string>();
    for (const kind of ["common", "rare"] as const) {
      for (const s of cratePoolSkins(kind)) expected.add(s.id);
      expected.add(CRATE_BONUS[kind].skinId);
    }
    for (const c of passOffer("free").cosmetics) expected.add(c.skinId);
    for (const c of passOffer("premium").cosmetics) expected.add(c.skinId);
    expect(new Set(ids)).toEqual(expected);
    // Ranked-only skins are earned elsewhere: never in the season list.
    for (const s of FRONTLINER_SKINS.filter((s) => s.rankedOnly))
      expect(ids).not.toContain(s.id);
  });

  it("quotes the ticket levels and XP rule the server uses", () => {
    expect(firstTicketLevel("free", "common")).toBe(5);
    expect(firstTicketLevel("free", "rare")).toBe(13);
    // The Crates tab's "next ticket" hint: 25 and 50 pay rare, not common.
    expect(nextTicketLevel("free", "common", 1)).toBe(5);
    expect(nextTicketLevel("free", "common", 5)).toBe(10);
    expect(nextTicketLevel("free", "common", 20)).toBe(30);
    expect(nextTicketLevel("free", "rare", 13)).toBe(25);
    expect(nextTicketLevel("free", "rare", 38)).toBe(50);
    expect(nextTicketLevel("free", "rare", 50)).toBe(0);
    expect(nextTicketLevel("free", "common", 45)).toBe(0);
    expect(xpRules()).toMatchObject({
      perGame: 300,
      perWin: 500,
      perLevel: 1000,
      dailyCap: BP_DAILY_XP_CAP,
    });
    // No daily limit (owner's rule, 2026-12-02): far above a day of wins.
    expect(BP_DAILY_XP_UNLIMITED).toBe(true);
    expect(BP_DAILY_XP_CAP).toBeGreaterThanOrEqual(1_000_000_000);
  });

  it("formats chances the way the crate cards print them", () => {
    expect(formatChance(0.5)).toBe("50%");
    expect(formatChance(0.49)).toBe("49%");
    expect(formatChance(0.01)).toBe("1%");
    expect(formatChance(0.049)).toBe("4.9%");
  });
});

describe("crateOddsLine", () => {
  // Echoes the key and its params, so the test reads what would be shown.
  const tr = (key: string, p?: Record<string, string | number>) =>
    p
      ? `${key}(${Object.entries(p)
          .map(([k, v]) => `${k}=${v}`)
          .join(",")})`
      : key;

  it("names each crate's own bonus rarity (the common crate's 1% is the epic)", () => {
    for (const kind of ["common", "rare"] as const) {
      const line = crateOddsLine(kind, tr);
      expect(line).toContain(`rarity=rarity_${kind}`);
      expect(line).toContain(`bonusRarity=rarity_${CRATE_BONUS[kind].rarity}`);
      expect(line).toContain(`nothing=${formatChance(CRATE_ODDS.nothing)}`);
      expect(line).toContain(`bonus=${formatChance(CRATE_ODDS.bonus)}`);
    }
    expect(crateOddsLine("common", tr)).toContain("bonusRarity=rarity_epic");
  });
});
