// Calls to the Frontliner-only /papi endpoints on the Cloudflare edge
// (docs/Frontliner-Cloudflare.md §5). Only used when the FRONTLINER_API build
// flag is set; the endpoints that mirror the upstream API keep going through
// Api.ts / ClanApi.ts, which reach the edge through getApiBase().
//
// The server is the authority for every outcome here: crate results, claims,
// XP and wallets all come back from it, and the client only displays them.

import {
  type AdminGrantRequest,
  ApiErrorSchema,
  type AuthProvidersResponse,
  AuthProvidersResponseSchema,
  type BattlePassClaimResponse,
  BattlePassClaimResponseSchema,
  type BattlePassMeResponse,
  BattlePassMeResponseSchema,
  BattlePassPremiumResponseSchema,
  type ClanSkillResponse,
  ClanSkillResponseSchema,
  type CrateOpenResponse,
  CrateOpenResponseSchema,
  type OAuthProvider,
  type RankedClaimResponse,
  RankedClaimResponseSchema,
  type RankedProgressResponse,
  RankedProgressResponseSchema,
  type StorePurchaseRequest,
  type StorePurchaseResponse,
  StorePurchaseResponseSchema,
  type StoreRotationResponse,
  StoreRotationResponseSchema,
  type Wallet,
} from "@openfront/shared/FrontlinerApiSchemas";
import {
  type CrateKind,
  skinIdFromFlare,
} from "@openfront/shared/FrontlinerCatalog";
import type { z } from "zod";
import { fetchUserMeUncached, invalidateUserMe } from "./Api";
import { getAuthHeader, userAuth } from "./Auth";
import { frontlinerApiBase } from "./FrontlinerFlag";

export { frontlinerApiBase, isFrontlinerApi } from "./FrontlinerFlag";

export type PapiResult<T> =
  | { ok: true; data: T }
  /** `code` is the server's machine code, or "network" / "signed_out". */
  | { ok: false; status: number; code: string };

async function papi<S extends z.ZodType>(
  path: string,
  schema: S | null,
  init: { method?: string; body?: unknown; auth?: boolean } = {},
): Promise<PapiResult<z.infer<S>>> {
  const headers: Record<string, string> = {};
  if (init.auth !== false) {
    const auth = await getAuthHeader();
    if (!auth) return { ok: false, status: 401, code: "signed_out" };
    headers.authorization = auth;
  }
  if (init.body !== undefined) headers["content-type"] = "application/json";
  let res: Response;
  try {
    res = await fetch(frontlinerApiBase() + path, {
      method: init.method ?? "GET",
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      credentials: "same-origin",
    });
  } catch (e) {
    console.warn(`papi ${path} failed`, e);
    return { ok: false, status: 0, code: "network" };
  }
  if (!res.ok) {
    let code = `http_${res.status}`;
    try {
      const parsed = ApiErrorSchema.safeParse(await res.json());
      if (parsed.success) code = parsed.data.code;
    } catch {
      // Not JSON: keep the status code.
    }
    return { ok: false, status: res.status, code };
  }
  if (schema === null || res.status === 204) {
    return { ok: true, data: undefined as z.infer<S> };
  }
  const parsed = schema.safeParse(await res.json());
  if (!parsed.success) {
    console.error(`papi ${path}: unexpected response`, parsed.error);
    return { ok: false, status: res.status, code: "bad_response" };
  }
  return { ok: true, data: parsed.data };
}

// --- Auth ----------------------------------------------------------------------

let providersPromise: Promise<OAuthProvider[]> | null = null;

/**
 * The sign-in providers the edge has an OAuth app for. Discord alone if the
 * list can't be read: it is the provider every deployment configures.
 */
export function fetchLoginProviders(): Promise<OAuthProvider[]> {
  providersPromise ??= papi("/auth/providers", AuthProvidersResponseSchema, {
    auth: false,
  }).then((r: PapiResult<AuthProvidersResponse>) => {
    if (r.ok) return r.data.providers;
    providersPromise = null;
    return ["discord"];
  });
  return providersPromise;
}

