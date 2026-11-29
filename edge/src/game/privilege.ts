// The PrivilegeChecker a GameRoom uses at join (§4.5): the bundled skin
// catalog (the same object /papi/cosmetics.json serves) plus every registered
// clan tag from D1, cached 3 minutes per isolate. Owned skins reach it as
// `skin:<id>` flares from buildUserMe, so the upstream Privilege rules
// (isSkinAllowed, decideClanTag) apply unchanged.

import type { Cosmetics } from "@openfront/shared/CosmeticSchemas";
import { FRONTLINER_SKINS } from "@openfront/shared/FrontlinerCatalog";
import { extraCosmeticEntries } from "@openfront/shared/FrontlinerCosmetics";
import { base64url } from "jose";
import { PrivilegeCheckerImpl } from "src/server/Privilege";
import type { EdgePrivilegeChecker, PrivilegeFor } from "../core/contracts";
import type { Env } from "../env";

export const PRIVILEGE_TTL_MS = 3 * 60 * 1000;

let catalog: Cosmetics | null = null;

/** The catalog in CosmeticsSchema shape: skins keyed by id, nothing for sale. */
export function edgeCosmetics(): Cosmetics {
  if (catalog !== null) return catalog;
  const skins: NonNullable<Cosmetics["skins"]> = {};
  // Retired skins stay listed: their owners still wear them.
  for (const s of FRONTLINER_SKINS) {
    skins[s.id] = { name: s.id, product: null, rarity: s.rarity, url: s.url };
  }
  catalog = { patterns: {}, ...extraCosmeticEntries(), skins };
  return catalog;
}

let cached: { at: number; checker: EdgePrivilegeChecker } | null = null;
let loading: Promise<EdgePrivilegeChecker> | null = null;

async function load(env: Env): Promise<EdgePrivilegeChecker> {
  const rows = await env.DB.prepare(`SELECT tag FROM clans`).all<{
    tag: string;
  }>();
  const tags = new Set(rows.results.map((r) => r.tag.toUpperCase()));
  // devTestSkins false: the dev Node server's "every test skin is owned"
  // pass must never apply here, not even with GAME_ENV=dev (wrangler dev,
  // tests). Ownership is the account's skin:<id> flares and nothing else.
  return new PrivilegeCheckerImpl(
    edgeCosmetics(),
    base64url.decode,
    tags,
    false,
  );
}

export const privilegeFor: PrivilegeFor = async (env) => {
  const now = Date.now();
  if (cached !== null && now - cached.at < PRIVILEGE_TTL_MS) {
    return cached.checker;
  }
  loading ??= load(env)
    .then((checker) => {
      cached = { at: Date.now(), checker };
      return checker;
    })
    .finally(() => {
      loading = null;
    });
  try {
    return await loading;
  } catch (error) {
    // Keep the last good list rather than failing every join; with none,
    // the failure propagates (the room closes the join with InternalError).
    if (cached !== null) return cached.checker;
    throw error;
  }
};

/** Tests: forget the cached checker (e.g. after creating a clan). */
export function clearPrivilegeCache(): void {
  cached = null;
}
