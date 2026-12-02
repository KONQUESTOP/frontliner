import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { catalogSkin } from "@openfront/shared/FrontlinerCatalog";
import {
  type CatalogExtra,
  catalogExtra,
  type ExtraKind,
  extraFlare,
  extraUnlocked,
} from "@openfront/shared/FrontlinerCosmetics";
import { EFFECT_SLOTS } from "@openfront/shared/FrontlinerEffects";
import {
  PASS_COMMON_SKIN_LEVEL,
  PASS_COMMON_SKINS,
  PASS_LEGENDARY_LEVEL,
  RANKED_COMMON_SKINS,
} from "@openfront/shared/FrontlinerRewards";
import { isStoreSkin } from "@openfront/shared/FrontlinerStore";
import {
  partyLandOrNull,
  type PartyLandId,
} from "@openfront/shared/party/PartySchemas";
import { testState } from "../battlepass/TestState";
import { translateText } from "../Translate";
import { UserSettings } from "../UserSettings";
import { skinSandbox } from "./OwnedSkins";

// The player's loadout beyond the skin (OwnedSkins.ts): which flags, crowns
// and bomb effects they own and wear, which piece of land they stand on, and
// how to get what they don't own yet. Shared by the Inventory page and the
// front-page locker (party/PartyLocker.ts), so both agree on ownership and
// write the same keys. Homepage-safe: it imports
// no modal and nothing of the game client.

// ---- Ownership -------------------------------------------------------------

/**
 * Whether the player may wear a flag, crown or effect. Free items always;
 * with the API, the account's derived flares from /users/@me; in a dev build
 * without the API (`sandbox`), the Battle pass sandbox (TestState).
 */
export function extraUnlockedFor(
  e: CatalogExtra,
  userMe: UserMeResponse | false,
  sandbox: boolean = skinSandbox(),
): boolean {
  if (e.source.type === "free") return true;
  if (sandbox) {
    return extraUnlocked(e, {
      passLevel: testState.level,
      passPremium: testState.hasPremium,
      rankedLevel: 0,
      ownedSkins: [...testState.owned.keys()],
    });
  }
  const flares = userMe === false ? [] : (userMe.player.flares ?? []);
  return flares.includes(extraFlare(e));
}

// ---- Equipped --------------------------------------------------------------

/**
 * Before effects were drawn in game the Inventory kept the choice under its
 * own key, which the game never read. Moved once into the bomb slots
 * (UserSettings EFFECTS_KEY, what the game sends at join).
 */
const LEGACY_EFFECT_KEY = "frontliner.effect";

function migrateLegacyEffect(settings: UserSettings): void {
  try {
    const id = localStorage.getItem(LEGACY_EFFECT_KEY);
    if (id === null) return;
    localStorage.removeItem(LEGACY_EFFECT_KEY);
    if (
      settings.getSelectedEffectName("atom") === null &&
      catalogExtra("effect", id) !== undefined
    ) {
      setEffectSlots(settings, id);
    }
  } catch {
    // Storage blocked: nothing was kept to move.
  }
}

/** One effect fills every bomb slot (atom, hydrogen, MIRV warheads). */
export function setEffectSlots(
  settings: UserSettings,
  id: string | null,
): void {
  const map = { ...settings.getSelectedEffects() };
  for (const slot of EFFECT_SLOTS) {
    if (id === null) delete map[slot];
    else map[slot] = id;
  }
  settings.setSelectedEffects(map);
}

/** The equipped flag, crown or effect id; null for none (or a non-catalog value). */
export function extraEquipped(
  kind: ExtraKind,
  settings: UserSettings = new UserSettings(),
): string | null {
  if (kind === "flag") {
    const flag = settings.getFlag();
    const id = flag?.startsWith("flag:") ? flag.slice("flag:".length) : null;
    return catalogExtra("flag", id) ? id : null;
  }
  if (kind === "crown") {
    const id = settings.getSelectedCrownName();
    return catalogExtra("crown", id) ? id : null;
  }
  migrateLegacyEffect(settings);
  const id = settings.getSelectedEffectName("atom");
  return catalogExtra("effect", id) ? id : null;
}

