// Leaderboards and the clan skill board (§5.3, §5.4), cached in board_cache
// by the */5 cron so a page view reads one row instead of scanning the ladder
// (D1 free: 5M rows read per day).
//
// The rebuild itself scans player_stats and clan_stats, so the cron does not
// run it every 5 minutes: only when a game was ingested (or a verdict changed
// stats) since the boards were built and they are BOARD_REFRESH_MIN_MS old,
// and otherwise once per BOARD_FORCE_REFRESH_MS (bans, deleted accounts and
// clan membership changes reach the boards that way).

import type {
  RankedLeaderboardEntry,
  RankedLeaderboardResponse,
} from "@openfront/shared/ApiSchemas";
import type { ClanSkillResponse } from "@openfront/shared/FrontlinerApiSchemas";
import { all, first, type BoardCacheRow } from "../db";

export const LADDER_PAGE_SIZE = 50;
/** Rows kept per cached ladder (20 pages). */
export const LADDER_MAX_ROWS = 1000;
/** Minimum games to appear: Elo ladders and the FFA ladder. */
export const LADDER_MIN_GAMES = { "1v1": 5, "2v2": 5, ffa: 10 } as const;
export type LadderMode = keyof typeof LADDER_MIN_GAMES;
export const LADDER_MODES = ["1v1", "2v2", "ffa"] as const;
export const SKILL_MODES = ["1v1", "2v2", "ffa", "all"] as const;
export type SkillMode = (typeof SKILL_MODES)[number];

/** Least age of a board before a game ingest makes the cron rebuild it. */
export const BOARD_REFRESH_MIN_MS = 15 * 60_000;
/** Age at which the cron rebuilds the boards even with no new game. */
export const BOARD_FORCE_REFRESH_MS = 60 * 60_000;
/**
 * A cached board older than this is rebuilt on read. Longer than
 * BOARD_FORCE_REFRESH_MS, so it only happens when the cron is not running.
 */
export const BOARD_MAX_AGE_MS = 2 * BOARD_FORCE_REFRESH_MS;
/**
 * board_cache key whose `at` marks a stats change that has no new games row
 * (a verifier verdict that applied credit).
 */
export const BOARDS_DIRTY_KEY = "boards:dirty";

/**
 * The smallest LADDER_MIN_GAMES, written as a literal term in the ladder
 * query so a partial index `ON player_stats(mode, elo DESC) WHERE wins +
 * losses >= 5` can serve it (SQLite matches partial index terms literally).
 */
const LADDER_INDEX_MIN_GAMES = Math.min(...Object.values(LADDER_MIN_GAMES));

export async function buildLadder(
  db: D1Database,
  mode: LadderMode,
): Promise<RankedLeaderboardEntry[]> {
  const rows = await all<{
    public_id: string;
    username: string | null;
    wins: number;
    losses: number;
    elo: number;
    peak_elo: number;
    verified: number;
  }>(
    db,
    `SELECT u.public_id, u.username, s.wins, s.losses, s.elo, s.peak_elo,
            (v.status = 'verified') AS verified
       FROM player_stats s JOIN users u ON u.id = s.user_id
       LEFT JOIN account_verification v ON v.user_id = u.id
      WHERE (v.status = 'verified' OR u.is_bot = 1)
        AND s.mode = ? AND s.wins + s.losses >= ${LADDER_INDEX_MIN_GAMES}
        AND s.wins + s.losses >= ?
        AND u.deleted_at IS NULL AND u.role NOT IN ('banned', 'flagged')
      ORDER BY s.elo DESC, s.wins DESC, u.public_id
      LIMIT ?`,
    mode,
    LADDER_MIN_GAMES[mode],
    LADDER_MAX_ROWS,
  );
  return rows.map((r, i) => ({
    rank: i + 1,
    elo: Math.round(r.elo),
    peakElo: Math.round(r.peak_elo),
    wins: r.wins,
    losses: r.losses,
    total: r.wins + r.losses,
    public_id: r.public_id,
    accountUsername: r.username,
    // Only Verified accounts are placed on the ladder, plus the admin's bot
    // accounts (no Discord to verify with; core/bots.ts), which get no badge.
    verified: r.verified === 1,
  }));
}

/**
 * Every clan skill board from one scan of clan_stats: the per-mode boards
 * and 'all', which sums each member's rows over every mode.
 */
export async function buildClanSkillBoards(
  db: D1Database,
): Promise<Record<SkillMode, ClanSkillResponse>> {
  const rows = await all<{
    tag: string;
    name: string;
    player: string;
    mode: string;
    wins: number;
    games: number;
  }>(
    db,
    `SELECT cs.tag, c.name, u.public_id AS player, cs.mode, cs.wins, cs.games
       FROM clan_stats cs
       JOIN clan_members m ON m.user_id = cs.user_id AND m.tag = cs.tag
       JOIN clans c ON c.tag = cs.tag
       JOIN users u ON u.id = cs.user_id
       JOIN account_verification v ON v.user_id = cs.user_id AND v.status = 'verified'
      WHERE u.deleted_at IS NULL AND u.role NOT IN ('banned', 'flagged')
      ORDER BY cs.tag, u.public_id`,
  );
  const boards = Object.fromEntries(
    SKILL_MODES.map((m) => [m, [] as ClanSkillResponse]),
  ) as Record<SkillMode, ClanSkillResponse>;
  const add = (
    mode: SkillMode,
    r: { tag: string; name: string; player: string },
    wins: number,
    games: number,
  ) => {
    const out = boards[mode];
    let clan = out[out.length - 1];
    if (!clan || clan.tag !== r.tag) {
      clan = { tag: r.tag, name: r.name, members: [] };
      out.push(clan);
    }
    const last = clan.members[clan.members.length - 1];
    if (last && last.player === r.player) {
      last.wins += wins;
      last.games += games;
    } else {
      clan.members.push({ player: r.player, wins, games });
    }
  };
  // Rows arrive grouped by (tag, player), so each board stays in that order.
  for (const r of rows) {
    if (
      r.mode !== "all" &&
      (SKILL_MODES as readonly string[]).includes(r.mode)
    ) {
      add(r.mode as SkillMode, r, r.wins, r.games);
    }
    add("all", r, r.wins, r.games);
  }
  return boards;
}

