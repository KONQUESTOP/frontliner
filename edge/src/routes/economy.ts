// Economy routes (§5.2): battle pass, crates, ranked progression, equipment
// and the per-game XP answer. Every mutation takes a token from the caller's
// D1 bucket first (§5.7); every credit is server-side and idempotent.

import {
  ApiErrorCode,
  BattlePassClaimRequestSchema,
  CrateOpenRequestSchema,
  EquipRequestSchema,
  RankedClaimRequestSchema,
  StorePurchaseRequestSchema,
} from "@openfront/shared/FrontlinerApiSchemas";
import { z } from "zod";
import { setEquipped } from "../core/economy/admin";
import { grantAdReward } from "../core/economy/adRewards";
import {
  battlePassMe,
  buyPremium,
  claimBattlePass,
} from "../core/economy/battlepass";
import { activeUser } from "../core/economy/common";
import { crateHistory, crateOdds, openCrate } from "../core/economy/crates";
import { myGameXp } from "../core/economy/players";
import { claimRanked, rankedProgress } from "../core/economy/ranked";
import {
  purchaseSkin,
  storeRotationResponse,
  storeSeed,
} from "../core/economy/store";
import {
  HttpError,
  json,
  noContent,
  readJson,
  requireUser,
  takeMutation,
  type MutationKind,
  type RequestContext,
  type Router,
} from "../http";

/** The caller, checked live against D1 (deleted or banned accounts refused). */
async function caller(c: RequestContext): Promise<string> {
  const { userId } = await requireUser(c);
  await activeUser(c.env.DB, userId);
  return userId;
}

/**
 * caller() plus the mutation gate (429): rate limit, daily caps (`kind` adds
 * its per-endpoint cap) and, unless `essential` (purchases), the D1 write
 * budget (audit #6).
 */
async function mutatingCaller(
  c: RequestContext,
  opts: { kind?: MutationKind; essential?: boolean } = {},
): Promise<string> {
  const userId = await caller(c);
  await takeMutation(c.env, userId, opts);
  return userId;
}

const AdRewardRequestSchema = z.object({ kind: z.enum(["caps", "bp"]) });

const HistoryLimit = z.coerce.number().int().min(1).max(100).catch(50);

export function register(r: Router): void {
  r.get("/papi/battlepass/@me", async (c) =>
    json(await battlePassMe(c.env.DB, await caller(c))),
  );

  // An ad the player chose to watch inside CrazyGames (core/economy/adRewards.ts).
  r.post("/papi/ads/reward", async (c) => {
    const { userId, claims } = await requireUser(c);
    if (claims.provider !== "crazygames") {
      throw new HttpError(403, "crazygames_only");
    }
    await activeUser(c.env.DB, userId);
    await takeMutation(c.env, userId, {});
    const { kind } = await readJson(c.req, AdRewardRequestSchema);
    const result = await grantAdReward(c.env.DB, userId, kind, Date.now());
    if (!result.ok) throw new HttpError(429, result.reason);
    return json(result);
  });

  r.post("/papi/battlepass/claim", async (c) => {
    const userId = await mutatingCaller(c, { kind: "claim" });
    const body = await readJson(c.req, BattlePassClaimRequestSchema);
    return json(await claimBattlePass(c.env.DB, userId, body));
  });

  r.post("/papi/battlepass/premium", async (c) => {
    const userId = await mutatingCaller(c, { essential: true });
    return json(await buyPremium(c.env.DB, userId));
  });

  r.post("/papi/crates/open", async (c) => {
    const userId = await mutatingCaller(c, { essential: true });
    const body = await readJson(c.req, CrateOpenRequestSchema);
    return json(await openCrate(c.env.DB, userId, body.kind, body.requestId));
  });

  // Public and the same for everyone: cacheable for a minute. set(), not the
  // json() headers argument, which appends to its no-store.
  r.get("/papi/crates/odds", async (c) => {
    const res = json(await crateOdds(c.env.DB));
    res.headers.set("cache-control", "public, max-age=60");
    return res;
  });

  r.get("/papi/crates/history", async (c) => {
    const userId = await caller(c);
    const limit = HistoryLimit.parse(
      c.url.searchParams.get("limit") ?? undefined,
    );
    return json(await crateHistory(c.env.DB, userId, limit));
  });

  // Public and the same for everyone. Cached until the next rotation, at most
  // five minutes, so a cached copy never outlives its day by much.
  r.get("/papi/store", async (c) => {
    const now = Date.now();
    const body = storeRotationResponse(storeSeed(c.env), now);
    const res = json(body);
    const left = Math.max(0, Math.floor((body.endsAt - now) / 1000));
    res.headers.set("cache-control", `public, max-age=${Math.min(300, left)}`);
    return res;
  });

  r.post("/papi/store/purchase", async (c) => {
    const userId = await mutatingCaller(c, { essential: true });
    const body = await readJson(c.req, StorePurchaseRequestSchema);
    return json(await purchaseSkin(c.env.DB, userId, storeSeed(c.env), body));
  });

  r.get("/papi/ranked/progress/@me", async (c) =>
    json(await rankedProgress(c.env.DB, await caller(c))),
  );

  r.post("/papi/ranked/claim", async (c) => {
    const userId = await mutatingCaller(c, { kind: "claim" });
    const body = await readJson(c.req, RankedClaimRequestSchema);
    return json(await claimRanked(c.env.DB, userId, body));
  });

  r.put("/papi/users/@me/equipped", async (c) => {
    const userId = await mutatingCaller(c, { kind: "equip" });
    const body = await readJson(c.req, EquipRequestSchema);
    await setEquipped(c.env.DB, userId, body);
    return noContent();
  });

  r.get("/papi/users/@me/xp/:gameId", async (c) => {
    const userId = await caller(c);
    const res = await myGameXp(c.env.DB, userId, c.params.gameId);
    if (!res) throw new HttpError(404, ApiErrorCode.NotFound);
    return json(res);
  });
}
