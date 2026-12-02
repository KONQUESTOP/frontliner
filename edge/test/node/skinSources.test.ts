// Every way to earn a skin, enumerated: commons from crates, the ranked track
// and pass level 3 (one per track), epic skins ONLY from the ranked
// track's level 100 or a COMMON crate's 1% bonus band, legendary skins ONLY
// from the Frontliner Pass (premium) level 50 reward or a RARE crate's 1%
// bonus band, and crates otherwise drop only their own rarity. (The daily
// store sells skins too: storeRotation.test.ts.) Also checks every catalog
// skin has its territory texture (1024x1024 RGBA PNG, as SkinAtlasArray
// expects), and that only the pass tracks pay crate tickets.

import {
  CosmeticsSchema,
  findEffectForSlot,
} from "@openfront/shared/CosmeticSchemas";
import {
  BETA_SKIN_ID,
  catalogSkin,
  CRATE_KINDS,
  cratePoolSkins,
  EPIC_SKIN_ID,
  FRONTLINER_SKINS,
  LEGENDARY_SKIN_ID,
  RANKED_EPIC_SKIN_ID,
  type SkinRarity,
  skinFlare,
  storeEligibleSkins,
} from "@openfront/shared/FrontlinerCatalog";
import {
  BETA_CROWN_ID,
  EXTRA_KINDS,
  extraCosmeticEntries,
  extraFlare,
  extrasOfKind,
  extraUnlocked,
  FRONTLINER_EXTRAS,
  isFreeExtra,
  ownedExtraFlares,
} from "@openfront/shared/FrontlinerCosmetics";
import {
  EFFECT_BLAST_COLORS,
  EFFECT_SLOTS,
} from "@openfront/shared/FrontlinerEffects";
import {
  BONUS_PPM,
  BP_MAX_LEVEL,
  NOTHING_PPM,
  PASS_COMMON_SKIN_LEVEL,
  PASS_COMMON_SKINS,
  PASS_LEGENDARY_LEVEL,
  PASS_TRACKS,
  passPlutonium,
  passReward,
  passRewardDelta,
  RANKED_MAX_LEVEL,
  rankedReward,
  ROLL_RANGE,
  rollCrateOutcome,
  RANKED_COMMON_SKINS,
} from "@openfront/shared/FrontlinerRewards";
import { isStoreSkin } from "@openfront/shared/FrontlinerStore";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../../..");

/** "source -> skin id" for every grant table entry that pays a skin. */
function allSkinSources(): { source: string; skinId: string }[] {
  const out: { source: string; skinId: string }[] = [];
  for (const track of PASS_TRACKS) {
    for (let level = 1; level <= BP_MAX_LEVEL; level++) {
      const r = passReward(track, level);
      if (r.type === "skin")
        out.push({ source: `pass:${track}:${level}`, skinId: r.skinId });
    }
  }
  for (let level = 1; level <= RANKED_MAX_LEVEL; level++) {
    const r = rankedReward(level);
    if (r.type === "skin")
      out.push({ source: `ranked:${level}`, skinId: r.skinId });
  }
  // Every outcome class boundary of the roll, against every pool position.
  const rolls = [
    0,
    NOTHING_PPM - 1,
    NOTHING_PPM,
    NOTHING_PPM + BONUS_PPM - 1,
    NOTHING_PPM + BONUS_PPM,
    ROLL_RANGE - 1,
  ];
  for (const kind of CRATE_KINDS) {
    const n = cratePoolSkins(kind).length;
    for (const ppm of rolls) {
      for (let pick = 0; pick < n * 2; pick++) {
        const o = rollCrateOutcome(kind, ppm, pick);
        if (o.kind !== "skin") continue;
        const band = ppm < NOTHING_PPM + BONUS_PPM ? "bonus-band" : "pool";
        out.push({ source: `crate:${kind}:${band}`, skinId: o.skinId });
      }
    }
  }
  return out;
}

const rarityOf = (id: string): SkinRarity | undefined =>
  catalogSkin(id)?.rarity;