/** True when the signed-in account has the admin or root role. */
export async function isAdminAccount(): Promise<boolean> {
  const auth = await userAuth();
  if (!auth) return false;
  const role = auth.claims.role;
  return role === "admin" || role === "root";
}

// --- Economy ---------------------------------------------------------------------

export function fetchBattlePass(): Promise<PapiResult<BattlePassMeResponse>> {
  return papi("/battlepass/@me", BattlePassMeResponseSchema);
}

export function claimBattlePass(
  items: { track: "free" | "premium"; level: number }[],
): Promise<PapiResult<BattlePassClaimResponse>> {
  return papi("/battlepass/claim", BattlePassClaimResponseSchema, {
    method: "POST",
    body: { items },
  });
}

export function buyPremiumPass(): Promise<PapiResult<Wallet>> {
  return papi("/battlepass/premium", BattlePassPremiumResponseSchema, {
    method: "POST",
    body: {},
  });
}

/**
 * Asks the server to open a crate. `requestId` is the idempotency key: a
 * retry with the same id returns the stored result instead of a second roll.
 */
export function openCrateRemote(
  kind: CrateKind,
  requestId: string,
): Promise<PapiResult<CrateOpenResponse>> {
  return papi("/crates/open", CrateOpenResponseSchema, {
    method: "POST",
    body: { kind, requestId },
  });
}

export function fetchRankedProgress(): Promise<
  PapiResult<RankedProgressResponse>
> {
  return papi("/ranked/progress/@me", RankedProgressResponseSchema);
}

export function claimRankedRemote(
  levels: number[],
): Promise<PapiResult<RankedClaimResponse>> {
  return papi("/ranked/claim", RankedClaimResponseSchema, {
    method: "POST",
    body: { levels },
  });
}

// --- Store -----------------------------------------------------------------------

/** Today's store rotation (public, the same for everyone). */
export function fetchStoreRotation(): Promise<
  PapiResult<StoreRotationResponse>
> {
  return papi("/store", StoreRotationResponseSchema, { auth: false });
}

/**
 * Buys a skin from today's rotation. `price` is the price the player saw (the
 * server refuses any other), `requestId` the idempotency key: a retry with
 * the same id returns the recorded purchase instead of charging again.
 */
export function purchaseStoreSkin(
  req: StorePurchaseRequest,
): Promise<PapiResult<StorePurchaseResponse>> {
  return papi("/store/purchase", StorePurchaseResponseSchema, {
    method: "POST",
    body: req,
  });
}

export async function adminGrant(
  req: AdminGrantRequest,
): Promise<PapiResult<void>> {
  const res = await papi("/admin/grant", null, { method: "POST", body: req });
  return res.ok ? { ok: true, data: undefined } : res;
}

/**
 * The skins this account owns (the `skin:<id>` flares of /users/@me) and its
 * public id, read fresh. Null when signed out or unreachable.
 */
export async function fetchOwnedSkins(): Promise<{
  skins: string[];
  publicId: string;
} | null> {
  const me = await fetchUserMeUncached();
  if (!me) return null;
  // Everyone else's cached copy (the Inventory, the skin check) is stale now.
  invalidateUserMe();
  const skins: string[] = [];
  for (const flare of me.player.flares ?? []) {
    const id = skinIdFromFlare(flare);
    if (id !== null) skins.push(id);
  }
  return { skins, publicId: me.player.publicId };
}

// --- Leaderboards ----------------------------------------------------------------

export function fetchClanSkill(
  mode: "1v1" | "2v2" | "ffa" | "all",
): Promise<PapiResult<ClanSkillResponse>> {
  return papi(
    `/public/clans/skill?mode=${encodeURIComponent(mode)}`,
    ClanSkillResponseSchema,
    { auth: false },
  );
}
