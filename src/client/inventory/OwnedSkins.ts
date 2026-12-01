import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import {
  catalogSkin,
  FRONTLINER_SKINS,
} from "@openfront/shared/FrontlinerCatalog";
import { testState } from "../battlepass/TestState";
import { isFrontlinerApi } from "../FrontlinerFlag";
import { UserSettings } from "../UserSettings";

// Which Frontliner skins the player owns and which one is equipped, shared by
// the Inventory page and the front-page locker (party/PartyLocker.ts), so
// both agree on ownership and write the same key.
//
// Ownership: with the API, the account's flares from /users/@me ("skin:*" or
// "skin:<id>"). In a dev build without the API, the Battle pass sandbox
// (TestState) decides.

/** Dev build without the API: the Battle pass sandbox decides ownership. */
export function skinSandbox(): boolean {
  return !isFrontlinerApi();
}

function flares(userMe: UserMeResponse | false): readonly string[] {
  return userMe === false ? [] : (userMe.player.flares ?? []);
}

/** Whether the player may wear this skin. */
export function skinUnlocked(
  id: string,
  userMe: UserMeResponse | false,
): boolean {
  if (skinSandbox()) return testState.owned.has(id);
  const f = flares(userMe);
  return f.includes("skin:*") || f.includes(`skin:${id}`);
}

/** The active catalog skins the player owns, in catalog order. */
export function ownedSkinIds(userMe: UserMeResponse | false): string[] {
  return FRONTLINER_SKINS.filter(
    (s) => s.active && skinUnlocked(s.id, userMe),
  ).map((s) => s.id);
}

/** The equipped skin's bare id, or null for none (or a non-catalog value). */
export function equippedSkinId(): string | null {
  const id = new UserSettings().getSelectedSkinName();
  return catalogSkin(id) ? id : null;
}

/**
 * Equips a skin (bare id), or clears it with null. Fires the
 * `${USER_SETTINGS_CHANGED_EVENT}:territoryPattern` event like every other
 * cosmetic change.
 */
export function equipSkin(id: string | null): void {
  new UserSettings().setSelectedPatternName(
    id === null ? undefined : `skin:${id}`,
  );
}