describe("skin sources", () => {
  const sources = allSkinSources();
  const sourcesOf = (rarity: SkinRarity) => [
    ...new Set(
      sources.filter((s) => rarityOf(s.skinId) === rarity).map((s) => s.source),
    ),
  ];

  it("every granted skin is in the catalog", () => {
    for (const s of sources) expect(rarityOf(s.skinId), s.source).toBeDefined();
  });

  it("epic skins come only from ranked level 100 or the common crate's 1% roll", () => {
    expect(sourcesOf("epic").sort()).toEqual(
      [`ranked:${RANKED_MAX_LEVEL}`, "crate:common:bonus-band"].sort(),
    );
    expect(rankedReward(RANKED_MAX_LEVEL)).toEqual({
      type: "skin",
      skinId: RANKED_EPIC_SKIN_ID,
    });
    expect(RANKED_EPIC_SKIN_ID).toBe(EPIC_SKIN_ID);
    expect(rarityOf(EPIC_SKIN_ID)).toBe("epic");
    expect(EPIC_SKIN_ID).toBe("sovereign_aurum");
  });

  it("legendary skins come only from Frontliner Pass level 50 or the rare crate's 1% roll", () => {
    expect(sourcesOf("legendary").sort()).toEqual(
      [`pass:premium:${PASS_LEGENDARY_LEVEL}`, "crate:rare:bonus-band"].sort(),
    );
    expect(LEGENDARY_SKIN_ID).toBe("inferno_vanguard");
    expect(passReward("premium", PASS_LEGENDARY_LEVEL)).toEqual({
      type: "skin",
      skinId: LEGENDARY_SKIN_ID,
    });
    expect(passRewardDelta("premium", PASS_LEGENDARY_LEVEL)).toEqual({
      caps: 0,
      common: 0,
      rare: 0,
      skin: LEGENDARY_SKIN_ID,
      plutonium: 0,
    });
    expect(PASS_LEGENDARY_LEVEL).toBe(BP_MAX_LEVEL);
    expect(PASS_LEGENDARY_LEVEL).toBe(50);
  });

  it("a common crate never gives the legendary, a rare crate never the epic", () => {
    const crate = (kind: string) =>
      sources.filter((s) => s.source.startsWith(`crate:${kind}:`));
    for (const s of crate("common"))
      expect(rarityOf(s.skinId), s.source).not.toBe("legendary");
    for (const s of crate("rare"))
      expect(rarityOf(s.skinId), s.source).not.toBe("epic");
  });

  it("the passes pay a common skin at level 3 on each track, and premium the legendary at 50", () => {
    const pass = sources.filter((s) => s.source.startsWith("pass:"));
    expect(pass).toEqual([
      { source: `pass:free:${PASS_COMMON_SKIN_LEVEL}`, skinId: "field_olive" },
      {
        source: `pass:premium:${PASS_COMMON_SKIN_LEVEL}`,
        skinId: "desert_ops",
      },
      {
        source: `pass:premium:${PASS_LEGENDARY_LEVEL}`,
        skinId: LEGENDARY_SKIN_ID,
      },
    ]);
    expect(PASS_COMMON_SKIN_LEVEL).toBe(3);
    for (const track of PASS_TRACKS) {
      const id = PASS_COMMON_SKINS[track];
      const skin = catalogSkin(id)!;
      // A crate common (not ranked-only, not exclusive): the level pays no
      // CAPS or Plutonium of its own.
      expect(skin.rarity, id).toBe("common");
      expect(skin.rankedOnly, id).toBe(false);
      expect(skin.exclusive, id).toBe(false);
      expect(cratePoolSkins("common").map((s) => s.id)).toContain(id);
      expect(passRewardDelta(track, PASS_COMMON_SKIN_LEVEL)).toEqual({
        caps: 0,
        common: 0,
        rare: 0,
        plutonium: 0,
        skin: id,
      });
    }
    expect(PASS_COMMON_SKINS.free).not.toBe(PASS_COMMON_SKINS.premium);
  });

  it("crate pools hold only their own rarity, never epic or legendary", () => {
    for (const kind of CRATE_KINDS) {
      const pool = cratePoolSkins(kind);
      expect(pool.length).toBeGreaterThan(0);
      for (const s of pool) {
        expect(s.rarity, s.id).toBe(kind);
        expect(s.rankedOnly, s.id).toBe(false);
      }
      for (const s of sources.filter((x) => x.source === `crate:${kind}:pool`))
        expect(rarityOf(s.skinId), s.skinId).toBe(kind);
    }
    for (const s of FRONTLINER_SKINS) {
      if (s.rarity === "epic" || s.rarity === "legendary")
        expect(s.cratePool, s.id).toBeNull();
    }
  });

  it("ranked pays commons every 10 levels and nothing legendary", () => {
    const ranked = sources.filter((s) => s.source.startsWith("ranked:"));
    expect(ranked.map((s) => s.source)).toEqual(
      Array.from({ length: 10 }, (_, i) => `ranked:${(i + 1) * 10}`),
    );
    for (const s of ranked.slice(0, 9))
      expect(rarityOf(s.skinId), s.source).toBe("common");
  });
});

