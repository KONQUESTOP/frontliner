import { catalogSkin } from "@openfront/shared/FrontlinerCatalog";

// In-game treatment of the Frontliner catalog skins
// (packages/shared/src/FrontlinerCatalog.ts), read from the catalog in every
// build: a skin renders as the catalog says, whoever owns it. Skins outside
// the catalog (upstream cosmetics) keep today's rendering.
//
// The names keep their "Dev" prefix for the existing callers
// (WebGLFrameBuilder, PlayerColors, ReplayAppearance); they are no longer
// gated on the dev build.

/**
 * A catalog skin drawn as a seamless texture over the whole territory
 * (SkinAtlasArray SKIN_MODE_TILED) instead of one stamp around the spawn.
 */
export function isDevTestSkin(name: string | null | undefined): name is string {
  return catalogSkin(name)?.tiled === true;
}

/** A legendary catalog skin: a molten border and the lava aura in game. */
export function isDevLegendarySkin(name: string | null | undefined): boolean {
  return catalogSkin(name)?.rarity === "legendary";
}

/** The legendary skin's border colour: the legendary rarity orange (Rarity.ts). */
export const LEGENDARY_BORDER_COLOR = "#ff7a1a";