export async function buildClanSkill(
  db: D1Database,
  mode: SkillMode,
): Promise<ClanSkillResponse> {
  return (await buildClanSkillBoards(db))[mode];
}

// v2: only Verified accounts, with the `verified` field. A new key, so a
// board cached before account verification is never served.
const ladderKey = (m: LadderMode) => `ladder2:${m}`;
const skillKey = (m: SkillMode) => `clanskill2:${m}`;

async function putBoard(
  db: D1Database,
  key: string,
  value: unknown,
  now: number,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO board_cache (key, json, at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET json = excluded.json, at = excluded.at`,
    )
    .bind(key, JSON.stringify(value), now)
    .run();
}

async function cached<T>(
  db: D1Database,
  key: string,
  build: () => Promise<T>,
  now: number,
): Promise<T> {
  const row = await first<BoardCacheRow>(
    db,
    `SELECT * FROM board_cache WHERE key = ?`,
    key,
  );
  if (row && now - row.at < BOARD_MAX_AGE_MS) return JSON.parse(row.json) as T;
  const value = await build();
  await putBoard(db, key, value, now);
  return value;
}

const BOARD_KEYS = [
  ...LADDER_MODES.map(ladderKey),
  ...SKILL_MODES.map(skillKey),
];

/** Rebuilds every cached board unconditionally. */
export async function rebuildBoards(
  db: D1Database,
  now: number = Date.now(),
): Promise<void> {
  for (const m of LADDER_MODES) {
    await putBoard(db, ladderKey(m), await buildLadder(db, m), now);
  }
  const skill = await buildClanSkillBoards(db);
  for (const m of SKILL_MODES) await putBoard(db, skillKey(m), skill[m], now);
}

/**
 * Whether the boards need a rebuild at `now`: one is missing, or they are
 * BOARD_FORCE_REFRESH_MS old, or a game was ingested (or a verdict changed
 * stats) since they were built and they are BOARD_REFRESH_MIN_MS old. Reads
 * about 9 rows.
 */
export async function boardsStale(
  db: D1Database,
  now: number,
): Promise<boolean> {
  const [built, latest] = await Promise.all([
    all<{ key: string; at: number }>(
      db,
      `SELECT key, at FROM board_cache WHERE key IN (SELECT value FROM json_each(?))`,
      JSON.stringify([...BOARD_KEYS, BOARDS_DIRTY_KEY]),
    ),
    first<{ at: number | null }>(
      db,
      `SELECT max(ingested_at) AS at FROM games`,
    ),
  ]);
  const boards = built.filter((b) => b.key !== BOARDS_DIRTY_KEY);
  if (boards.length < BOARD_KEYS.length) return true;
  const oldest = Math.min(...boards.map((b) => b.at));
  const age = now - oldest;
  if (age >= BOARD_FORCE_REFRESH_MS) return true;
  if (age < BOARD_REFRESH_MIN_MS) return false;
  const dirtyAt = built.find((b) => b.key === BOARDS_DIRTY_KEY)?.at ?? 0;
  return Math.max(latest?.at ?? 0, dirtyAt) >= oldest;
}

/** The cron step: rebuilds the boards when boardsStale says so. True when it did. */
export async function refreshBoards(
  db: D1Database,
  now: number = Date.now(),
  opts: { force?: boolean } = {},
): Promise<boolean> {
  if (!opts.force && !(await boardsStale(db, now))) return false;
  await rebuildBoards(db, now);
  return true;
}

export function clanSkill(
  db: D1Database,
  mode: SkillMode,
  now: number = Date.now(),
): Promise<ClanSkillResponse> {
  return cached(
    db,
    skillKey(mode),
    async () => {
      // One scan builds every mode, so store them all.
      const all4 = await buildClanSkillBoards(db);
      for (const m of SKILL_MODES) {
        if (m !== mode) await putBoard(db, skillKey(m), all4[m], now);
      }
      return all4[mode];
    },
    now,
  );
}

export type LadderPage =
  | { ok: true; page: RankedLeaderboardResponse }
  | { ok: false; pages: number };

/** One page of each ladder; `pages` is the count of the longest ladder (at least 1). */
export async function rankedLeaderboard(
  db: D1Database,
  page: number,
  now: number = Date.now(),
): Promise<LadderPage> {
  const ladders = await Promise.all(
    LADDER_MODES.map((m) =>
      cached(db, ladderKey(m), () => buildLadder(db, m), now),
    ),
  );
  const longest = Math.max(...ladders.map((l) => l.length));
  const pages = Math.max(1, Math.ceil(longest / LADDER_PAGE_SIZE));
  if (!Number.isInteger(page) || page < 1 || page > pages) {
    return { ok: false, pages };
  }
  const slice = (l: RankedLeaderboardEntry[]) =>
    l.slice((page - 1) * LADDER_PAGE_SIZE, page * LADDER_PAGE_SIZE);
  return {
    ok: true,
    page: {
      "1v1": slice(ladders[0]),
      "2v2": slice(ladders[1]),
      ffa: slice(ladders[2]),
    },
  };
}