describe("skin textures", () => {
  it("every catalog skin has a 1024x1024 RGBA PNG at its url", () => {
    for (const s of FRONTLINER_SKINS) {
      const png = readFileSync(join(root, "resources", s.url));
      // Signature, then the IHDR chunk: width, height, bit depth, colour type.
      expect(png.subarray(0, 8).toString("hex"), s.id).toBe("89504e470d0a1a0a");
      expect(png.toString("ascii", 12, 16), s.id).toBe("IHDR");
      expect(png.readUInt32BE(16), s.id).toBe(1024);
      expect(png.readUInt32BE(20), s.id).toBe(1024);
      expect(png[24], `${s.id} bit depth`).toBe(8);
      expect(png[25], `${s.id} colour type`).toBe(6);
    }
  });
});

describe("catalog size", () => {
  it("is exactly 10 common, 10 rare, 1 epic and 1 legendary, plus the exclusive beta skin", () => {
    const count = (r: SkinRarity) =>
      FRONTLINER_SKINS.filter((s) => s.active && !s.exclusive && s.rarity === r)
        .length;
    expect(count("common")).toBe(10);
    expect(count("rare")).toBe(10);
    expect(count("epic")).toBe(1);
    expect(count("legendary")).toBe(1);
    expect(
      FRONTLINER_SKINS.filter((s) => s.exclusive).map((s) => s.id),
    ).toEqual([BETA_SKIN_ID]);
    expect(new Set(FRONTLINER_SKINS.map((s) => s.id)).size).toBe(23);
  });

  it("never drops, sells or awards the exclusive beta skin", () => {
    const beta = catalogSkin(BETA_SKIN_ID)!;
    expect(beta.exclusive).toBe(true);
    expect(beta.cratePool).toBeNull();
    expect(beta.rankedOnly).toBe(false);
    for (const kind of CRATE_KINDS)
      expect(cratePoolSkins(kind).map((s) => s.id)).not.toContain(BETA_SKIN_ID);
    for (const r of ["common", "rare", "epic", "legendary"] as const)
      expect(storeEligibleSkins(r).map((s) => s.id)).not.toContain(
        BETA_SKIN_ID,
      );
    expect(isStoreSkin(BETA_SKIN_ID)).toBe(false);
    // The crates' 1% bonus rolls stay the fixed epic and legendary.
    expect(RANKED_EPIC_SKIN_ID).toBe(EPIC_SKIN_ID);
  });

  it("maps the 9 ranked commons onto distinct catalog commons", () => {
    expect(new Set(RANKED_COMMON_SKINS).size).toBe(9);
    for (const id of RANKED_COMMON_SKINS)
      expect(catalogSkin(id)?.rarity, id).toBe("common");
  });
});

