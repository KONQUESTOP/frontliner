// Public player data (§5.4): profiles, game history, game summaries, and the
// per-game XP answer for /users/@me/xp/:gameId. Never exposes a persistentID
// (users.id), an email or an ip_group.

import {
  GameMode,
  GameType,
  HumansVsNations,
} from "@openfront/engine-api/game/GameTypes";
import type {
  GameXpResponse,
  PlayerGameModeFilter,
  PlayerGameTypeFilter,
  PlayerProfileSchema,
  PlayerStatsLeafSchema,
  PublicPlayerGame,
  PublicPlayerGamesResponse,
} from "@openfront/shared/ApiSchemas";
import { PENDING_VERIFICATION_REASON } from "@openfront/shared/FrontlinerApiSchemas";
import {
  BP_MAX_LEVEL,
  BP_XP_PER_GAME,
  BP_XP_PER_WIN,
  levelForXp,
  xpIntoLevel,
} from "@openfront/shared/FrontlinerRewards";
import type { z } from "zod";
import {
  all,
  first,
  type BoardCacheRow,
  type ClanMemberRow,
  type GameRow,
  type PlayerStatsRow,
  type SeasonRow,
  type UserRow,
} from "../db";
import { factsFromDb, gameXpKey, ineligibleReason } from "./gameCredit";

const iso = (ms: number) => new Date(ms).toISOString();

/** The JSON shapes (bigint fields travel as decimal strings). */
type PlayerStatsLeaf = z.input<typeof PlayerStatsLeafSchema>;
export type PlayerProfileJson = z.input<typeof PlayerProfileSchema>;

function leaf(wins: number, losses: number): PlayerStatsLeaf {
  return {
    wins: String(wins),
    losses: String(losses),
    total: String(wins + losses),
    stats: {},
  };
}

/** The public profile of a live account, or null. */
export async function playerProfile(
  db: D1Database,
  publicId: string,
): Promise<PlayerProfileJson | null> {
  const user = await first<UserRow>(
    db,
    `SELECT * FROM users WHERE public_id = ? AND deleted_at IS NULL`,
    publicId,
  );
  if (!user) return null;
  const [stats, recent, member, lastTag, verification] = await Promise.all([
    all<PlayerStatsRow>(
      db,
      `SELECT * FROM player_stats WHERE user_id = ?`,
      user.id,
    ),
    first<{ games: number; wins: number }>(
      db,
      `SELECT count(*) AS games, coalesce(sum(won), 0) AS wins FROM (
         SELECT gp.won FROM game_players gp JOIN games g ON g.game_id = gp.game_id
          WHERE gp.user_id = ? ORDER BY g.ingested_at DESC LIMIT 100)`,
      user.id,
    ),
    first<ClanMemberRow & { name: string; member_count: number }>(
      db,
      `SELECT m.*, c.name,
              (SELECT count(*) FROM clan_members x WHERE x.tag = m.tag) AS member_count
         FROM clan_members m JOIN clans c ON c.tag = m.tag WHERE m.user_id = ?`,
      user.id,
    ),
    first<{ clan_tag: string }>(
      db,
      `SELECT gp.clan_tag FROM game_players gp JOIN games g ON g.game_id = gp.game_id
        WHERE gp.user_id = ? AND gp.clan_tag IS NOT NULL
        ORDER BY g.ingested_at DESC LIMIT 1`,
      user.id,
    ),
    first<{ status: string }>(
      db,
      `SELECT status FROM account_verification WHERE user_id = ?`,
      user.id,
    ),
  ]);
  const ranked: Record<string, PlayerStatsLeaf> = {};
  for (const s of stats) ranked[s.mode] = leaf(s.wins, s.losses);
  return {
    createdAt: iso(user.created_at),
    username: user.username,
    verified:
      verification?.status === "verified" &&
      user.role !== "banned" &&
      user.role !== "flagged",
    stats: {
      ...(stats.length > 0 ? { Ranked: ranked } : {}),
      recent: { all: { games: recent?.games ?? 0, wins: recent?.wins ?? 0 } },
    },
    clans: member
      ? [
          {
            tag: member.tag,
            name: member.name,
            role: member.role,
            joinedAt: iso(member.joined_at),
            memberCount: member.member_count,
          },
        ]
      : [],
    displayClanTag:
      member && lastTag?.clan_tag === member.tag ? member.tag : null,
  };
}

