// Game ingest (docs/Frontliner-Cloudflare.md §6.1), called in-process by the
// GameRoom's archive dep. Stores the game and its players and, when the game
// is eligible, applies every credit in the same D1 batch (gameCredit.ts).
//
// Idempotent: the games row is inserted last-but-players and every credit
// statement is guarded by "no games row yet", so a second ingest of the same
// game (a retry, a race) stores nothing and credits nothing.

import {
  GameMode,
  GameType,
  HumansVsNations,
} from "@openfront/engine-api/game/GameTypes";
import type { GameConfig } from "@openfront/engine-api/Schemas";
import type { GameRecord } from "@openfront/shared/WireSchemas";
import { hostCheatsEnabled } from "src/server/ConfigPatch";
import type { GameBucket, IngestGameRecord, IngestOptions } from "./contracts";
import { all, normalizeTag } from "./db";
import {
  bindNumbered,
  creditStatements,
  ineligibleReason,
  planCredit,
  winnerClientIds,
  type GameFacts,
} from "./economy/gameCredit";
import { evaluateAfterGame } from "./verification";

export function bucketFor(record: GameRecord): GameBucket {
  const c = record.info.config;
  switch (c.rankedType) {
    case "1v1":
    case "2v2":
    case "clanwars":
      return c.rankedType;
    case "ffa":
      return "ffa";
  }
  if (c.gameMode === GameMode.FFA) return "ffa";
  if (c.gameMode === GameMode.Team) {
    return c.playerTeams === HumansVsNations ? "hvn" : "team";
  }
  return "other";
}

/**
 * The engine's default win threshold, in tenths of a percent
 * (engine-lib Config.ts PERCENT_TILES_OWNED_TO_WIN * 10).
 */
export const DEFAULT_WIN_THRESHOLD_TENTHS = 800;

/**
 * Whether a game ran with host cheats or settings that make a win cheap
 * (audit #9): any cheat (infinite gold or troops, instant build, the host
 * cheat block) or a win threshold below the default. Such games earn nothing.
 */
export function hasCustomRules(c: GameConfig): boolean {
  return (
    hostCheatsEnabled(c.hostCheats) ||
    c.infiniteGold === true ||
    c.infiniteTroops === true ||
    c.instantBuild === true ||
    (typeof c.winThresholdTenths === "number" &&
      c.winThresholdTenths < DEFAULT_WIN_THRESHOLD_TENTHS)
  );
}

/** GameFacts from a record; `userIds` are the accounts that may be credited. */
export function factsFromRecord(
  record: GameRecord,
  opts: IngestOptions,
  liveUserIds: ReadonlySet<string>,
  /** Bot accounts (users.is_bot): no ip group, so each counts as its own network. */
  botUserIds: ReadonlySet<string> = new Set(),
): GameFacts {
  const info = record.info;
  const authed = new Set(opts.authedClientIds);
  const winners = winnerClientIds(info.winner);
  const teamNames = [
    ...new Set(
      info.players.flatMap((p) => (p.team !== undefined ? [p.team] : [])),
    ),
  ].sort();
  const usedUsers = new Set<string>();
  const players = info.players.map((p) => {
    let userId: string | null = null;
    const pid = p.persistentID;
    if (
      pid &&
      authed.has(p.clientID) &&
      liveUserIds.has(pid) &&
      !usedUsers.has(pid)
    ) {
      userId = pid;
      usedUsers.add(pid);
    }
    return {
      clientId: p.clientID,
      userId,
      username: p.username,
      clanTag: p.clanTag ? normalizeTag(p.clanTag) : null,
      team: p.team !== undefined ? teamNames.indexOf(p.team) : null,
      won: winners.has(p.clientID),
      ipGroup:
        userId !== null && botUserIds.has(userId)
          ? null
          : (opts.ipGroupByClient[p.clientID] ?? null),
      vote: opts.votesByClient?.[p.clientID] ?? null,
    };
  });
  return {
    gameId: info.gameID,
    bucket: bucketFor(record),
    rankedType: info.config.rankedType ?? null,
    map: info.config.gameMap ?? null,
    private: info.config.gameType === GameType.Private,
    singleplayer: info.config.gameType === GameType.Singleplayer,
    startedAt: Number.isFinite(info.start) ? info.start : null,
    durationS: Math.max(0, Math.floor(info.duration)),
    humanCount: info.players.length,
    winnerJson: info.winner === undefined ? null : JSON.stringify(info.winner),
    statsAgreed: info.statsAgreed === true,
    gitCommit: record.gitCommit,
    matchmade: opts.matchmade,
    customRules: hasCustomRules(info.config),
    players,
  };
}

