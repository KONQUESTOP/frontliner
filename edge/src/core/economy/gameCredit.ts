// Game credit (§6.1 step 3 and 4), shared by ingest (new games) and the
// verifier (pending games it confirms). Everything here works on GameFacts,
// which come either from a GameRecord or back from the games/game_players rows.
//
// The credit is one set of statements over every credited user at once
// (json_each), so a game costs ~10 D1 statements whatever its size. Each
// statement carries two guards:
//   gate      the game-level precondition ("games row not stored yet" for a
//             new game, "still pending" for the verifier); the batch flips it
//             last (games INSERT / verify_state UPDATE);
//   no ledger the per-user ledger row (reason 'game', ref gameId) is absent;
//             it is inserted last, per user.
//
// A winner's ledger row also carries the win reward (WIN_CAPS for every
// eligible public or matchmade win, no daily limit), paid into the wallet under the
// same two guards, so a replayed ingest never pays twice.

import type { Winner } from "@openfront/engine-api/Schemas";
import {
  BP_DAILY_XP_CAP,
  gameBattlePassXp,
  gameRankedXp,
  utcDay,
} from "@openfront/shared/FrontlinerRewards";
import { winCaps } from "@openfront/shared/FrontlinerWinReward";
import { botIdsAmong } from "../bots";
import type { GameBucket } from "../contracts";
import { all, currentSeason, type GamePlayerRow, type GameRow } from "../db";
import { eloDeltas, simpleRatingDeltas, type RatedPlayer } from "../rating";
import { LedgerReason } from "./common";

export interface FactPlayer {
  clientId: string;
  /** Set only for an authenticated client whose account exists (and only once per account). */
  userId: string | null;
  username: string;
  clanTag: string | null;
  team: number | null;
  won: boolean;
  ipGroup: string | null;
  vote: string | null;
}

export interface GameFacts {
  gameId: string;
  bucket: GameBucket;
  rankedType: string | null;
  map: string | null;
  private: boolean;
  singleplayer: boolean;
  startedAt: number | null;
  durationS: number;
  humanCount: number;
  /** JSON of the record's winner, null when undefined. */
  winnerJson: string | null;
  statsAgreed: boolean;
  gitCommit: string;
  matchmade: boolean;
  /**
   * Host cheats or win settings changed from the defaults (audit #9): such a
   * game earns nothing. Only factsFromRecord can tell; stored games say false
   * (a game with custom rules is never stored as pending).
   */
  customRules: boolean;
  /**
   * When the game was ingested (games.ingested_at). The repeated-pair count
   * looks at the pair's earlier games of that UTC day. Unset for a new game:
   * the credit time is used.
   */
  ingestedAt?: number;
  players: FactPlayer[];
}

/** Minimum game length for any credit. */
export const MIN_CREDIT_DURATION_S = 180;
/** Accounts a game needs for any credit. */
export const MIN_CREDIT_ACCOUNTS = 2;
/**
 * Ranked progression XP one account can earn per UTC day (audit #4, #17), the
 * same way BP_DAILY_XP_CAP caps the battle pass. 2,000 is about six wins.
 */
export const RANKED_DAILY_XP_CAP = 2000;
/**
 * Matchmade ranked games per UTC day that two accounts can earn ranked credit
 * from against each other (audit #4, #17). From the next one on, neither gets
 * ranked XP, Elo or a ladder win/loss for that game; battle-pass XP stays
 * under its own daily cap. Two bot accounts (users.is_bot) are exempt
 * against each other: they are one operator's accounts, playing so the
 * ladders have games. A bot and a person count as usual.
 */
export const RANKED_PAIR_DAILY_GAMES = 2;

export type IneligibleReason =
  | "singleplayer"
  | "too_few_accounts"
  | "too_short"
  | "no_winner"
  | "same_network"
  | "custom_rules"
  | "not_agreed";

/**
 * Why a game earns nothing, or null when it is eligible. "not_agreed" is
 * checked last, so a game that fails only on agreement can wait for the
 * verifier.
 */
