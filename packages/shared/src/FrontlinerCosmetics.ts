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
//
// Tier rules mirror the skins: epic items come only from ranked level 100,
// legendary items only from Frontliner Pass (premium) level 100.
//
// Prototype limits: a pass unlock follows the CURRENT season's level, so it
// re-locks when a new season starts; effects are inventory-only (the game
// does not draw them yet), flags and crowns show in game next to the name.

import type { Cosmetics } from "./CosmeticSchemas";
import type { SkinRarity } from "./FrontlinerCatalog";

export type ExtraKind = "flag" | "crown" | "effect";
export const EXTRA_KINDS = ["flag", "crown", "effect"] as const;

export type ExtraSource =
  | { type: "free" }
  | { type: "pass"; level: number; premium: boolean }
  | { type: "ranked"; level: number }
  | { type: "soon" };

export interface CatalogExtra {
  id: string;
  kind: ExtraKind;
  rarity: SkinRarity;
  source: ExtraSource;
  /** Served from the site root (resources/). */
  url: string;
}

const free: ExtraSource = { type: "free" };
const soon: ExtraSource = { type: "soon" };
const pass = (level: number, premium = false): ExtraSource => ({
  type: "pass",
  level,
  premium,
});
const ranked = (level: number): ExtraSource => ({ type: "ranked", level });

function extra(
  kind: ExtraKind,
  id: string,
  rarity: SkinRarity,
  source: ExtraSource,
): CatalogExtra {
  if (
    rarity === "epic" &&
    source.type !== "soon" &&
    !(source.type === "ranked" && source.level === 100)
  )
    throw new Error(`${id}: epic items come only from ranked level 100`);
  if (
    rarity === "legendary" &&
    source.type !== "soon" &&
    !(source.type === "pass" && source.premium && source.level === 100)
  )
    throw new Error(`${id}: legendary items come only from pass level 100`);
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
  extra("flag", "flag_vanguard", "common", pass(10)),
  extra("flag", "flag_sentinel", "rare", pass(40)),
  extra("flag", "flag_meridian", "epic", ranked(100)),
  extra("flag", "flag_sovereign", "legendary", pass(100, true)),
  extra("crown", "crown_bronze", "common", free),
  extra("crown", "crown_silver", "rare", pass(50)),
  extra("crown", "crown_ember", "epic", ranked(100)),
  extra("crown", "crown_aurum", "legendary", pass(100, true)),
  extra("effect", "effect_spark", "common", free),
  extra("effect", "effect_comet", "rare", soon),
  extra("effect", "effect_nova", "epic", soon),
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
  }
}

/** The flares /users/@me lists for an account's progress. */
export function ownedExtraFlares(p: ExtraProgress): string[] {
  return FRONTLINER_EXTRAS.filter((e) => extraUnlocked(e, p)).map(extraFlare);
}

/**
 * The flags and crowns in CosmeticsSchema shape, for /papi/cosmetics.json and
 * the join-time Privilege catalog. Effects are not listed: the game does not
 * draw them yet.
 */
export function extraCosmeticEntries(): Pick<Cosmetics, "flags" | "crowns"> {
  const flags: Cosmetics["flags"] = {};
  const crowns: NonNullable<Cosmetics["crowns"]> = {};
  for (const e of FRONTLINER_EXTRAS) {
    const entry = { name: e.id, product: null, rarity: e.rarity, url: e.url };
    if (e.kind === "flag") flags[e.id] = entry;
    else if (e.kind === "crown") crowns[e.id] = entry;
  }
  return { flags, crowns };
}