export const ingestGameRecord: IngestGameRecord = async (db, record, opts) => {
  const now = opts.now ?? Date.now();
  const gameId = record.info.gameID;

  const seen = await db
    .prepare(`SELECT 1 AS n FROM games WHERE game_id = ?`)
    .bind(gameId)
    .first();
  if (seen) return { status: "duplicate" };

  // Accounts that exist, are not deleted and not banned.
  const candidates = record.info.players.flatMap((p) =>
    p.persistentID && opts.authedClientIds.includes(p.clientID)
      ? [p.persistentID]
      : [],
  );
  const liveRows =
    candidates.length === 0
      ? []
      : await all<{ id: string; is_bot: number }>(
          db,
          `SELECT id, is_bot FROM users WHERE id IN (SELECT value FROM json_each(?))
             AND deleted_at IS NULL AND role <> 'banned'`,
          JSON.stringify(candidates),
        );
  const live = new Set(liveRows.map((r) => r.id));
  const bots = new Set(liveRows.filter((r) => r.is_bot === 1).map((r) => r.id));

  const facts = factsFromRecord(record, opts, live, bots);
  // Every player in the record must be a live bot account: a player with no
  // account here (unauthenticated, or banned/deleted since) is not a bot.
  const botsOnly =
    facts.players.length > 0 &&
    facts.players.every((p) => p.userId !== null && bots.has(p.userId));
  // A game of bots only needs no vote agreement either. Its result is
  // rarely agreed: the losing bot leaves before it votes, so only the winner
  // votes, and the edge has no winner replay to confirm a lone vote
  // (GameRoom replayWinner, GameServer.settleWinner). The bots are the
  // admin's own accounts, so nobody is colluding and the server's settled
  // winner stands. A game with any person in it keeps the agreement rule.
  // The stored stats_agreed keeps what the votes said.
  const votesAgreed = facts.statsAgreed;
  if (botsOnly) facts.statsAgreed = true;
  const ineligible = ineligibleReason(facts);
  // A matchmade ranked game waits for the offline verifier even when every
  // vote agreed (audit #4): two colluding accounts can agree on anything.
  // Not a game of bots only: they are the admin's own accounts, so nobody is
  // colluding, and their result stands (see above). A game with any person
  // in it is held as usual.
  const holdRanked =
    ineligible === null &&
    facts.matchmade &&
    (facts.bucket === "1v1" || facts.bucket === "2v2") &&
    !botsOnly;
  const pending =
    facts.rankedType !== null &&
    opts.turnsKept &&
    (ineligible === "not_agreed" || holdRanked);
  const eligible = ineligible === null && !pending;
  const reason =
    ineligible ?? (pending ? ("pending_verification" as const) : null);

  const stmts: D1PreparedStatement[] = [];
  let creditedIdx = -1;
  if (eligible) {
    const rows = await planCredit(db, facts, now);
    const credit = await creditStatements(db, facts, rows, "new", now);
    creditedIdx = stmts.length;
    stmts.push(credit.creditedQuery, ...credit.writes);
  }
  const gameIdx = stmts.length;
  stmts.push(
    db
      .prepare(
        `INSERT INTO games (game_id, bucket, ranked_type, map, private, started_at, duration_s,
                            human_count, winner_json, stats_agreed, git_commit, verify_state,
                            applied, ingested_at, matchmade)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (game_id) DO NOTHING`,
      )
      .bind(
        gameId,
        facts.bucket,
        facts.rankedType,
        facts.map,
        facts.private ? 1 : 0,
        facts.startedAt,
        facts.durationS,
        facts.humanCount,
        facts.winnerJson,
        votesAgreed ? 1 : 0,
        facts.gitCommit,
        pending ? "pending" : "none",
        eligible ? 1 : 0,
        now,
        facts.matchmade ? 1 : 0,
      ),
    bindNumbered(
      db,
      `INSERT INTO game_players (game_id, client_id, user_id, username, clan_tag, team, won, ip_group, vote)
       SELECT ?1, json_extract(value, '$.clientId'), json_extract(value, '$.userId'),
              json_extract(value, '$.username'), json_extract(value, '$.clanTag'),
              json_extract(value, '$.team'), json_extract(value, '$.won'),
              json_extract(value, '$.ipGroup'), json_extract(value, '$.vote')
         FROM json_each(?2) WHERE true
       ON CONFLICT DO NOTHING`,
      [
        gameId,
        JSON.stringify(
          facts.players.map((p) => ({ ...p, won: p.won ? 1 : 0 })),
        ),
      ],
    ),
  );

  const results = await db.batch(stmts);
  if ((results[gameIdx].meta?.changes ?? 0) === 0)
    return { status: "duplicate" };
  const credited =
    creditedIdx >= 0
      ? ((results[creditedIdx].results ?? []) as { u: string }[]).map(
          (r) => r.u,
        )
      : [];
  // Account verification counts credited games: re-check the accounts this
  // game credited that are not settled yet, and record every signed-in
  // player's game connection ip group as an anti-alt signal (never fails the
  // ingest).
  await evaluateAfterGame(db, credited, now, facts.players);
  return {
    status: "stored",
    bucket: facts.bucket,
    verifyState: pending ? "pending" : "none",
    applied: eligible,
    ...(reason !== null ? { reason } : {}),
    credited,
  };
};
