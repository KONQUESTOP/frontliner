// Bot accounts (migration 0010): created by an admin, no OAuth identity,
// tokens minted only through the admin API. users.is_bot is internal and is
// never returned by a public API (profiles, boards, clans read explicit
// columns). What a bot is exempt from, and nothing else:
//   - the per-IP seat cap of a game (GameServer seatExempt) and the 6 h
//     Turnstile join pass (game/join.ts);
//   - the same-network credit rule: its game ip group is not stored (ingest),
//     so it counts as its own person and records no anti-alt signal;
//   - ranked matchmaking (lobby/Matchmaking.ts): a bot passes the Verified
//     gate, counts as its own network, and two bots skip the rematch
//     cooldown, so the bots can play each other from one machine;
//   - ranked credit between two bots (economy/gameCredit.ts): no daily
//     repeated-opponent limit, and a matchmade game of bots only whose votes
//     agreed is credited at once instead of waiting for the verifier
//     (ingest.ts). A game with a person in it follows the normal rules;
//   - the ladders (economy/boards.ts) list bots without Verified status.

import { ApiErrorCode } from "@openfront/shared/FrontlinerApiSchemas";
import { signAccessToken } from "../auth/jwt";
import { checkUsername } from "../auth/username";
import type { Env } from "../env";
import { HttpError } from "../http";
import {
  all,
  currentSeason,
  first,
  newPublicId,
  newUserId,
  newUserStatements,
} from "./db";

/** The JWT provider claim of a bot's token (an account, not a guest). */
export const BOT_TOKEN_PROVIDER = "bot";
/** At most this many bot accounts exist. */
export const MAX_BOTS = 50;

export interface BotJson {
  publicId: string;
  username: string | null;
  createdAt: string;
}

interface BotRow {
  id: string;
  public_id: string;
  username: string | null;
  role: string;
  created_at: number;
  deleted_at: number | null;
}

const toJson = (r: BotRow): BotJson => ({
  publicId: r.public_id,
  username: r.username,
  createdAt: new Date(r.created_at).toISOString(),
});

/** The live bot accounts, oldest first. */
export async function listBots(db: D1Database): Promise<BotJson[]> {
  const rows = await all<BotRow>(
    db,
    `SELECT id, public_id, username, role, created_at, deleted_at FROM users
      WHERE is_bot = 1 AND deleted_at IS NULL ORDER BY created_at, public_id`,
  );
  return rows.map(toJson);
}

/**
 * Creates a bot account. 409 `username_taken` when any live account already
 * uses the name (any case); a bot whose name exists is returned as is when
 * `idempotent` (the seeding scripts re-run).
 */
export async function createBot(
  db: D1Database,
  rawName: string,
  now: number,
): Promise<{ bot: BotJson; created: boolean }> {
  const check = checkUsername(rawName);
  if (!check.ok) throw new HttpError(400, check.code);
  const username = check.username;
  const existing = await first<BotRow & { is_bot: number }>(
    db,
    `SELECT id, public_id, username, role, created_at, deleted_at, is_bot FROM users
      WHERE lower(username) = lower(?) AND deleted_at IS NULL LIMIT 1`,
    username,
  );
  if (existing) {
    if (existing.is_bot === 1) return { bot: toJson(existing), created: false };
    throw new HttpError(409, "username_taken");
  }
  const count = await first<{ n: number }>(
    db,
    `SELECT count(*) AS n FROM users WHERE is_bot = 1 AND deleted_at IS NULL`,
  );
  if ((count?.n ?? 0) >= MAX_BOTS) {
    throw new HttpError(409, "too_many_bots");
  }
  const id = newUserId();
  const publicId = newPublicId();
  const season = await currentSeason(db, now);
  await db.batch([
    ...newUserStatements(db, {
      id,
      publicId,
      username,
      role: "user",
      now,
      seasonId: season.id,
    }),
    db.prepare(`UPDATE users SET is_bot = 1 WHERE id = ?`).bind(id),
  ]);
  return {
    bot: { publicId, username, createdAt: new Date(now).toISOString() },
    created: true,
  };
}

/** A live bot by public id or (any case) username; 404 otherwise. */
async function botBy(
  db: D1Database,
  key: { publicId?: string; username?: string },
): Promise<BotRow> {
  const row = key.publicId
    ? await first<BotRow>(
        db,
        `SELECT id, public_id, username, role, created_at, deleted_at FROM users
          WHERE public_id = ? AND is_bot = 1 AND deleted_at IS NULL`,
        key.publicId,
      )
    : key.username
      ? await first<BotRow>(
          db,
          `SELECT id, public_id, username, role, created_at, deleted_at FROM users
            WHERE lower(username) = lower(?) AND is_bot = 1 AND deleted_at IS NULL
            LIMIT 1`,
          key.username,
        )
      : null;
  if (!row) throw new HttpError(404, ApiErrorCode.NotFound, "no such bot");
  return row;
}

/** A normal 15 min account access token for a bot (no refresh session). */
export async function mintBotToken(
  env: Env,
  key: { publicId?: string; username?: string },
  now: number,
): Promise<{
  token: string;
  expiresIn: number;
  publicId: string;
  username: string | null;
}> {
  const bot = await botBy(env.DB, key);
  if (bot.role === "banned") {
    throw new HttpError(403, ApiErrorCode.Forbidden, "banned");
  }
  const { jwt, expiresIn } = await signAccessToken(
    env,
    { id: bot.id, role: bot.role },
    BOT_TOKEN_PROVIDER,
    now,
  );
  await env.DB.prepare(`UPDATE users SET last_login_at = ? WHERE id = ?`)
    .bind(now, bot.id)
    .run();
  return {
    token: jwt,
    expiresIn,
    publicId: bot.public_id,
    username: bot.username,
  };
}

/** The subset of `userIds` that are bot accounts. */
export async function botIdsAmong(
  db: D1Database,
  userIds: readonly string[],
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const rows = await all<{ id: string }>(
    db,
    `SELECT id FROM users WHERE is_bot = 1 AND id IN (SELECT value FROM json_each(?))`,
    JSON.stringify([...new Set(userIds)]),
  );
  return new Set(rows.map((r) => r.id));
}