describe("prototype flags, crowns and effects", () => {
  const none = { passLevel: 0, passPremium: false, rankedLevel: 0 };
  const max = { passLevel: 50, passPremium: true, rankedLevel: 100 };

  it("has 6 flags, 5 crowns and 6 effects with art on disk", () => {
    expect(extrasOfKind("flag")).toHaveLength(6);
    expect(extrasOfKind("crown")).toHaveLength(5);
    expect(extrasOfKind("effect")).toHaveLength(6);
    for (const kind of EXTRA_KINDS) {
      // At least one free common per kind, so equipping can be tried.
      expect(
        extrasOfKind(kind).some(
          (e) => e.rarity === "common" && e.source.type === "free",
        ),
        kind,
      ).toBe(true);
    }
    for (const e of FRONTLINER_EXTRAS) {
      const svg = readFileSync(join(root, "resources", e.url), "utf8");
      expect(svg.startsWith("<svg"), e.id).toBe(true);
    }
  });

  it("follows the skin tier rules", () => {
    for (const e of FRONTLINER_EXTRAS) {
      const s = e.source;
      if (s.type === "soon" || s.type === "exclusive") continue;
      // Epic: ranked level 100 or the Frontliner Pass, never the Free Pass.
      if (e.rarity === "epic" && s.type === "pass")
        expect(s.premium, e.id).toBe(true);
      else if (e.rarity === "epic")
        expect(s, e.id).toEqual({ type: "ranked", level: 100 });
      if (e.rarity === "legendary")
        expect(s, e.id).toEqual({ type: "pass", level: 50, premium: true });
    }
  });

  it("derives flares from progress", () => {
    const free = FRONTLINER_EXTRAS.filter((e) => e.source.type === "free");
    expect(ownedExtraFlares(none)).toEqual(free.map(extraFlare));
    for (const e of free) expect(isFreeExtra(e.kind, e.id)).toBe(true);
    // Everything obtainable at max progress; "soon" and exclusive items never.
    expect(ownedExtraFlares(max)).toEqual(
      FRONTLINER_EXTRAS.filter(
        (e) => e.source.type !== "soon" && e.source.type !== "exclusive",
      ).map(extraFlare),
    );
    const sovereign = FRONTLINER_EXTRAS.find((e) => e.id === "flag_sovereign")!;
    // The legendary needs the premium pass at level 50.
    expect(extraUnlocked(sovereign, { ...max, passPremium: false })).toBe(
      false,
    );
    expect(extraUnlocked(sovereign, { ...max, passLevel: 49 })).toBe(false);
  });

  it("gives the Beta crown only with the exclusive beta skin", () => {
    const crown = FRONTLINER_EXTRAS.find((e) => e.id === BETA_CROWN_ID)!;
    expect(crown.kind).toBe("crown");
    expect(crown.source).toEqual({ type: "exclusive", skin: BETA_SKIN_ID });
    expect(isFreeExtra("crown", BETA_CROWN_ID)).toBe(false);
    const flare = extraFlare(crown);
    expect(ownedExtraFlares(max)).not.toContain(flare);
    expect(
      ownedExtraFlares({
        ...max,
        ownedSkins: [EPIC_SKIN_ID, LEGENDARY_SKIN_ID],
      }),
    ).not.toContain(flare);
    expect(ownedExtraFlares({ ...none, ownedSkins: [BETA_SKIN_ID] })).toContain(
      flare,
    );
    expect(skinFlare(BETA_SKIN_ID)).toBe("skin:beta_tester");
  });

  it("puts bomb effects on both passes, the legendary at Frontliner 50", () => {
    const sources = Object.fromEntries(
      extrasOfKind("effect").map((e) => [e.id, [e.rarity, e.source]]),
    );
    expect(sources).toEqual({
      effect_spark: ["common", { type: "free" }],
      effect_shockwave: ["common", { type: "pass", level: 5, premium: false }],
      effect_comet: ["rare", { type: "pass", level: 17, premium: false }],
      effect_fallout: ["rare", { type: "pass", level: 21, premium: true }],
      effect_nova: ["epic", { type: "pass", level: 31, premium: true }],
      effect_stellar_core: [
        "legendary",
        { type: "pass", level: 50, premium: true },
      ],
    });
    // Every effect is obtainable: none is "Coming soon" any more.
    for (const e of extrasOfKind("effect"))
      expect(e.source.type, e.id).not.toBe("soon");
    // The Free Pass alone unlocks the free-track effects, not the premium ones.
    const freeMax = { passLevel: 50, passPremium: false, rankedLevel: 0 };
    expect(
      ownedExtraFlares(freeMax).filter((f) => f.startsWith("effect:")),
    ).toEqual([
      "effect:effect_spark",
      "effect:effect_shockwave",
      "effect:effect_comet",
    ]);
    // Pass levels: on CAPS levels, except Shockwave on Free 5 (a common
    // ticket level: effects from level 5, owner's rule 2026-12-02); never on
    // a Plutonium or skin level; one item per level and track, except the
    // level 50 legendaries.
    const seen = new Set<string>();
    for (const e of FRONTLINER_EXTRAS) {
      const s = e.source;
      if (s.type !== "pass" || e.kind !== "effect" || s.level === 50) continue;
      const track = s.premium ? "premium" : "free";
      expect(passReward(track, s.level).type, e.id).toBe(
        s.level === 5 ? "ticket" : "caps",
      );
      expect(passPlutonium(track, s.level), e.id).toBe(0);
      const key = `${track}:${s.level}`;
      expect(seen.has(key), e.id).toBe(false);
      seen.add(key);
    }
  });
});