export const PLAYER_GAMES_PAGE = 20;

function encodeCursor(at: number, gameId: string): string {
  return btoa(JSON.stringify([at, gameId]))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function decodeCursor(c: string): [number, string] | null {
  try {
    const v = JSON.parse(
      atob(c.replace(/-/g, "+").replace(/_/g, "/")),
    ) as unknown;
    if (
      Array.isArray(v) &&
      v.length === 2 &&
      Number.isInteger(v[0]) &&
      typeof v[1] === "string"
    ) {
      return [v[0], v[1]];
    }
  } catch {
    // fall through
  }
  return null;
}

/** The mode and type strings the client's history list shows for a bucket. */
export function gameLabels(g: Pick<GameRow, "bucket" | "private">): {
  mode: string;
  type: string;
  playerTeams: string | null;
} {
  const team = ["team", "hvn", "2v2", "clanwars"].includes(g.bucket);
  return {
    mode: team ? GameMode.Team : GameMode.FFA,
    type: g.private === 1 ? GameType.Private : GameType.Public,
    playerTeams: g.bucket === "hvn" ? HumansVsNations : null,
  };
}

/** Keyset-paginated history; null when the player does not exist. */
export async function playerGames(
  db: D1Database,
  publicId: string,
  opts: {
    filter?: PlayerGameModeFilter;
    type?: PlayerGameTypeFilter;
    cursor?: string;
  },
): Promise<PublicPlayerGamesResponse | null | "bad_cursor"> {
  const user = await first<{ id: string }>(
    db,
    `SELECT id FROM users WHERE public_id = ? AND deleted_at IS NULL`,
    publicId,
  );
  if (!user) return null;
  if (opts.type === "singleplayer") return { results: [], nextCursor: null };
  const where = [`gp.user_id = ?`];
  const params: unknown[] = [user.id];
  switch (opts.filter) {
    case "ffa":
      where.push(`g.bucket = 'ffa' AND g.ranked_type IS NULL`);
      break;
    case "team":
      where.push(`g.bucket = 'team'`);
      break;
    case "hvn":
      where.push(`g.bucket = 'hvn'`);
      break;
    case "ranked":
      where.push(`g.ranked_type IS NOT NULL`);
      break;
  }
  if (opts.type === "public") where.push(`g.private = 0`);
  if (opts.type === "private") where.push(`g.private = 1`);
  if (opts.cursor) {
    const c = decodeCursor(opts.cursor);
    if (!c) return "bad_cursor";
    where.push(`(g.ingested_at, g.game_id) < (?, ?)`);
    params.push(c[0], c[1]);
  }
  params.push(PLAYER_GAMES_PAGE + 1);
  const rows = await all<
    GameRow & { won: number; username: string; clan_tag: string | null }
  >(
    db,
    `SELECT g.*, gp.won, gp.username, gp.clan_tag
       FROM game_players gp JOIN games g ON g.game_id = gp.game_id
      WHERE ${where.join(" AND ")}
      ORDER BY g.ingested_at DESC, g.game_id DESC LIMIT ?`,
    ...params,
  );
  const page = rows.slice(0, PLAYER_GAMES_PAGE);
  const results: PublicPlayerGame[] = page.map((g) => {
    const labels = gameLabels(g);
    return {
      gameId: g.game_id,
      start: iso(g.started_at ?? g.ingested_at),
      durationSeconds: g.duration_s ?? 0,
      map: g.map ?? "",
      mode: labels.mode,
      type: labels.type,
      playerTeams: labels.playerTeams,
      rankedType: g.ranked_type ?? "",
      result:
        g.winner_json === null
          ? "incomplete"
          : g.won === 1
            ? "victory"
            : "defeat",
      totalPlayers: g.human_count,
      username: g.username,
      clanTag: g.clan_tag,
    };
  });
  const last = page[page.length - 1];
  return {
    results,
    nextCursor:
      rows.length > PLAYER_GAMES_PAGE && last
        ? encodeCursor(last.ingested_at, last.game_id)
        : null,
  };
}

/**
 * GET /papi/game/:id: a summary shaped like an archived analytics record,
 * without turns, persistentIDs or ip groups. null when unknown.
 */
export async function gameSummary(
  db: D1Database,
  gameId: string,
): Promise<Record<string, unknown> | null> {
  const g = await first<GameRow>(
    db,
    `SELECT * FROM games WHERE game_id = ?`,
    gameId,
  );
  if (!g) return null;
  const players = await all<{
    client_id: string;
    username: string;
    clan_tag: string | null;
    team: number | null;
    won: number;
  }>(
    db,
    `SELECT client_id, username, clan_tag, team, won FROM game_players
      WHERE game_id = ? ORDER BY client_id`,
    gameId,
  );
  const labels = gameLabels(g);
  const start = g.started_at ?? g.ingested_at;
  return {
    version: "v0.0.2",
    gitCommit: g.git_commit,
    info: {
      gameID: g.game_id,
      config: {
        gameMap: g.map,
        gameType: labels.type,
        gameMode: labels.mode,
        ...(g.ranked_type ? { rankedType: g.ranked_type } : {}),
        ...(labels.playerTeams ? { playerTeams: labels.playerTeams } : {}),
      },
      players: players.map((p) => ({
        clientID: p.client_id,
        username: p.username,
        clanTag: p.clan_tag,
        ...(p.team !== null ? { team: String(p.team) } : {}),
        won: p.won === 1,
      })),
      start,
      end: start + (g.duration_s ?? 0) * 1000,
      duration: g.duration_s ?? 0,
      winner: g.winner_json ? JSON.parse(g.winner_json) : undefined,
      statsAgreed: g.stats_agreed === 1,
      verifyState: g.verify_state,
    },
  };
}

interface StoredGameXp {
  s: number;
  b: number;
  x: number;
  a: number;
  p: 0 | 1;
  won: 0 | 1;
  d: number;
}

/**
 * GET /users/@me/xp/:gameId. null (404) until the game is ingested or when
 * the caller was not a credited player in it.
 */
export async function myGameXp(
  db: D1Database,
  userId: string,
  gameId: string,
): Promise<GameXpResponse | null> {
  const stored = await factsFromDb(db, gameId);
  if (!stored) return null;
  const me = stored.facts.players.find((p) => p.userId === userId);
  if (!me) return null;
  if (stored.verifyState === "pending") {
    return { gameId, eligible: false, reason: PENDING_VERIFICATION_REASON };
  }
  if (stored.verifyState === "rejected") {
    return { gameId, eligible: false, reason: "rejected" };
  }
  const rec = await first<BoardCacheRow>(
    db,
    `SELECT * FROM board_cache WHERE key = ?`,
    gameXpKey(gameId, userId),
  );
  if (!stored.applied || !rec) {
    return {
      gameId,
      eligible: false,
      reason: ineligibleReason(stored.facts) ?? "not_credited",
    };
  }
  const xp = JSON.parse(rec.json) as StoredGameXp;
  const season = await first<SeasonRow>(
    db,
    `SELECT * FROM seasons WHERE id = ?`,
    xp.s,
  );
  const perLevel = season?.xp_per_level ?? 1000;
  const maxLevel = season?.max_level ?? BP_MAX_LEVEL;
  const position = (total: number) => {
    const level = levelForXp(total, perLevel, maxLevel);
    const inLevel = xpIntoLevel(total, perLevel, maxLevel);
    return {
      prestige: 0,
      level,
      xpInLevel: inLevel,
      xpForNext: level >= maxLevel ? 0 : perLevel - inLevel,
    };
  };
  const before = position(xp.b);
  const after = position(xp.b + xp.a);
  // Flat XP: BP_XP_PER_GAME to play, BP_XP_PER_WIN in all for a win.
  const time = 0;
  const win = xp.won === 1 ? BP_XP_PER_WIN - BP_XP_PER_GAME : 0;
  const levelsReached = [];
  for (let l = before.level + 1; l <= after.level; l++) {
    levelsReached.push({ prestige: 0, level: l });
  }
  return {
    gameId,
    eligible: true,
    breakdown: {
      leftEarly: false,
      played: BP_XP_PER_GAME,
      time,
      placement: 0,
      win,
      firstGame: 0,
      feats: 0,
      subtotal: BP_XP_PER_GAME + time + win,
      gamePermille: xp.p === 1 ? 500 : 1000,
      subscriberPermille: 1000,
      total: xp.a,
    },
    before,
    after: {
      ...after,
      lifetimeXp: xp.b + xp.a,
      legend: false,
      canPrestige: false,
    },
    levelsReached,
  };
}
