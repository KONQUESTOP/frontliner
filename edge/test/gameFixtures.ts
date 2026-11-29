// WP3 fixtures: GameRecords for ingest, clans, and small D1 readers.

import { GameMode, GameType } from "@openfront/engine-api/game/GameTypes";
import type { GameRecord } from "@openfront/shared/WireSchemas";
import { env } from "cloudflare:test";
import type { IngestOptions } from "../src/core/contracts";
import { ingestGameRecord } from "../src/core/ingest";
import type { TestUser } from "./helpers";

let seq = 0;
const ALPHA = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";

/** An 8-char id like the game's generateID. */
export function testId(): string {
  let s = "";
  let n = ++seq * 7919 + Math.floor(Math.random() * 1e9);
  for (let i = 0; i < 8; i++) {
    s += ALPHA[n % ALPHA.length];
    n = Math.floor(n / ALPHA.length) + i * 31 + Math.floor(Math.random() * 97);
  }
  return s;
}

export interface FixturePlayer {
  user?: TestUser;
  /** A persistentID with no verified account behind it (a guest claim). */
  persistentId?: string;
  clientId?: string;
  username?: string;
  clanTag?: string;
  team?: string;
  /** Not in authedClientIds although it has a user. */
  unauthed?: boolean;
  ipGroup?: string;
  vote?: string;
}

export interface FixtureGame {
  gameId?: string;
  mode?: GameMode;
  gameType?: GameType;
  rankedType?: "1v1" | "2v2" | "ffa" | "clanwars";
  playerTeams?: string | number;
  durationS?: number;
  statsAgreed?: boolean;
  /** Index into players (player win), team name (team win), "nation", or none. */
  winner?: number | { team: string } | "nation" | null;
  players: FixturePlayer[];
}

export interface BuiltGame {
  record: GameRecord;
  opts: IngestOptions;
  clientIds: string[];
}

export function buildGame(
  g: FixtureGame,
  extra: Partial<IngestOptions> = {},
): BuiltGame {
  const gameId = g.gameId ?? testId();
  const players = g.players.map((p, i) => ({
    clientID: p.clientId ?? testId(),
    username: p.username ?? p.user?.username ?? `guest${i}`,
    clanTag: p.clanTag ?? null,
    persistentID: p.user?.id ?? p.persistentId ?? null,
    stats: {},
    ...(p.team !== undefined ? { team: p.team } : {}),
  }));
  let winner: unknown;
  if (typeof g.winner === "number") {
    winner = ["player", players[g.winner].clientID];
  } else if (g.winner === "nation") {
    winner = ["nation", "Nation X"];
  } else if (g.winner && typeof g.winner === "object") {
    const team = g.winner.team;
    winner = [
      "team",
      team,
      ...players.filter((p) => p.team === team).map((p) => p.clientID),
    ];
  }
  const start = Date.now() - (g.durationS ?? 600) * 1000;
  const record = {
    info: {
      gameID: gameId,
      lobbyCreatedAt: start - 30_000,
      config: {
        gameMap: "World",
        difficulty: "Medium",
        gameType: g.gameType ?? GameType.Public,
        gameMode: g.mode ?? GameMode.FFA,
        ...(g.rankedType ? { rankedType: g.rankedType } : {}),
        ...(g.playerTeams !== undefined ? { playerTeams: g.playerTeams } : {}),
      },
      players,
      start,
      end: start + (g.durationS ?? 600) * 1000,
      duration: g.durationS ?? 600,
      num_turns: 6000,
      winner,
      lobbyFillTime: 0,
      statsAgreed: g.statsAgreed ?? true,
    },
    version: "v0.0.2",
    gitCommit: "DEV",
    turns: [],
  } as unknown as GameRecord;

  const authedClientIds: string[] = [];
  const ipGroupByClient: Record<string, string> = {};
  const votesByClient: Record<string, string> = {};
  g.players.forEach((p, i) => {
    const cid = players[i].clientID;
    if (p.user && !p.unauthed) authedClientIds.push(cid);
    ipGroupByClient[cid] = p.ipGroup ?? `grp-${cid}`;
    if (p.vote !== undefined) votesByClient[cid] = p.vote;
  });
  return {
    record,
    clientIds: players.map((p) => p.clientID),
    opts: {
      authedClientIds,
      ipGroupByClient,
      turnsKept: false,
      matchmade: false,
      votesByClient,
      ...extra,
    },
  };
}

export async function ingest(
  g: FixtureGame,
  extra: Partial<IngestOptions> = {},
) {
  const built = buildGame(g, extra);
  const res = await ingestGameRecord(env.DB, built.record, built.opts);
  return { ...built, res };
}

export async function stats(userId: string, mode: string) {
  return env.DB.prepare(
    `SELECT * FROM player_stats WHERE user_id = ? AND mode = ?`,
  )
    .bind(userId, mode)
    .first<{ wins: number; losses: number; elo: number; peak_elo: number }>();
}

export async function bpXp(userId: string) {
  return env.DB.prepare(
    `SELECT xp, xp_today, xp_day FROM bp_progress WHERE user_id = ? ORDER BY season_id DESC LIMIT 1`,
  )
    .bind(userId)
    .first<{ xp: number; xp_today: number; xp_day: number }>();
}

export async function wallet(userId: string) {
  return env.DB.prepare(`SELECT * FROM wallets WHERE user_id = ?`)
    .bind(userId)
    .first<{
      caps: number;
      common_tickets: number;
      rare_tickets: number;
      plutonium: number;
    }>();
}

export async function ledgerSum(userId: string) {
  return env.DB.prepare(
    `SELECT coalesce(sum(d_caps), 0) AS caps, coalesce(sum(d_common), 0) AS common,
            coalesce(sum(d_rare), 0) AS rare,
            coalesce(sum(d_plutonium), 0) AS plutonium, count(*) AS n
       FROM ledger WHERE user_id = ?`,
  )
    .bind(userId)
    .first<{
      caps: number;
      common: number;
      rare: number;
      plutonium: number;
      n: number;
    }>();
}

/** A clan with the given members (first is leader). Direct D1 rows. */
export async function makeClan(
  tag: string,
  name: string,
  members: TestUser[],
): Promise<void> {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO clans (tag, name, created_by, created_at) VALUES (?, ?, ?, ?)`,
    ).bind(tag, name, members[0].id, now),
    ...members.map((m, i) =>
      env.DB.prepare(
        `INSERT INTO clan_members (user_id, tag, role, joined_at) VALUES (?, ?, ?, ?)`,
      ).bind(m.id, tag, i === 0 ? "leader" : "member", now),
    ),
  ]);
}