export function ineligibleReason(f: GameFacts): IneligibleReason | null {
  if (f.singleplayer) return "singleplayer";
  const accounts = f.players.filter((p) => p.userId !== null);
  if (accounts.length < MIN_CREDIT_ACCOUNTS) return "too_few_accounts";
  if (f.durationS < MIN_CREDIT_DURATION_S) return "too_short";
  if (f.winnerJson === null) return "no_winner";
  // Collusion: every credited account behind one network. An unknown group
  // counts as its own.
  const groups = accounts.map((p) => p.ipGroup);
  if (groups.every((g) => g !== null && g === groups[0])) return "same_network";
  // Host cheats or a lowered win threshold (audit #9): a farmable game.
  if (f.customRules) return "custom_rules";
  if (!f.statsAgreed) return "not_agreed";
  return null;
}

/** The client ids a winner names as winners (§6.1). */
export function winnerClientIds(winner: Winner): Set<string> {
  if (!winner) return new Set();
  if (winner[0] === "player") return new Set([winner[1]]);
  if (winner[0] === "team") return new Set(winner.slice(2));
  return new Set(); // nation: no human won
}

/** One credited user's row in the json_each payload. */
interface CreditRow {
  u: string;
  /** Battle-pass XP before the daily cap. */
  x: number;
  won: 0 | 1;
  /** Ranked progression XP and its mode (matchmade 1v1/2v2). */
  rx: number | null;
  rm: string | null;
  /** player_stats mode and rating delta. */
  sm: string | null;
  sd: number;
  /** Clan tag worn in the game (credited only if still a member). */
  ct: string | null;
}

function statsMode(f: GameFacts): "1v1" | "2v2" | "ffa" | null {
  if (f.matchmade && (f.bucket === "1v1" || f.bucket === "2v2"))
    return f.bucket;
  if (!f.private && (f.bucket === "ffa" || f.bucket === "team")) return "ffa";
  return null;
}

/** Plans each credited user's row (reads player_stats for the ratings). */
export async function planCredit(
  db: D1Database,
  f: GameFacts,
  now: number = Date.now(),
): Promise<CreditRow[]> {
  const accounts = f.players.filter(
    (p): p is FactPlayer & { userId: string } => p.userId !== null,
  );
  const mode = statsMode(f);
  const deltas = new Map<string, number>();
  if (mode !== null) {
    const stats = await all<{
      user_id: string;
      wins: number;
      losses: number;
      elo: number;
    }>(
      db,
      `SELECT user_id, wins, losses, elo FROM player_stats
        WHERE mode = ? AND user_id IN (SELECT value FROM json_each(?))`,
      mode,
      JSON.stringify(accounts.map((p) => p.userId)),
    );
    const byUser = new Map(stats.map((s) => [s.user_id, s]));
    const rated: RatedPlayer[] = accounts.map((p) => {
      const s = byUser.get(p.userId);
      return {
        key: p.userId,
        rating: s?.elo ?? 1000,
        games: (s?.wins ?? 0) + (s?.losses ?? 0),
        won: p.won,
      };
    });
    const guests = f.players
      .filter((p) => p.userId === null)
      .map((p) => ({ rating: 1000, won: p.won }));
    const d =
      mode === "ffa" ? simpleRatingDeltas(rated) : eloDeltas(rated, guests);
    for (const [k, v] of d) deltas.set(k, v);
  }
  const ranked =
    f.matchmade && (f.bucket === "1v1" || f.bucket === "2v2") ? f.bucket : null;
  const repeated = ranked ? await repeatedPairUsers(db, f, now) : new Set();
  return accounts.map((p) => {
    // A pair over its daily limit: no ranked XP, Elo or ladder result.
    const capped = repeated.has(p.userId);
    return {
      u: p.userId,
      x: gameBattlePassXp({
        won: p.won,
        durationS: f.durationS,
        privateLobby: f.private,
      }),
      won: p.won ? 1 : 0,
      rx:
        ranked && !capped
          ? gameRankedXp({ won: p.won, durationS: f.durationS })
          : null,
      rm: ranked && !capped ? ranked : null,
      sm: ranked && capped ? null : mode,
      sd: capped ? 0 : (deltas.get(p.userId) ?? 0),
      ct: p.clanTag,
    };
  });
}

