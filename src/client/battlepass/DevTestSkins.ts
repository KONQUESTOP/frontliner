import { GameEnv } from "@openfront/shared/configuration/Env";
import {
  isTestSkin,
  TEST_SKIN_RARITIES,
  type TestSkinId,
} from "@openfront/shared/TestSkins";
import { ClientEnv } from "../ClientEnv";

// In-game treatment of the battle-pass test skins (packages/shared/TestSkins.ts).
// Dev builds only: in any other build these all return false, so real catalog
// skins and players keep today's rendering.

function isDev(): boolean {
  try {
    return ClientEnv.env() === GameEnv.Dev;
  } catch {
    return false;
  }
}

/**
 * A test skin drawn as a seamless texture over the whole territory
 * (SkinAtlasArray SKIN_MODE_TILED) instead of one stamp around the spawn.
 */
export function isDevTestSkin(
  name: string | null | undefined,
): name is TestSkinId {
  return isTestSkin(name) && isDev();
}

/** A legendary test skin: gold border and a glowing gold aura in game. */
export function isDevLegendarySkin(name: string | null | undefined): boolean {
  return isDevTestSkin(name) && TEST_SKIN_RARITIES[name] === "legendary";
}

/** The legendary skin's border colour. */
export const LEGENDARY_BORDER_COLOR = "#ffcf40";
