// Frontliner's own flags, crowns and effects: a small PROTOTYPE set, all
// original simple SVG art (resources/images/frontliner/<kind>s/<id>.svg). No
// OpenFront flag, crown or effect is offered to players any more.
//
// Ownership is DERIVED, never stored: the edge adds a `<kind>:<id>` flare to
// /users/@me for every item the account's progress unlocks (ownedExtraFlares),
// and Privilege accepts a flag or crown at join only with that flare (free
// items need none). So there is no table, no migration and nothing to grant:
//
//   free     everyone, signed in or not
//   pass     Frontliner Pass level N this season (premium: the paid track)
//   ranked   shared ranked track level N
//   soon     not obtainable yet (shown locked as "Coming soon")
//   exclusive  unobtainable in game: owned while the account owns a given
//            exclusive skin, which only the owner grants (the Beta crown
//            comes with the beta tester skin)
//
// Tier rules: legendary items come only from Frontliner Pass (premium) level
// 50 (PASS_LEGENDARY_LEVEL), like the legendary skin. Epic items come from ranked level 100 or from
// the Frontliner Pass (the paid track, any level), never from the Free Pass.
// Commons and rares can sit on either pass track or the ranked track.
//
// Bomb effects are spread over both passes, one item per level and track, on
// levels with no Plutonium and no skin: Shockwave (Free 5, a common-ticket
// level, owner's rule 2026-12-02: effects from level 5), Comet Trail (Free
// 17), Fallout (Frontliner 21), Nova Burst (Frontliner 31) and the legendary
// Stellar Core (Frontliner 50). The others sit on CAPS levels. Spark stays
// free. (The 100-level season had them at 17, 33, 43, 67 and 100; Shockwave
// was at Free 9, where the Vanguard flag now is.)
//
// Prototype limits: a pass unlock follows the CURRENT season's level, so it
// re-locks when a new season starts. Flags and crowns show in game next to
// the name; an equipped effect colours the player's bomb explosions (atom,
// hydrogen and MIRV warheads) for everyone, as FrontlinerEffects.ts describes.

import type { Cosmetics } from "./CosmeticSchemas";
import { BETA_SKIN_ID, type SkinRarity } from "./FrontlinerCatalog";
import { effectCatalogEntries } from "./FrontlinerEffects";
import { PASS_LEGENDARY_LEVEL } from "./FrontlinerRewards";

export type ExtraKind = "flag" | "crown" | "effect";
export const EXTRA_KINDS = ["flag", "crown", "effect"] as const;

export type ExtraSource =
  | { type: "free" }
  | { type: "pass"; level: number; premium: boolean }
  | { type: "ranked"; level: number }
  | { type: "soon" }
  /** Unobtainable in game: owned while the account owns skin `skin`. */
  | { type: "exclusive"; skin: string };

export interface CatalogExtra {
  id: string;
  kind: ExtraKind;
  rarity: SkinRarity;
  source: ExtraSource;
  /** Served from the site root (resources/). */
  url: string;
}

const free: ExtraSource = { type: "free" };
const pass = (level: number, premium = false): ExtraSource => ({
  type: "pass",
  level,
  premium,
});
const ranked = (level: number): ExtraSource => ({ type: "ranked", level });
const withSkin = (skin: string): ExtraSource => ({ type: "exclusive", skin });

/** The beta tester crown: comes with the exclusive beta skin. */
export const BETA_CROWN_ID = "crown_beta";

function extra(
  kind: ExtraKind,
  id: string,
  rarity: SkinRarity,
  source: ExtraSource,
): CatalogExtra {
  if (
    rarity === "epic" &&
    source.type !== "soon" &&
    source.type !== "exclusive" &&
    !(source.type === "ranked" && source.level === 100) &&
    !(source.type === "pass" && source.premium)
  )
    throw new Error(
      `${id}: epic items come only from ranked level 100 or the Frontliner Pass`,
    );
  if (
    rarity === "legendary" &&
    source.type !== "soon" &&
    source.type !== "exclusive" &&
    !(
      source.type === "pass" &&
      source.premium &&
      source.level === PASS_LEGENDARY_LEVEL
    )
  )
    throw new Error(
      `${id}: legendary items come only from pass level ${PASS_LEGENDARY_LEVEL}`,
    );
  return {
    id,
    kind,
    rarity,
    source,
    url: `/images/frontliner/${kind}s/${id}.svg`,
  };
}