/**
 * The accounts of this matchmade ranked game that already played one of
 * their opponents here RANKED_PAIR_DAILY_GAMES times in earlier matchmade
 * ranked games of the same UTC day (audit #4, #17). Earlier means ingested
 * before this game, so a held game verified later is judged as of its own
 * ingest, whatever order the verifier settles the pair's games in.
 */
async function repeatedPairUsers(
  db: D1Database,
  f: GameFacts,
  now: number,
): Promise<Set<string>> {
  const accounts = f.players.filter(
    (p): p is FactPlayer & { userId: string } => p.userId !== null,
  );
  const at = f.ingestedAt ?? now;
  const dayStart = utcDay(at) * 86_400_000;
  const rows = await all<{ u: string; o: string; n: number }>(
    db,
    `SELECT a.user_id AS u, b.user_id AS o, count(DISTINCT a.game_id) AS n
       FROM game_players a
       JOIN games g ON g.game_id = a.game_id
       JOIN game_players b ON b.game_id = a.game_id AND b.user_id <> a.user_id
      WHERE a.user_id IN (SELECT value FROM json_each(?1))
        AND b.user_id IN (SELECT value FROM json_each(?1))
        AND (a.team IS NULL OR b.team IS NULL OR a.team <> b.team)
        AND g.matchmade = 1 AND g.bucket IN ('1v1', '2v2')
        AND g.ingested_at >= ?2 AND g.ingested_at < ?3 AND g.game_id <> ?4
      GROUP BY a.user_id, b.user_id`,
    JSON.stringify(accounts.map((p) => p.userId)),
    dayStart,
    at,
    f.gameId,
  );
  const teamOf = new Map(accounts.map((p) => [p.userId, p.team]));
  const bots =
    rows.length === 0
      ? new Set<string>()
      : await botIdsAmong(
          db,
          accounts.map((p) => p.userId),
        );
  const out = new Set<string>();
  for (const r of rows) {
    if (bots.has(r.u) && bots.has(r.o)) continue;
    // Only this game's opponents count (2v2 teammates may queue together).
    const tu = teamOf.get(r.u);
    const to = teamOf.get(r.o);
    const opponents = tu === null || to === null || tu !== to;
    if (opponents && r.n >= RANKED_PAIR_DAILY_GAMES) {
      out.add(r.u);
      out.add(r.o);
    }
  }
  return out;
}

/** Binds exactly the numbered parameters (?1..?N) a statement uses. */
export function bindNumbered(
  db: D1Database,
  sql: string,
  params: readonly unknown[],
): D1PreparedStatement {
  let max = 0;
  for (const m of sql.matchAll(/\?(\d+)/g)) max = Math.max(max, Number(m[1]));
  return db.prepare(sql).bind(...params.slice(0, max));
}

export type CreditGate = "new" | "pending";

/** The board_cache key of a user's per-game XP record. */
export function gameXpKey(gameId: string, userId: string): string {
  return `gxp:${gameId}:${userId}`;
}

export interface CreditStatements {
  /** First statement: SELECT of the users this batch will credit. */
  creditedQuery: D1PreparedStatement;
  writes: D1PreparedStatement[];
}

/**
 * The credit statements. Parameters: ?1 rows JSON, ?2 gameId, ?3 now,
 * ?4 season id, ?5 UTC day, ?6 daily cap, ?7 private (0/1), ?8 duration s,
 * ?9 bucket, ?10 daily ranked-XP cap, ?11 win CAPS.
 */