/**
 * Equips a flag, crown or effect, or clears it with null. Fires the
 * UserSettings change event for its key like every other cosmetic change.
 */
export function equipExtra(
  kind: ExtraKind,
  id: string | null,
  settings: UserSettings = new UserSettings(),
): void {
  if (kind === "flag") {
    if (id === null) settings.clearFlag(true);
    else settings.setFlag(`flag:${id}`);
  } else if (kind === "crown") {
    settings.setSelectedCrownName(id ?? undefined);
  } else {
    setEffectSlots(settings, id);
  }
}

// ---- Land ------------------------------------------------------------------

/** The Inventory's territory key, also the land you stand on in a party. */
export const LAND_KEY = "settings.inventoryTerritory";
/** `window` event after the land choice changed (no detail). */
export const LAND_CHANGED_EVENT = "party-land-changed";
/**
 * `document` event: drop a bomb on your own land on the front page. Detail
 * `{ effect?: string | null }`; without `effect` the equipped one is used.
 */
export const LAND_BOMB_EVENT = "party-land-bomb";
export interface LandBombDetail {
  effect?: string | null;
}

/** Your chosen land, or null for your party slot's default. */
export function readLandChoice(): PartyLandId | null {
  try {
    return partyLandOrNull(localStorage.getItem(LAND_KEY));
  } catch {
    return null;
  }
}

/** Saves the land choice (null clears it) and announces the change. */
export function writeLandChoice(id: PartyLandId | null): void {
  try {
    if (id === null) localStorage.removeItem(LAND_KEY);
    else localStorage.setItem(LAND_KEY, id);
  } catch {
    // No storage: the choice lasts until the page closes.
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(LAND_CHANGED_EVENT));
  }
}

// ---- How to get it -----------------------------------------------------------

const t = (key: string, params?: Record<string, string | number>) =>
  translateText(`inventory.${key}`, params);

/** Every way to get a skin, one short entry each. */
export function skinSources(id: string): string[] {
  const s = catalogSkin(id);
  if (!s) return [];
  if (s.exclusive) return [t("src_beta_exclusive")];
  const store = isStoreSkin(id) ? [t("src_store")] : [];
  if (s.rarity === "legendary")
    return [
      t("src_pass_level", { level: PASS_LEGENDARY_LEVEL }),
      t("src_rare_crate_bonus"),
      ...store,
    ];
  if (s.rarity === "epic")
    return [
      t("src_ranked_level", { level: 100 }),
      t("src_common_crate_bonus"),
      ...store,
    ];
  const parts: string[] = [];
  if (s.cratePool === "common") parts.push(t("src_common_crate"));
  if (s.cratePool === "rare") parts.push(t("src_rare_crate"));
  if (PASS_COMMON_SKINS.free === id)
    parts.push(t("src_free_pass_level", { level: PASS_COMMON_SKIN_LEVEL }));
  if (PASS_COMMON_SKINS.premium === id)
    parts.push(t("src_pass_level", { level: PASS_COMMON_SKIN_LEVEL }));
  const rankedIndex = (RANKED_COMMON_SKINS as readonly string[]).indexOf(id);
  if (rankedIndex >= 0)
    parts.push(t("src_ranked_level", { level: (rankedIndex + 1) * 10 }));
  return [...parts, ...store];
}

/** How a skin is obtained, in one short line. */
export function skinSourceLine(id: string): string {
  return skinSources(id).join(" · ");
}

/** How a flag, crown or effect is obtained, in one short line. */
export function extraSourceLine(e: CatalogExtra): string {
  const s = e.source;
  switch (s.type) {
    case "free":
      return t("src_free");
    case "pass":
      return s.premium
        ? t("src_pass_level", { level: s.level })
        : t("src_free_pass_level", { level: s.level });
    case "ranked":
      return t("src_ranked_level", { level: s.level });
    case "soon":
      return t("src_soon");
    case "exclusive":
      return t("src_beta_exclusive");
  }
}
