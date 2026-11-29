// The Frontliner skin catalog: the one list of every skin, as plain data the
// client, the Node game server and the Cloudflare edge all import.
//
// The edge seeds D1 from it (scripts/frontliner/genSeed.ts writes
// edge/seed/0001_catalog.sql), builds /papi/cosmetics.json and the crate pools
// from it, and the client renders from it. The lit artwork stays in
// src/client/battlepass/Skins.ts, keyed by the same ids.
//
// Changing a skin here means regenerating the seed (npm run edge:seed:gen) and
// applying it. Ids are permanent once players own them: never rename or remove
// one, set `active: false` instead.

export type SkinRarity = "common" | "rare" | "epic" | "legendary";
export const SKIN_RARITIES = ["common", "rare", "epic", "legendary"] as const;

/** The crate a skin drops from. Legendary and epic skins are in no pool. */
export type CratePool = "common" | "rare";
export type CrateKind = CratePool;
export const CRATE_KINDS = ["common", "rare"] as const;

export interface CatalogSkin {
  id: string;
  rarity: SkinRarity;
  /** Drawn as a seamless texture over the whole territory. */
  tiled: boolean;
  /** Earned only on the ranked progression tracks, never from a crate. */
  rankedOnly: boolean;
  /** The crate pool it drops from, or null (legendary, epic, ranked-only). */
  cratePool: CratePool | null;
  /** Territory texture, served from the site root (resources/). */
  url: string;
  /** False retires a skin: owners keep it, nothing new grants it. */
  active: boolean;
}

/** The one legendary skin: in every crate, at LEGENDARY_PPM. */
export const LEGENDARY_SKIN_ID = "sovereign_aurum";
/** The ranked level 100 reward. */
export const RANKED_EPIC_SKIN_ID = "inferno_vanguard";

function skin(
  id: string,
  rarity: SkinRarity,
  opts: { rankedOnly?: boolean } = {},
): CatalogSkin {
  const rankedOnly = opts.rankedOnly ?? false;
  const cratePool: CratePool | null =
    !rankedOnly && (rarity === "common" || rarity === "rare") ? rarity : null;
  return {
    id,
    rarity,
    tiled: true,
    rankedOnly,
    cratePool,
    url: `/images/skins/test/${id}.png`,
    active: true,
  };
}

/**
 * Every skin, in a fixed order. The order is part of the crate rule: a crate
 * picks `pool[pickInt % pool.length]` from this order, so append new skins at
 * the end of their rarity and never reorder.
 */
export const FRONTLINER_SKINS: readonly CatalogSkin[] = [
  skin("field_olive", "common"),
  skin("arctic_grid", "common"),
  skin("desert_ops", "common"),
  skin("harbor_steel", "common"),
  skin("void_sentinel", "rare"),
  skin("neon_frontline", "rare"),
  skin("obsidian_crown", "rare"),
  skin("plasma_rift", "rare"),
  skin(LEGENDARY_SKIN_ID, "legendary"),
  // Ranked progression rewards: never in crates.
  skin("trench_line", "common", { rankedOnly: true }),
  skin("night_vision", "common", { rankedOnly: true }),
  skin("hazard_chevron", "common", { rankedOnly: true }),
  skin("marine_pixel", "common", { rankedOnly: true }),
  skin("radar_sweep", "common", { rankedOnly: true }),
  skin(RANKED_EPIC_SKIN_ID, "epic", { rankedOnly: true }),
];

const BY_ID: ReadonlyMap<string, CatalogSkin> = new Map(
  FRONTLINER_SKINS.map((s) => [s.id, s]),
);

export function catalogSkin(
  id: string | null | undefined,
): CatalogSkin | undefined {
  return typeof id === "string" ? BY_ID.get(id) : undefined;
}

export function isCatalogSkin(id: string | null | undefined): boolean {
  return catalogSkin(id) !== undefined;
}

/** A crate's drop pool, in catalog order: its own rarity, no ranked-only skins. */
export function cratePoolSkins(kind: CrateKind): readonly CatalogSkin[] {
  return FRONTLINER_SKINS.filter((s) => s.active && s.cratePool === kind);
}

/** The flare string /users/@me lists for an owned skin (Privilege.isSkinAllowed). */
export function skinFlare(id: string): string {
  return `skin:${id}`;
}

/** The skin id in a `skin:<id>` flare, or null. */
export function skinIdFromFlare(flare: string): string | null {
  return flare.startsWith("skin:") ? flare.slice(5) : null;
}

export interface SeasonDef {
  id: number;
  startsAt: number;
  endsAt: number;
  maxLevel: number;
  xpPerLevel: number;
  /** null: the premium pass is not for sale (admins grant it). */
  premiumPriceCaps: number | null;
}

const DAY_MS = 86_400_000;
const SEASON_1_START = Date.UTC(2026, 10, 1); // 2026-11-01T00:00:00Z

/** Season 1, seeded by edge/seed/0001_catalog.sql. 90 days long. */
export const SEASON_1: SeasonDef = {
  id: 1,
  startsAt: SEASON_1_START,
  endsAt: SEASON_1_START + 90 * DAY_MS,
  maxLevel: 50,
  xpPerLevel: 1000,
  premiumPriceCaps: null,
};

export const SEASONS: readonly SeasonDef[] = [SEASON_1];