export async function creditStatements(
  db: D1Database,
  f: GameFacts,
  rows: CreditRow[],
  gate: CreditGate,
  now: number,
): Promise<CreditStatements> {
  const season = await currentSeason(db, now);
  const params = [
    JSON.stringify(rows),
    f.gameId,
    now,
    season.id,
    utcDay(now),
    BP_DAILY_XP_CAP,
    f.private ? 1 : 0,
    f.durationS,
    f.bucket,
    RANKED_DAILY_XP_CAP,
    winCaps(f.matchmade || f.rankedType !== null),
  ];
  const GATE =
    gate === "new"
      ? `NOT EXISTS (SELECT 1 FROM games WHERE game_id = ?2)`
      : `EXISTS (SELECT 1 FROM games WHERE game_id = ?2 AND verify_state = 'pending')`;
  const R = `(SELECT json_extract(value, '$.u') AS u, json_extract(value, '$.x') AS x,
                     json_extract(value, '$.won') AS won, json_extract(value, '$.rx') AS rx,
                     json_extract(value, '$.rm') AS rm, json_extract(value, '$.sm') AS sm,
                     json_extract(value, '$.sd') AS sd, json_extract(value, '$.ct') AS ct
                FROM json_each(?1))`;
  const OK = `${GATE} AND NOT EXISTS (SELECT 1 FROM ledger l
                 WHERE l.user_id = r.u AND l.reason = '${LedgerReason.Game}' AND l.ref = ?2)`;
  const RANKED_AWARD = `min(excluded.xp, max(0, ?10 - CASE WHEN ranked_progress.rx_day = ?5 THEN ranked_progress.rx_today ELSE 0 END))`;
  const AWARD = `min(r.x, max(0, ?6 - CASE WHEN bp_progress.xp_day = ?5 THEN bp_progress.xp_today ELSE 0 END))`;
  // The win reward: ?11 CAPS (WIN_CAPS, or WIN_CAPS_RANKED for a ranked
  // game) for each winner of a public or matchmade game,
  // never a private lobby (?7: two accounts could farm it there). No daily
  // limit. The wallet update and the ledger row use the same expression.
  const WIN_PAY = `CASE WHEN r.won = 1 AND ?7 = 0 THEN ?11 ELSE 0 END`;
  const sql = [
    `INSERT INTO bp_progress (user_id, season_id)
     SELECT r.u, ?4 FROM ${R} r WHERE ${OK}
     ON CONFLICT DO NOTHING`,
    // The per-game XP record, read from the row BEFORE the XP update below.
    `INSERT INTO board_cache (key, json, at)
     SELECT 'gxp:' || ?2 || ':' || r.u,
            json_object('s', ?4, 'b', bp_progress.xp, 'x', r.x, 'a', ${AWARD},
                        'p', ?7, 'won', r.won, 'd', ?8),
            ?3
       FROM ${R} r JOIN bp_progress ON bp_progress.user_id = r.u AND bp_progress.season_id = ?4
      WHERE ${OK}
     ON CONFLICT (key) DO UPDATE SET json = excluded.json, at = excluded.at`,
    `UPDATE bp_progress SET
       xp = bp_progress.xp + ${AWARD},
       xp_today = CASE WHEN bp_progress.xp_day = ?5 THEN bp_progress.xp_today ELSE 0 END + ${AWARD},
       xp_day = ?5
     FROM ${R} r
     WHERE bp_progress.user_id = r.u AND bp_progress.season_id = ?4 AND ${OK}`,
    // 1v1 and 2v2 feed the one shared ranked track, capped per UTC day
    // (excluded.xp is the game's XP, already cut to one day's cap).
    `INSERT INTO ranked_progress (user_id, xp, rx_day, rx_today)
     SELECT r.u, min(r.rx, ?10), ?5, min(r.rx, ?10) FROM ${R} r WHERE r.rx IS NOT NULL AND ${OK}
     ON CONFLICT (user_id) DO UPDATE SET
       xp = xp + ${RANKED_AWARD},
       rx_today = CASE WHEN rx_day = ?5 THEN rx_today ELSE 0 END + ${RANKED_AWARD},
       rx_day = ?5`,
    `INSERT INTO player_stats (user_id, mode, wins, losses, elo, peak_elo, last_game_at)
     SELECT r.u, r.sm, r.won, 1 - r.won, 1000 + r.sd, max(1000, 1000 + r.sd), ?3
       FROM ${R} r WHERE r.sm IS NOT NULL AND ${OK}
     ON CONFLICT (user_id, mode) DO UPDATE SET
       wins = wins + excluded.wins,
       losses = losses + excluded.losses,
       elo = elo + (excluded.elo - 1000),
       peak_elo = max(peak_elo, elo + (excluded.elo - 1000)),
       last_game_at = excluded.last_game_at`,
    // Clan stats only for the clan the player still belongs to.
    `INSERT INTO clan_stats (tag, user_id, mode, wins, games)
     SELECT r.ct, r.u, ?9, r.won, 1 FROM ${R} r
      WHERE r.ct IS NOT NULL
        AND EXISTS (SELECT 1 FROM clan_members m WHERE m.user_id = r.u AND m.tag = r.ct)
        AND ${OK}
     ON CONFLICT (tag, user_id, mode) DO UPDATE SET
       wins = wins + excluded.wins, games = games + 1`,
    // The win reward into the wallet (created if missing).
    `INSERT INTO wallets (user_id)
     SELECT r.u FROM ${R} r WHERE r.won = 1 AND ${OK}
     ON CONFLICT DO NOTHING`,
    `UPDATE wallets SET caps = caps + (${WIN_PAY})
     FROM ${R} r
     WHERE wallets.user_id = r.u AND r.won = 1 AND ${OK}`,
    // Last: the per-user ledger row that closes the guards above; d_caps is
    // the win reward paid just above.
    `INSERT INTO ledger (user_id, d_caps, d_common, d_rare, reason, ref, at)
     SELECT r.u, ${WIN_PAY}, 0, 0, '${LedgerReason.Game}', ?2, ?3 FROM ${R} r WHERE ${OK}
     ON CONFLICT DO NOTHING`,
  ];
  return {
    creditedQuery: bindNumbered(
      db,
      `SELECT r.u AS u FROM ${R} r WHERE ${OK}`,
      params,
    ),
    writes: sql.map((s) => bindNumbered(db, s, params)),
  };
}

