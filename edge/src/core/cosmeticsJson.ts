// GET /papi/cosmetics.json (§5.1): the Frontliner catalog in the upstream
// CosmeticsSchema shape. Skins are keyed by id (name = id), have no product
// and no price, so nothing in it can be bought; owning one is a `skin:<id>`
// flare from /users/@me, which Privilege.isSkinAllowed checks unchanged.
// WP5's privilegeFor can build its PrivilegeCheckerImpl from the same object.

import type { Cosmetics } from "@openfront/shared/CosmeticSchemas";
import { FRONTLINER_SKINS } from "@openfront/shared/FrontlinerCatalog";
import { extraCosmeticEntries } from "@openfront/shared/FrontlinerCosmetics";

let cached: Cosmetics | null = null;

export function buildCosmeticsJson(): Cosmetics {
  if (cached) return cached;
  const skins: NonNullable<Cosmetics["skins"]> = {};
  // Retired skins stay listed: their owners still wear them.
  for (const s of FRONTLINER_SKINS) {
    skins[s.id] = { name: s.id, product: null, rarity: s.rarity, url: s.url };
  }
  cached = { patterns: {}, ...extraCosmeticEntries(), skins };
  return cached;
}