describe("bomb effects in game", () => {
  const effects = extrasOfKind("effect");
  const catalog = CosmeticsSchema.parse({
    patterns: {},
    ...extraCosmeticEntries(),
  });

  it("gives every effect blast colours (the Inventory preview's too)", () => {
    for (const e of effects) {
      expect(EFFECT_BLAST_COLORS[e.id], e.id).toHaveLength(2);
    }
  });

  it("lists every effect once per bomb slot, under its own name", () => {
    const entries = Object.values(
      extraCosmeticEntries().effects!.nukeExplosion!,
    );
    expect(entries).toHaveLength(effects.length * EFFECT_SLOTS.length);
    for (const e of effects) {
      const mine = entries.filter((x) => x.name === e.id);
      expect(mine.map((x) => x.attributes.nukeType).sort(), e.id).toEqual(
        [...EFFECT_SLOTS].sort(),
      );
      for (const x of mine) {
        // Core and rim first: the colours the Inventory drops the bomb in.
        expect(x.attributes.colors.slice(0, 2), e.id).toEqual([
          ...EFFECT_BLAST_COLORS[e.id],
        ]);
        expect(x.rarity).toBe(e.rarity);
      }
    }
    // The schema keeps every entry (lenientRecord drops what fails).
    expect(Object.keys(catalog.effects!.nukeExplosion!)).toHaveLength(
      entries.length,
    );
  });

  it("looks different for every effect", () => {
    const looks = effects.map((e) => {
      const a = findEffectForSlot(catalog, "atom", e.id)!;
      return JSON.stringify(a.effectType === "nukeExplosion" && a.attributes);
    });
    expect(new Set(looks).size).toBe(effects.length);
  });

  it("resolves the entry of each bomb slot by name", () => {
    for (const e of effects) {
      for (const slot of EFFECT_SLOTS) {
        const found = findEffectForSlot(catalog, slot, e.id);
        expect(found?.name, `${e.id} ${slot}`).toBe(e.id);
        expect(
          found?.effectType === "nukeExplosion" && found.attributes.nukeType,
        ).toBe(slot);
      }
    }
    expect(findEffectForSlot(catalog, "atom", "effect_nope")).toBeUndefined();
    // A slot that is not a bomb never takes a bomb effect.
    expect(
      findEffectForSlot(catalog, "nukeTrail", "effect_spark"),
    ).toBeUndefined();
  });

  it("still resolves an upstream entry keyed by its name", () => {
    const upstream = CosmeticsSchema.parse({
      patterns: {},
      flags: {},
      effects: {
        nukeExplosion: {
          boom: {
            name: "boom",
            product: null,
            rarity: "common",
            effectType: "nukeExplosion",
            attributes: {
              type: "shockwave",
              nukeType: "hydro",
              colors: ["#ff0000"],
              size: 100,
              speed: 50,
              thickness: 4,
              transitionSpeed: 0,
            },
          },
        },
      },
    });
    expect(findEffectForSlot(upstream, "hydro", "boom")?.name).toBe("boom");
    expect(findEffectForSlot(upstream, "atom", "boom")).toBeUndefined();
  });
});