/** Rebuilds GameFacts from the stored rows (verifier, xp endpoint). */
export async function factsFromDb(
  db: D1Database,
  gameId: string,
): Promise<{ facts: GameFacts; verifyState: string; applied: boolean } | null> {
  const game = await db
    .prepare(`SELECT * FROM games WHERE game_id = ?`)
    .bind(gameId)
    .first<GameRow>();
  if (!game) return null;
  const players = await all<GamePlayerRow>(
    db,
    `SELECT * FROM game_players WHERE game_id = ? ORDER BY client_id`,
    gameId,
  );
  return {
    verifyState: game.verify_state,
    applied: game.applied === 1,
    facts: {
      gameId,
      bucket: game.bucket as GameBucket,
      rankedType: game.ranked_type,
      map: game.map,
      private: game.private === 1,
      singleplayer: false,
      startedAt: game.started_at,
      durationS: game.duration_s ?? 0,
      humanCount: game.human_count,
      winnerJson: game.winner_json,
      statsAgreed: game.stats_agreed === 1,
      gitCommit: game.git_commit,
      matchmade: game.matchmade === 1,
      customRules: false,
      ingestedAt: game.ingested_at,
      players: players.map((p) => ({
        clientId: p.client_id,
        userId: p.user_id,
        username: p.username,
        clanTag: p.clan_tag,
        team: p.team,
        won: p.won === 1,
        ipGroup: p.ip_group,
        vote: p.vote,
      })),
    },
  };
}
