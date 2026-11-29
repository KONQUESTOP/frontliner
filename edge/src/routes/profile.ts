// WP2: GET/PATCH/DELETE /papi/users/@me and /papi/cosmetics.json (§5.1).
// Ownership: edge/src/core/contracts.ts.

import {
  ApiErrorCode,
  PatchUserMeRequestSchema,
} from "@openfront/shared/FrontlinerApiSchemas";
import { clearSessionCookie } from "../auth/cookies";
import { checkUsername } from "../auth/username";
import { buildCosmeticsJson } from "../core/cosmeticsJson";
import { changes, first } from "../core/db";
import {
  identityClaimHashes,
  welcomeClaimsOnDeleteStatement,
  welcomeSignalClaimsOnDeleteStatement,
} from "../core/economy/welcome";
import { buildUserMe, userMeJson } from "../core/userMe";
import {
  deleteVerificationStatements,
  discordBlockHash,
} from "../core/verification";
import {
  HttpError,
  json,
  limitMutationRate,
  mutationTokenStatement,
  noContent,
  readJson,
  type RequestContext,
  requireUser,
  type Router,
} from "../http";

/** What a deleted account's name becomes in stored games. */
export const DELETED_USERNAME = "Deleted player";

async function me(c: RequestContext, userId: string): Promise<Response> {
  const built = await buildUserMe(c.env.DB, userId);
  if (!built) throw new HttpError(401, ApiErrorCode.Unauthorized);
  return json(userMeJson(built));
}

async function getMe(c: RequestContext): Promise<Response> {
  const user = await requireUser(c);
  return me(c, user.userId);
}

async function patchMe(c: RequestContext): Promise<Response> {
  const user = await requireUser(c);
  const body = await readJson(c.req, PatchUserMeRequestSchema);
  const check = checkUsername(body.username);
  if (!check.ok) throw new HttpError(400, check.code);
  await limitMutationRate(c.env, user.userId);
  const now = Date.now();
  const db = c.env.DB;
  const [bucket, update] = await db.batch([
    mutationTokenStatement(db, user.userId, now),
    db
      .prepare(
        `UPDATE users SET username = ?
          WHERE id = ? AND deleted_at IS NULL AND role <> 'banned' AND rl_at = ?`,
      )
      .bind(check.username, user.userId, now),
  ]);
  if (changes(bucket) === 0) {
    const exists = await first<{ deleted_at: number | null }>(
      db,
      `SELECT deleted_at FROM users WHERE id = ?`,
      user.userId,
    );
    if (!exists || exists.deleted_at !== null) {
      throw new HttpError(401, ApiErrorCode.Unauthorized);
    }
    throw new HttpError(429, ApiErrorCode.RateLimited);
  }
  if (changes(update) === 0) {
    // The JWT role can be up to 15 minutes old: D1 has the current one.
    const row = await first<{ deleted_at: number | null; role: string }>(
      db,
      `SELECT deleted_at, role FROM users WHERE id = ?`,
      user.userId,
    );
    if (row && row.deleted_at === null && row.role === "banned") {
      throw new HttpError(403, ApiErrorCode.Forbidden, "banned");
    }
    throw new HttpError(401, ApiErrorCode.Unauthorized);
  }
  return me(c, user.userId);
}

/**
 * Soft delete (§5.1): deleted_at is set and everything that identifies the
 * person goes (identities, sessions, clan membership and requests, the name
 * on stored games). A clan leader must transfer first. Every statement after
 * the first runs only if the first one marked the account deleted at `now`,
 * so the batch is all-or-nothing on the leader check.
 */
async function deleteMe(c: RequestContext): Promise<Response> {
  const user = await requireUser(c);
  const db = c.env.DB;
  const now = Date.now();
  const id = user.userId;
  const done = `EXISTS (SELECT 1 FROM users WHERE id = ? AND deleted_at = ?)`;
  // Read before the identities go: a revoked or banned account leaves its
  // Discord id hash in verification_blocks.
  const discord = await first<{ provider_user_id: string }>(
    db,
    `SELECT provider_user_id FROM identities WHERE user_id = ? AND provider = 'discord'`,
    id,
  );
  const block = discord
    ? await discordBlockHash(c.env, discord.provider_user_id)
    : null;
  // Its identities' welcome-bonus claims (economy/welcome.ts), so signing in
  // again with the same Discord / Google account pays no second bonus.
  const claims = await identityClaimHashes(c.env, id);
  const results = await db.batch([
    db
      .prepare(
        `UPDATE users SET deleted_at = ?, username = NULL
          WHERE id = ? AND deleted_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM clan_members WHERE user_id = ? AND role = 'leader')`,
      )
      .bind(now, id, id),
    // Before the signals and identities go (economy/welcome.ts).
    welcomeSignalClaimsOnDeleteStatement(db, id, done, [id, now]),
    welcomeClaimsOnDeleteStatement(db, id, claims, done, [id, now], now),
    ...deleteVerificationStatements(db, id, block, done, [id, now], now),
    db
      .prepare(`DELETE FROM identities WHERE user_id = ? AND ${done}`)
      .bind(id, id, now),
    db
      .prepare(`DELETE FROM sessions WHERE user_id = ? AND ${done}`)
      .bind(id, id, now),
    db
      .prepare(`DELETE FROM clan_members WHERE user_id = ? AND ${done}`)
      .bind(id, id, now),
    db
      .prepare(`DELETE FROM clan_requests WHERE user_id = ? AND ${done}`)
      .bind(id, id, now),
    db
      .prepare(`DELETE FROM join_passes WHERE user_id = ? AND ${done}`)
      .bind(id, id, now),
    db
      .prepare(
        `UPDATE game_players SET username = ? WHERE user_id = ? AND ${done}`,
      )
      .bind(DELETED_USERNAME, id, id, now),
  ]);
  if (changes(results[0]) === 0) {
    const row = await first<{ deleted_at: number | null }>(
      db,
      `SELECT deleted_at FROM users WHERE id = ?`,
      id,
    );
    if (!row || row.deleted_at !== null) {
      throw new HttpError(401, ApiErrorCode.Unauthorized);
    }
    throw new HttpError(409, ApiErrorCode.LeaderMustTransfer);
  }
  return noContent({ "set-cookie": clearSessionCookie(c.env) });
}

export function register(r: Router): void {
  r.get("/papi/users/@me", getMe);
  r.patch("/papi/users/@me", patchMe);
  r.delete("/papi/users/@me", deleteMe);
  r.get("/papi/cosmetics.json", () => {
    const res = json(buildCosmeticsJson());
    res.headers.set("cache-control", "public, max-age=300");
    return res;
  });
}
