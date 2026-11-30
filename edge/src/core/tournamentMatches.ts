// Tournament matches: games the host creates inside a tournament
// (migrations/0017_tournament_matches.sql). Each open match is a real
// GameRoom private lobby made by the server, listed only on its tournament's
// page: never in the public lobby list or a matchmaking queue, and no lobby
// creator (only the host, through these routes, starts it).
//
// Rules (checked here; the routes add requireAdmin and the mutation gate):
// - only an admin creates, edits, opens, starts or cancels a match;
// - a match belongs to a static tournament (STATIC_TOURNAMENTS, the slug the
//   client's Tournaments.ts uses) or to a tournaments row;
// - entry 'open': anyone with the tournament page can join; 'registered'
//   (sign-up tournaments only): the room's allowlist holds the accepted
//   members of the match's approved teams, each team pinned to its own
//   in-game team; anyone may still spectate;
// - a scheduled match's lobby opens OPEN_LEAD_MS before its time (cron, or
//   the next page view) and starts at that time; any other lobby starts
//   when the host presses Start;
// - a lobby nobody started goes back to 'scheduled' when its room ends; a
//   played game becomes 'finished' with its winner from the game record.
// Public reads never carry created_by, account ids or the room allowlist.

import {
  Difficulty,
  Duos,
  GameMapSize,
  GameMapType,
  GameMode,
  GameType,
  Quads,
  Trios,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import {
  type GameConfig,
  type GameConfigPatch,
  MAX_BOTS,
} from "@openfront/engine-api/Schemas";
import type { GameRecord } from "@openfront/shared/WireSchemas";
import { z } from "zod";
import type { Env } from "../env";
import { newGameId } from "../game/runtime";
import { HttpError } from "../http";
import {
  gameRoomStub,
  lobbyDirectoryStub,
  type GameRoomInitParams,
  type TournamentRoomSummary,
} from "./contracts";
import { all, changes, first, newPublicId } from "./db";

/** Tournaments that live in the client (Tournaments.ts), by slug. */
export const STATIC_TOURNAMENTS: Readonly<
  Record<string, { name: string; teamSize: number }>
> = {
  "kon-quest-duos-2026": { name: "KON_QUEST Duos 2026", teamSize: 2 },
};

/** A scheduled match's lobby opens this long before its start. */
export const OPEN_LEAD_MS = 15 * 60 * 1000;
/** Matches one tournament lists (newest first beyond this are dropped). */
const LIST_LIMIT = 100;
const MATCH_STATUSES = [
  "scheduled",
  "lobby",
  "live",
  "finished",
  "cancelled",
] as const;
export type MatchStatus = (typeof MATCH_STATUSES)[number];
export type MatchEntry = "open" | "registered";

export function matchError(status: number, code: string): HttpError {
  return new HttpError(status, code);
}

// --- Config -------------------------------------------------------------------------

const flag = z.boolean().default(false);
export const MatchConfigSchema = z
  .object({
    gameMap: z.enum(GameMapType),
    gameMapSize: z.enum(GameMapSize).default(GameMapSize.Normal),
    gameMode: z.enum(GameMode),
    /** Team mode: teams of 2/3/4, or a number of teams. */
    playerTeams: z
      .union([
        z.literal(Duos),
        z.literal(Trios),
        z.literal(Quads),
        z.number().int().min(2).max(64),
      ])
      .optional(),
    maxPlayers: z.number().int().min(2).max(150),
    difficulty: z.enum(Difficulty).default(Difficulty.Medium),
    bots: z.number().int().min(0).max(MAX_BOTS).default(0),
    nations: z
      .union([
        z.enum(["default", "disabled"]),
        z.number().int().min(1).max(400),
      ])
      .default("disabled"),
    instantBuild: flag,
    randomSpawn: flag,
    donateGold: flag,
    donateTroops: flag,
    infiniteGold: flag,
    infiniteTroops: flag,
    disabledUnits: z.array(z.enum(UnitType)).max(32).default([]),
    // The rest of Create Lobby's settings, under their GameConfig names and
    // with the engine schema's limits (packages/engine-api/src/Schemas.ts).
    // Omitted or null: off (the engine default). The doomsday clock is not
    // offered: `.strict()` refuses a config that carries it.
    /** Game length, in minutes. */
    maxTimerValue: z.number().int().min(1).max(120).nullable().optional(),
    /** Overtime: the win bar starts dropping after `startMinutes`. */
    overtime: z
      .object({
        enabled: z.boolean(),
        startMinutes: z.number().int().min(1).max(120).optional(),
      })
      .strict()
      .optional(),
    /** Tile share needed to win, in tenths of a percent (755 = 75.5%). */
    winThresholdTenths: z
      .number()
      .int()
      .min(100)
      .max(999)
      .nullable()
      .optional(),
    /** Seconds between Start and the game starting. */
    startDelay: z.number().int().min(0).max(600).nullable().optional(),
    /** PvP immunity after spawning, in ticks (10 a second; 2 hours at most). */
    spawnImmunityDuration: z
      .number()
      .int()
      .min(0)
      .max(120 * 60 * 10)
      .nullable()
      .optional(),
    /** Alliance length in minutes; 0 disables alliances. */
    customAllianceDuration: z
      .number()
      .int()
      .min(0)
      .max(15)
      .nullable()
      .optional(),
    goldMultiplier: z.number().min(0.1).max(1000).nullable().optional(),
    startingGold: z
      .number()
      .int()
      .min(0)
      .max(1_000_000_000)
      .nullable()
      .optional(),
    waterNukes: z.boolean().nullable().optional(),
    /** Players see "Anonymous" names (Create Lobby's Anonymous players). */
    anonymizeNames: z.boolean().optional(),
    /** Accounts (public ids) that still see real names: casters, staff. */
    nameRevealPublicIds: z.array(z.string().min(1).max(64)).max(200).optional(),
    /** Open matches: only these accounts may play (Create Lobby's whitelist). */
    allowedPublicIds: z.array(z.string().min(1).max(64)).max(200).optional(),
  })
  .strict();
export type MatchConfig = z.infer<typeof MatchConfigSchema>;

const time = z.number().int().min(0).max(8_640_000_000_000);
export const MatchCreateSchema = z.object({
  tournament: z.string().min(1).max(64),
  label: z.string().trim().min(1).max(80),
  bracket: z
    .string()
    .regex(/^[a-z0-9_]{1,32}$/)
    .nullable()
    .default(null),
  entry: z.enum(["open", "registered"]).default("open"),
  /** tournament_teams ids playing this match (entry 'registered'). */
  teams: z.array(z.string().min(1).max(32)).max(64).default([]),
  config: MatchConfigSchema,
  /** null: the host starts it. */
  scheduledAt: time.nullable().default(null),
});
export type MatchCreate = z.infer<typeof MatchCreateSchema>;

export const MatchPatchSchema = z
  .object({
    label: z.string().trim().min(1).max(80),
    bracket: z
      .string()
      .regex(/^[a-z0-9_]{1,32}$/)
      .nullable(),
    entry: z.enum(["open", "registered"]),
    teams: z.array(z.string().min(1).max(32)).max(64),
    config: MatchConfigSchema,
    scheduledAt: time.nullable(),
  })
  .partial()
  .strict();
export type MatchPatch = z.infer<typeof MatchPatchSchema>;

// --- Rows ---------------------------------------------------------------------------

export interface MatchRow {
  id: string;
  tournament_ref: string;
  label: string;
  bracket: string | null;
  status: MatchStatus;
  entry: MatchEntry;
  teams_json: string | null;
  config_json: string;
  scheduled_at: number | null;
  game_id: string | null;
  winner_json: string | null;
  created_by: string;
  created_at: number;
  updated_at: number;
  started_at: number | null;
  finished_at: number | null;
}

export interface MatchWinner {
  kind: "player" | "team" | "nation";
  /** In-game team name, the player's name, or the nation's. */
  name: string;
  /** Display names of the winning players. */
  players: string[];
  /** The tournament team that won (registered matches). */
  teamTag?: string;
  teamName?: string;
}

interface RefInfo {
  kind: "static" | "db";
  teamSize: number;
  draft: boolean;
}

async function resolveRef(db: D1Database, ref: string): Promise<RefInfo> {
  const s = STATIC_TOURNAMENTS[ref];
  if (s !== undefined)
    return { kind: "static", teamSize: s.teamSize, draft: false };
  const t = await first<{ team_size: number; status: string }>(
    db,
    `SELECT team_size, status FROM tournaments WHERE id = ?`,
    ref,
  );
  if (t === null) throw matchError(404, "tournament_not_found");
  return { kind: "db", teamSize: t.team_size, draft: t.status === "draft" };
}

async function loadMatch(db: D1Database, id: string): Promise<MatchRow> {
  const row = await first<MatchRow>(
    db,
    `SELECT * FROM tournament_matches WHERE id = ?`,
    id,
  );
  if (row === null) throw matchError(404, "match_not_found");
  return row;
}

const parseTeams = (row: Pick<MatchRow, "teams_json">): string[] =>
  row.teams_json === null ? [] : (JSON.parse(row.teams_json) as string[]);

interface TeamRoster {
  id: string;
  tag: string;
  name: string;
  publicIds: string[];
}

/** The approved teams among `ids`, with their accepted members' public ids. */
async function rosters(
  db: D1Database,
  tournamentId: string,
  ids: string[],
): Promise<TeamRoster[]> {
  if (ids.length === 0) return [];
  const teams = await all<{ id: string; tag: string; name: string }>(
    db,
    `SELECT id, tag, name FROM tournament_teams
      WHERE tournament_id = ? AND status = 'approved'
        AND id IN (${ids.map(() => "?").join(", ")})`,
    tournamentId,
    ...ids,
  );
  const members = await all<{ team_id: string; public_id: string }>(
    db,
    `SELECT m.team_id, u.public_id FROM tournament_members m JOIN users u ON u.id = m.user_id
      WHERE m.tournament_id = ? AND m.state = 'accepted' AND u.deleted_at IS NULL`,
    tournamentId,
  );
  const byId = new Map(teams.map((t) => [t.id, t]));
  return ids
    .map((id) => byId.get(id))
    .filter((t) => t !== undefined)
    .map((t) => ({
      ...t,
      publicIds: members
        .filter((m) => m.team_id === t.id)
        .map((m) => m.public_id),
    }));
}

/** Rejects a match the tournament cannot hold. */
async function checkMatch(
  db: D1Database,
  ref: string,
  info: RefInfo,
  entry: MatchEntry,
  teams: string[],
  config: MatchConfig,
): Promise<void> {
  if (config.gameMode === GameMode.Team && entry === "open") {
    if (config.playerTeams === undefined) {
      throw matchError(400, "bad_teams");
    }
  }
  if (entry !== "registered") return;
  // A static tournament's teams are not registered in the game.
  if (info.kind === "static") throw matchError(400, "no_registered_teams");
  const unique = [...new Set(teams)];
  if (unique.length !== teams.length || unique.length === 0) {
    throw matchError(400, "bad_teams");
  }
  const found = await rosters(db, ref, unique);
  if (found.length !== unique.length)
    throw matchError(400, "team_not_approved");
  if (config.gameMode === GameMode.Team && unique.length < 2) {
    throw matchError(400, "bad_teams");
  }
}

/**
 * The Create-Lobby settings a match turned on, as GameConfig fields (what a
 * private lobby's host would have sent). Settings left off are absent, so the
 * room keeps the engine defaults.
 */
function lobbySettings(config: MatchConfig): Partial<GameConfig> {
  const out: Partial<GameConfig> = {};
  const nullable = [
    "maxTimerValue",
    "winThresholdTenths",
    "startDelay",
    "spawnImmunityDuration",
    "customAllianceDuration",
    "goldMultiplier",
    "startingGold",
  ] as const;
  for (const k of nullable) {
    const v = config[k];
    if (v !== undefined && v !== null) out[k] = v;
  }
  if (config.waterNukes === true) out.waterNukes = true;
  if (config.overtime?.enabled === true) {
    out.overtime = {
      enabled: true,
      startMinutes: config.overtime.startMinutes ?? 30,
    };
  }
  if (config.anonymizeNames === true) {
    out.anonymizeNames = true;
    if ((config.nameRevealPublicIds?.length ?? 0) > 0) {
      out.nameRevealPublicIds = config.nameRevealPublicIds;
    }
  }
  if ((config.allowedPublicIds?.length ?? 0) > 0) {
    out.allowedPublicIds = config.allowedPublicIds;
  }
  return out;
}

/** The room's game config (the allowlist and team pins come from `teams`). */
export function roomConfig(
  config: MatchConfig,
  teams: TeamRoster[] | null,
): Partial<GameConfig> {
  const team = config.gameMode === GameMode.Team;
  const out: Partial<GameConfig> = {
    gameType: GameType.Private,
    gameMap: config.gameMap,
    gameMapSize: config.gameMapSize,
    gameMode: config.gameMode,
    maxPlayers: config.maxPlayers,
    difficulty: config.difficulty,
    bots: config.bots,
    nations: config.nations,
    instantBuild: config.instantBuild,
    randomSpawn: config.randomSpawn,
    donateGold: config.donateGold,
    donateTroops: config.donateTroops,
    infiniteGold: config.infiniteGold,
    infiniteTroops: config.infiniteTroops,
    disabledUnits: config.disabledUnits,
    ...lobbySettings(config),
  };
  if (team) {
    // A registered team game has one in-game team per tournament team.
    out.playerTeams = teams !== null ? teams.length : config.playerTeams;
  }
  if (teams !== null) {
    out.allowedPublicIds = teams.flatMap((t) => t.publicIds).slice(0, 200);
  }
  return out;
}

/**
 * The open lobby's config patch for an edited match: roomConfig, plus an
 * explicit "off" for every setting the edit turned off (a patch leaves an
 * absent key alone, src/server/ConfigPatch.ts).
 */
export function roomConfigPatch(
  config: MatchConfig,
  teams: TeamRoster[] | null,
): GameConfigPatch {
  return {
    maxTimerValue: null,
    winThresholdTenths: null,
    startDelay: null,
    spawnImmunityDuration: null,
    customAllianceDuration: null,
    goldMultiplier: null,
    startingGold: null,
    waterNukes: null,
    overtime: { enabled: false },
    anonymizeNames: false,
    nameRevealPublicIds: [],
    allowedPublicIds: [],
    ...roomConfig(config, teams),
  } as GameConfigPatch;
}

/** What the public sees of a match's config: no account ids. */
function publicConfig(config: MatchConfig): MatchConfig {
  const rest = { ...config };
  delete rest.allowedPublicIds;
  delete rest.nameRevealPublicIds;
  return rest;
}

// --- JSON -----------------------------------------------------------------------------

export interface MatchJson {
  id: string;
  tournament: string;
  label: string;
  bracket: string | null;
  status: MatchStatus;
  entry: MatchEntry;
  teams: { id: string; tag: string; name: string }[];
  config: MatchConfig;
  scheduledAt: number | null;
  gameID: string | null;
  players: number | null;
  spectators: number | null;
  startsAt: number | null;
  winner: MatchWinner | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}

function matchJson(
  row: MatchRow,
  teamNames: Map<string, { tag: string; name: string }>,
  live: TournamentRoomSummary | null,
  admin: boolean,
): MatchJson {
  const open = row.status === "lobby" || row.status === "live";
  const config = JSON.parse(row.config_json) as MatchConfig;
  return {
    id: row.id,
    tournament: row.tournament_ref,
    label: row.label,
    bracket: row.bracket,
    status: row.status,
    entry: row.entry,
    teams: parseTeams(row).flatMap((id) => {
      const t = teamNames.get(id);
      return t === undefined ? [] : [{ id, tag: t.tag, name: t.name }];
    }),
    // Allowlists and name reveals hold account ids: the host's view only.
    config: admin ? config : publicConfig(config),
    scheduledAt: row.scheduled_at,
    gameID: open ? row.game_id : null,
    players: live?.players ?? null,
    spectators: live?.spectators ?? null,
    startsAt: live?.startsAt ?? null,
    winner:
      row.winner_json === null
        ? null
        : (JSON.parse(row.winner_json) as MatchWinner),
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

async function teamNamesOf(
  db: D1Database,
  rows: MatchRow[],
): Promise<Map<string, { tag: string; name: string }>> {
  const ids = [...new Set(rows.flatMap(parseTeams))];
  if (ids.length === 0) return new Map();
  const teams = await all<{ id: string; tag: string; name: string }>(
    db,
    `SELECT id, tag, name FROM tournament_teams WHERE id IN (${ids.map(() => "?").join(", ")})`,
    ...ids,
  );
  return new Map(teams.map((t) => [t.id, { tag: t.tag, name: t.name }]));
}

// --- Rooms ----------------------------------------------------------------------------

/**
 * The live state of an open match's room. A room that is gone (an eviction,
 * a deploy) puts the match back: a lobby to 'scheduled', a game to
 * 'finished' without a winner.
 */
async function liveState(
  env: Env,
  row: MatchRow,
  now: number,
): Promise<TournamentRoomSummary | null> {
  if (
    row.game_id === null ||
    (row.status !== "lobby" && row.status !== "live")
  ) {
    return null;
  }
  let s: TournamentRoomSummary | null = null;
  try {
    s = await gameRoomStub(env, row.game_id).tournamentSummary();
  } catch {
    return null; // unknown, not gone
  }
  if (s === null || s.phase === "finished") {
    await markMatchEnded(
      env.DB,
      row.id,
      row.game_id,
      row.status === "live",
      now,
    );
    Object.assign(row, await loadMatch(env.DB, row.id));
    return null;
  }
  return s;
}

/**
 * Opens the match's lobby: a private GameRoom with no lobby creator. Race
 * safe: the match takes the new game id first, so a second opener stops.
 */
export async function openMatch(
  env: Env,
  id: string,
  now: number,
): Promise<MatchRow> {
  const row = await loadMatch(env.DB, id);
  if (row.status !== "scheduled") throw matchError(409, "match_not_scheduled");
  const config = JSON.parse(row.config_json) as MatchConfig;
  const teams =
    row.entry === "registered"
      ? await rosters(env.DB, row.tournament_ref, parseTeams(row))
      : null;
  if (teams !== null && teams.length === 0) {
    throw matchError(400, "team_not_approved");
  }
  const gameID = newGameId();
  const took = changes(
    await env.DB.prepare(
      `UPDATE tournament_matches SET status = 'lobby', game_id = ?, updated_at = ?
        WHERE id = ? AND status = 'scheduled'`,
    )
      .bind(gameID, now, id)
      .run(),
  );
  if (took === 0) throw matchError(409, "match_not_scheduled");
  const revert = () =>
    env.DB.prepare(
      `UPDATE tournament_matches SET status = 'scheduled', game_id = NULL, updated_at = ?
        WHERE id = ? AND game_id = ?`,
    )
      .bind(now, id, gameID)
      .run();
  const directory = lobbyDirectoryStub(env);
  // One open room per match: the directory's per-creator slot, keyed by match.
  const claim = await directory.claimPrivateLobby(`tournament:${id}`, gameID);
  if (!claim.ok) {
    await revert();
    throw claim.reason === "budget"
      ? matchError(503, "server_at_capacity")
      : matchError(409, "match_room_open");
  }
  const params: GameRoomInitParams = {
    gameID,
    origin: "private",
    gameConfig: roomConfig(config, teams),
    // A scheduled match starts at its time, if it is still ahead.
    startsAt:
      row.scheduled_at !== null && row.scheduled_at > now
        ? row.scheduled_at
        : undefined,
    matchmakingTeams:
      teams !== null && config.gameMode === GameMode.Team
        ? teams.map((t) => [...t.publicIds])
        : undefined,
    tournament: {
      matchId: id,
      teams:
        teams !== null && config.gameMode === GameMode.Team
          ? teams.map((t) => ({ tag: t.tag, name: t.name }))
          : undefined,
    },
  };
  const res = await gameRoomStub(env, gameID).init(params);
  if (!res.ok) {
    await directory.releasePrivateLobby(gameID);
    await revert();
    throw matchError(400, "bad_config");
  }
  return loadMatch(env.DB, id);
}

/** Opens every scheduled lobby that is due (cron, and page views). */
export async function openDueMatches(
  env: Env,
  now: number,
  ref?: string,
): Promise<void> {
  const due = await all<{ id: string }>(
    env.DB,
    `SELECT id FROM tournament_matches
      WHERE status = 'scheduled' AND scheduled_at IS NOT NULL
        AND scheduled_at > ? AND scheduled_at <= ?
        ${ref === undefined ? "" : "AND tournament_ref = ?"}
      LIMIT 10`,
    now,
    now + OPEN_LEAD_MS,
    ...(ref === undefined ? [] : [ref]),
  );
  for (const m of due) {
    try {
      await openMatch(env, m.id, now);
    } catch (e) {
      console.warn(`tournament match ${m.id} did not open`, e);
    }
  }
}

// --- Admin --------------------------------------------------------------------------

export async function createMatch(
  env: Env,
  input: MatchCreate,
  createdBy: string,
  now: number,
): Promise<MatchJson> {
  const info = await resolveRef(env.DB, input.tournament);
  await checkMatch(
    env.DB,
    input.tournament,
    info,
    input.entry,
    input.teams,
    input.config,
  );
  const id = newPublicId();
  await env.DB.prepare(
    `INSERT INTO tournament_matches (id, tournament_ref, label, bracket, status, entry, teams_json,
                                     config_json, scheduled_at, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'scheduled', ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      input.tournament,
      input.label,
      input.bracket,
      input.entry,
      input.entry === "registered" ? JSON.stringify(input.teams) : null,
      JSON.stringify(input.config),
      input.scheduledAt,
      createdBy,
      now,
      now,
    )
    .run();
  // Host-started, or due soon: the lobby opens now.
  if (input.scheduledAt === null || input.scheduledAt <= now + OPEN_LEAD_MS) {
    try {
      await openMatch(env, id, now);
    } catch (error) {
      // The match is saved either way: it stays scheduled and the host opens
      // it with Open (or the cron does, when it is due) once rooms are back.
      console.warn(`tournament match ${id}: lobby not opened: ${error}`);
    }
  }
  return adminMatch(env, id, now);
}

export async function updateMatch(
  env: Env,
  id: string,
  patch: MatchPatch,
  now: number,
): Promise<MatchJson> {
  const row = await loadMatch(env.DB, id);
  if (row.status === "finished" || row.status === "cancelled") {
    throw matchError(409, "match_locked");
  }
  const open = row.status !== "scheduled";
  // Who may join is fixed once the lobby is open (players are in it).
  if (open && (patch.entry !== undefined || patch.teams !== undefined)) {
    throw matchError(409, "match_locked");
  }
  if (row.status === "live" && patch.config !== undefined) {
    throw matchError(409, "match_locked");
  }
  const entry = patch.entry ?? row.entry;
  const teams = patch.teams ?? parseTeams(row);
  const config = patch.config ?? (JSON.parse(row.config_json) as MatchConfig);
  const info = await resolveRef(env.DB, row.tournament_ref);
  await checkMatch(env.DB, row.tournament_ref, info, entry, teams, config);
  await env.DB.prepare(
    `UPDATE tournament_matches SET label = ?, bracket = ?, entry = ?, teams_json = ?, config_json = ?,
            scheduled_at = ?, updated_at = ? WHERE id = ?`,
  )
    .bind(
      patch.label ?? row.label,
      patch.bracket !== undefined ? patch.bracket : row.bracket,
      entry,
      entry === "registered" ? JSON.stringify(teams) : null,
      JSON.stringify(config),
      patch.scheduledAt !== undefined ? patch.scheduledAt : row.scheduled_at,
      now,
      id,
    )
    .run();
  if (row.status === "lobby" && row.game_id !== null) {
    const room = gameRoomStub(env, row.game_id);
    if (patch.config !== undefined) {
      const regTeams =
        entry === "registered"
          ? await rosters(env.DB, row.tournament_ref, teams)
          : null;
      await room.tournamentConfig(roomConfigPatch(config, regTeams));
    }
    if (patch.scheduledAt !== undefined) {
      await room.tournamentStartsAt(
        patch.scheduledAt !== null && patch.scheduledAt > now
          ? patch.scheduledAt
          : null,
      );
    }
  }
  return adminMatch(env, id, now);
}

/** Starts the open lobby now (the players in it load the map). */
export async function startMatch(
  env: Env,
  id: string,
  now: number,
): Promise<MatchJson> {
  let row = await loadMatch(env.DB, id);
  if (row.status === "scheduled") row = await openMatch(env, id, now);
  if (row.status !== "lobby" || row.game_id === null) {
    throw matchError(409, "match_not_open");
  }
  const res = await gameRoomStub(env, row.game_id).tournamentStart();
  if (res !== "ok") throw matchError(409, `match_${res}`);
  return adminMatch(env, id, now);
}

export async function cancelMatch(
  env: Env,
  id: string,
  now: number,
): Promise<MatchJson> {
  const row = await loadMatch(env.DB, id);
  if (row.status === "finished" || row.status === "cancelled") {
    throw matchError(409, "match_locked");
  }
  await env.DB.prepare(
    `UPDATE tournament_matches SET status = 'cancelled', updated_at = ?, finished_at = ? WHERE id = ?`,
  )
    .bind(now, now, id)
    .run();
  if (row.game_id !== null && row.status !== "scheduled") {
    try {
      await gameRoomStub(env, row.game_id).tournamentCancel();
    } catch (e) {
      console.warn(`tournament match ${id}: cancel room failed`, e);
    }
  }
  return adminMatch(env, id, now);
}

/** Who is in the open room (the host's view; display names only). */
export async function matchRoster(env: Env, id: string) {
  const row = await loadMatch(env.DB, id);
  if (
    row.game_id === null ||
    (row.status !== "lobby" && row.status !== "live")
  ) {
    return { clients: [] };
  }
  return {
    clients: (await gameRoomStub(env, row.game_id).tournamentRoster()) ?? [],
  };
}

/** One match as the host sees it. */
export async function adminMatch(env: Env, id: string, now: number) {
  const row = await loadMatch(env.DB, id);
  const live = await liveState(env, row, now);
  return matchJson(row, await teamNamesOf(env.DB, [row]), live, true);
}

// --- Public ---------------------------------------------------------------------------

/** A tournament's matches, newest scheduled first; opens due lobbies. */
export async function listMatches(
  env: Env,
  ref: string,
  now: number,
  { admin = false } = {},
): Promise<MatchJson[]> {
  const info = await resolveRef(env.DB, ref);
  if (info.draft && !admin) throw matchError(404, "tournament_not_found");
  await openDueMatches(env, now, ref);
  const rows = await all<MatchRow>(
    env.DB,
    `SELECT * FROM tournament_matches WHERE tournament_ref = ?
      ORDER BY created_at DESC LIMIT ${LIST_LIMIT}`,
    ref,
  );
  const visible = admin ? rows : rows.filter((r) => r.status !== "cancelled");
  const lives = await Promise.all(visible.map((r) => liveState(env, r, now)));
  const names = await teamNamesOf(env.DB, visible);
  return visible.map((r, i) => matchJson(r, names, lives[i], admin));
}

export async function getMatch(env: Env, id: string, now: number) {
  const row = await loadMatch(env.DB, id);
  const info = await resolveRef(env.DB, row.tournament_ref);
  if (info.draft || row.status === "cancelled") {
    throw matchError(404, "match_not_found");
  }
  const live = await liveState(env, row, now);
  return matchJson(row, await teamNamesOf(env.DB, [row]), live, false);
}

// --- Room hooks (GameRoom) -----------------------------------------------------------

/** The room's game started. */
export async function markMatchLive(
  db: D1Database,
  matchId: string,
  gameID: string,
  now: number,
): Promise<void> {
  await db
    .prepare(
      `UPDATE tournament_matches SET status = 'live', started_at = ?, updated_at = ?
        WHERE id = ? AND game_id = ? AND status = 'lobby'`,
    )
    .bind(now, now, matchId, gameID)
    .run();
}

/**
 * The room ended: a played game is finished; a lobby nobody started goes
 * back to scheduled (the host may open it again). A cancelled match stays so.
 */
export async function markMatchEnded(
  db: D1Database,
  matchId: string,
  gameID: string,
  started: boolean,
  now: number,
): Promise<void> {
  if (started) {
    await db
      .prepare(
        `UPDATE tournament_matches SET status = 'finished', finished_at = coalesce(finished_at, ?), updated_at = ?
          WHERE id = ? AND game_id = ? AND status IN ('lobby', 'live')`,
      )
      .bind(now, now, matchId, gameID)
      .run();
    return;
  }
  await db
    .prepare(
      `UPDATE tournament_matches SET status = 'scheduled', game_id = NULL, updated_at = ?
        WHERE id = ? AND game_id = ? AND status IN ('lobby', 'live')`,
    )
    .bind(now, matchId, gameID)
    .run();
}

/** Stores the winner of the match's game (from its game record). */
export async function recordMatchWinner(
  db: D1Database,
  matchId: string,
  gameID: string,
  winner: MatchWinner | null,
  now: number,
): Promise<void> {
  await db
    .prepare(
      `UPDATE tournament_matches SET status = 'finished', winner_json = ?, finished_at = ?, updated_at = ?
        WHERE id = ? AND game_id = ? AND status IN ('lobby', 'live', 'finished')`,
    )
    .bind(
      winner === null ? null : JSON.stringify(winner),
      now,
      now,
      matchId,
      gameID,
    )
    .run();
}

/**
 * The winner of a game record. `publicIdOf` maps a clientID to the account's
 * public id (the room knows it; the record does not), and `teams` runs
 * parallel to the room's matchmakingTeams.
 */
export function winnerOf(
  record: Pick<GameRecord, "info">,
  publicIdOf: (clientID: string) => string | undefined,
  teams?: { tag: string; name: string; publicIds: string[] }[],
): MatchWinner | null {
  const w = record.info.winner;
  if (w === undefined) return null;
  const players = record.info.players;
  const nameOf = (id: string) =>
    players.find((p) => p.clientID === id)?.username ?? id;
  if (w[0] === "nation") {
    return { kind: "nation", name: w[1], players: [] };
  }
  const ids =
    w[0] === "player"
      ? w.slice(1)
      : w.length > 2
        ? w.slice(2)
        : players.filter((p) => p.team === w[1]).map((p) => p.clientID);
  const out: MatchWinner = {
    kind: w[0],
    name: w[0] === "player" ? nameOf(w[1]) : w[1],
    players: ids.map(nameOf),
  };
  if (teams !== undefined && teams.length > 0) {
    // The tournament team most of the winners play for.
    const votes = new Map<number, number>();
    for (const id of ids) {
      const pub = publicIdOf(id);
      const i = teams.findIndex(
        (t) => pub !== undefined && t.publicIds.includes(pub),
      );
      if (i !== -1) votes.set(i, (votes.get(i) ?? 0) + 1);
    }
    let best = -1;
    let bestN = 0;
    for (const [i, n] of votes) {
      if (n > bestN) {
        best = i;
        bestN = n;
      }
    }
    if (best !== -1) {
      out.teamTag = teams[best].tag;
      out.teamName = teams[best].name;
    }
  }
  return out;
}

export { MATCH_STATUSES };