/** Every prototype item, grouped by kind, common first. */
export const FRONTLINER_EXTRAS: readonly CatalogExtra[] = [
  extra("flag", "flag_frontline", "common", free),
  extra("flag", "flag_outpost", "common", free),
  extra("flag", "flag_vanguard", "common", pass(9)),
  extra("flag", "flag_sentinel", "rare", pass(20)),
  extra("flag", "flag_meridian", "epic", ranked(100)),
  extra(
    "flag",
    "flag_sovereign",
    "legendary",
    pass(PASS_LEGENDARY_LEVEL, true),
  ),
  extra("crown", "crown_bronze", "common", free),
  extra("crown", "crown_silver", "rare", pass(25)),
  extra("crown", "crown_ember", "epic", ranked(100)),
  extra("crown", "crown_aurum", "legendary", pass(PASS_LEGENDARY_LEVEL, true)),
  extra("crown", BETA_CROWN_ID, "epic", withSkin(BETA_SKIN_ID)),
  extra("effect", "effect_spark", "common", free),
  extra("effect", "effect_shockwave", "common", pass(5)),
  extra("effect", "effect_comet", "rare", pass(17)),
  extra("effect", "effect_fallout", "rare", pass(21, true)),
  extra("effect", "effect_nova", "epic", pass(31, true)),
  extra(
    "effect",
    "effect_stellar_core",
    "legendary",
    pass(PASS_LEGENDARY_LEVEL, true),
  ),
];

export function extrasOfKind(kind: ExtraKind): readonly CatalogExtra[] {
  return FRONTLINER_EXTRAS.filter((e) => e.kind === kind);
}

export function catalogExtra(
  kind: ExtraKind,
  id: string | null | undefined,
): CatalogExtra | undefined {
  return FRONTLINER_EXTRAS.find((e) => e.kind === kind && e.id === id);
}

/** The ownership flare of an item: `flag:<id>`, `crown:<id>`, `effect:<id>`. */
export function extraFlare(e: CatalogExtra): string {
  return `${e.kind}:${e.id}`;
}

/** A free item: owned by everyone, accepted at join with no flare. */
export function isFreeExtra(kind: ExtraKind, id: string): boolean {
  return catalogExtra(kind, id)?.source.type === "free";
}

export interface ExtraProgress {
  /** Frontliner Pass level this season. */
  passLevel: number;
  passPremium: boolean;
  /** Shared ranked track level. */
  rankedLevel: number;
  /** Skin ids the account owns; unlocks the "exclusive" items. */
  ownedSkins?: readonly string[];
}

/** Whether progress unlocks an item (free items always). */
export function extraUnlocked(e: CatalogExtra, p: ExtraProgress): boolean {
  const s = e.source;
  switch (s.type) {
    case "free":
      return true;
    case "pass":
      return p.passLevel >= s.level && (!s.premium || p.passPremium);
    case "ranked":
      return p.rankedLevel >= s.level;
    case "soon":
      return false;
    case "exclusive":
      return p.ownedSkins?.includes(s.skin) ?? false;
  }
}

/** The flares /users/@me lists for an account's progress. */
export function ownedExtraFlares(p: ExtraProgress): string[] {
  return FRONTLINER_EXTRAS.filter((e) => extraUnlocked(e, p)).map(extraFlare);
}

/**
 * The flags, crowns and effects in CosmeticsSchema shape, for
 * /papi/cosmetics.json and the join-time Privilege catalog. An effect is
 * listed once per bomb slot (effectCatalogEntries), all named after its id.
 */
export function extraCosmeticEntries(): Pick<
  Cosmetics,
  "flags" | "crowns" | "effects"
> {
  const flags: Cosmetics["flags"] = {};
  const crowns: NonNullable<Cosmetics["crowns"]> = {};
  for (const e of FRONTLINER_EXTRAS) {
    const entry = { name: e.id, product: null, rarity: e.rarity, url: e.url };
    if (e.kind === "flag") flags[e.id] = entry;
    else if (e.kind === "crown") crowns[e.id] = entry;
  }
  const nukeExplosion = effectCatalogEntries(extrasOfKind("effect"));
  return { flags, crowns, effects: { nukeExplosion } };
}
