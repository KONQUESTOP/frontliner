// The public lobby list and the registry of live rooms (singleton,
// idFromName("directory"), docs/Frontliner-Cloudflare.md §7.4).
//
// Public lobbies are VIRTUAL: the directory rolls each one's config with the
// ported MapPlaylist (land tiles from edge/src/generated/landTiles.json) and
// advertises it with a countdown, but no GameRoom exists until the first
// player joins (`materialize`). Virtual lobbies are kept only while someone
// is subscribed to /lobbies; when the last subscriber leaves, the lobbies
// nobody joined are dropped and the directory hibernates with no alarm. One
// alarm per scheduled start; no polling. Rooms push changes by RPC (join or
// leave, start, end) and subscribers get the same lobby-list frames the Node
// worker sends (src/server/LobbyListWire.ts).
//
// The rooms table is also how the Worker routes: a game socket or lookup
// for an id the directory does not know never wakes a GameRoom (security
// audit #7), and each account may hold one open private lobby, created only
// while the day's request budget allows.
//
// Subscribers use the hibernation API (ctx.acceptWebSocket), so an idle
// directory costs no duration. Everything that must survive hibernation
// lives in DO SQLite.

import type { GameConfig } from "@openfront/engine-api/Schemas";
import type {
  AdminBudgetResponse,
  AdminLiveResponse,
} from "@openfront/shared/FrontlinerApiSchemas";
import {
  type GameInfo,
  SCHEDULED_PUBLIC_GAME_TYPES,
  type ScheduledPublicGameType,
} from "@openfront/shared/WireSchemas";
import { DurableObject } from "cloudflare:workers";
import type {
  InternalGameInfo,
  InternalPublicGames,
} from "src/server/IPCBridgeSchema";
import {
  encodeLobbyListFrame,
  LobbyListFrames,
} from "src/server/LobbyListWire";
import type { MapPlaylist } from "src/server/MapPlaylist";
import {
  gameRoomStub,
  type LobbyDirectoryRpc,
  type MaterializeResult,
  type RoomEndStats,
  type RoomUpdate,
} from "../core/contracts";
import {
  ARCHIVE_SOLO_WRITE_LIMIT,
  ARCHIVE_WRITE_LIMIT,
} from "../core/gameArchive";
import type { Env } from "../env";
import { edgeLog, edgePlaylist, newGameId } from "../game/runtime";

/** Lobbies advertised per scheduled type: the one counting down + the next three (owner: 4 per mode, the homepage mode view shows all four). */
export const QUEUED_LOBBIES_PER_TYPE = 4;
/** Countdown a lobby gets when it reaches the front (ServerEnv.gameCreationRate). */
export function lobbyCountdownMs(
  env: Pick<Env, "GAME_ENV" | "DEV_LOBBY_COUNTDOWN_MS">,
): number {
  if (env.GAME_ENV !== "dev") return 2 * 60 * 1000;
  // Local only (edge/.dev.vars): parties refuse a lobby that starts within
  // PARTY_JOIN_MIN_LEAD_MS, so testing them needs more than the 5 s default.
  const override = Number(env.DEV_LOBBY_COUNTDOWN_MS);
  return Number.isInteger(override) && override >= 1_000 && override <= 600_000
    ? override
    : 5_000;
}
/**
 * Owner's spending limit (2026-12-01): about $5 a month on top of the
 * Workers Paid plan. New public lobbies stop at BUDGET_STOP_FRACTION of
 * these daily figures, so a month at the cap every day stays near $5:
 * - requests: 300k/day x 0.97 x 30 = ~8.7M a month, 1M included, the rest
 *   at $0.15 per million = ~$1.2 (incoming WebSocket messages bill 20:1);
 * - duration: DAILY_ROOM_SECONDS_BUDGET below, ~$3.6.
 */
export const DAILY_REQUEST_BUDGET = 300_000;
export const BUDGET_STOP_FRACTION = 0.97;
/**
 * Game-room seconds a day at the billed 128 MB (a started game never
 * hibernates, so its wall-clock time is what costs). 185k x 0.97 x 0.128 GB
 * x 30 = ~690k GB-s a month; 400k included, the rest at $12.50 per million
 * GB-s = ~$3.6. With the request cap: ~$5 a month over the plan at most.
 */
export const DAILY_ROOM_SECONDS_BUDGET = 185_000;
/** Live rooms one account may have created (a lobby plus a running game). */
export const MAX_ROOMS_PER_CREATOR = 2;
/**
 * Public lobbies one IP may materialize per window: an upgrade with no
 * join behind it must not be able to spin up rooms without bound.
 */
export const MAX_MATERIALIZE_PER_IP = 6;
export const MATERIALIZE_WINDOW_MS = 10 * 60 * 1000;
/** Billed requests of a public room nobody joined (init, pushes, end). */
const UNJOINED_ROOM_REQUESTS = 4;
/** A room that has not reported for this long is presumed gone (max game is 3 h). */
const ROOM_STALE_MS = 4 * 60 * 60 * 1000;

interface LobbyRow {
  game_id: string;
  type: ScheduledPublicGameType;
  config: string;
  created_at: number;
  starts_at: number | null;
  materialized: number;
  clients: number;
  [k: string]: SqlStorageValue;
}

interface RoomRow {
  game_id: string;
  origin: string;
  phase: string;
  clients: number;
  created_at: number;
  starts_at: number | null;
  public_game_type: string | null;
  updated_at: number;
  /** Whether rooms_created counted it (public rooms count on first join). */
  charged: number;
  [k: string]: SqlStorageValue;
}

interface BudgetRow {
  day: number;
  rooms_created: number;
  room_messages: number;
  d1_writes: number;
  /** Billed requests reported by other DOs (Matchmaking alarms). */
  other_requests: number;
  /** Seconds rooms were alive (DO duration, billed by wall clock). */
  room_seconds: number;
  /** Game records written to the GAME_ARCHIVE KV (core/gameArchive.ts). */
  kv_writes: number;
  [k: string]: SqlStorageValue;
}

const utcDay = (ms: number) => Math.floor(ms / 86_400_000);
const OTHER_REQUESTS_BATCH = 50;
const OTHER_REQUESTS_FLUSH_MS = 60_000;

export class LobbyDirectory
  extends DurableObject<Env>
  implements LobbyDirectoryRpc
{
  private readonly log = edgeLog({ comp: "directory" });
  private playlist: MapPlaylist | null = null;
  // Full-vs-counts state; after a hibernation wake the first frame is a full.
  private readonly frames = new LobbyListFrames();
  // Requests not yet written to the budget row (see addOtherRequests).
  private pendingOther = 0;
  private pendingSince = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS lobbies (
      game_id TEXT PRIMARY KEY, type TEXT NOT NULL, config TEXT NOT NULL,
      created_at INTEGER NOT NULL, starts_at INTEGER,
      materialized INTEGER NOT NULL DEFAULT 0, clients INTEGER NOT NULL DEFAULT 0)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS rooms (
      game_id TEXT PRIMARY KEY, origin TEXT NOT NULL, phase TEXT NOT NULL,
      clients INTEGER NOT NULL, created_at INTEGER NOT NULL, starts_at INTEGER,
      public_game_type TEXT, updated_at INTEGER NOT NULL)`);
    // Every live room an account created, until it ends (not only until
    // it starts): a started game costs more than a lobby (audit #7, #13).
    sql.exec(`DROP TABLE IF EXISTS creators`);
    sql.exec(`CREATE TABLE IF NOT EXISTS creator_rooms (
      game_id TEXT PRIMARY KEY, creator TEXT NOT NULL, at INTEGER NOT NULL)`);
    sql.exec(
      `CREATE INDEX IF NOT EXISTS creator_rooms_creator ON creator_rooms (creator)`,
    );
    sql.exec(`CREATE TABLE IF NOT EXISTS materializers (
      ip TEXT NOT NULL, at INTEGER NOT NULL)`);
    sql.exec(
      `CREATE INDEX IF NOT EXISTS materializers_ip ON materializers (ip, at)`,
    );
    sql.exec(`CREATE TABLE IF NOT EXISTS budget (
      day INTEGER PRIMARY KEY, rooms_created INTEGER NOT NULL DEFAULT 0,
      room_messages INTEGER NOT NULL DEFAULT 0, d1_writes INTEGER NOT NULL DEFAULT 0,
      other_requests INTEGER NOT NULL DEFAULT 0)`);
    // A directory created before other_requests existed.
    const cols = sql
      .exec<{ name: string }>(`PRAGMA table_info(budget)`)
      .toArray()
      .map((c) => c.name);
    if (!cols.includes("other_requests")) {
      sql.exec(
        `ALTER TABLE budget ADD COLUMN other_requests INTEGER NOT NULL DEFAULT 0`,
      );
    }
    if (!cols.includes("room_seconds")) {
      sql.exec(
        `ALTER TABLE budget ADD COLUMN room_seconds INTEGER NOT NULL DEFAULT 0`,
      );
    }
    if (!cols.includes("kv_writes")) {
      sql.exec(
        `ALTER TABLE budget ADD COLUMN kv_writes INTEGER NOT NULL DEFAULT 0`,
      );
    }
    const roomCols = sql
      .exec<{ name: string }>(`PRAGMA table_info(rooms)`)
      .toArray()
      .map((c) => c.name);
    if (!roomCols.includes("charged")) {
      sql.exec(
        `ALTER TABLE rooms ADD COLUMN charged INTEGER NOT NULL DEFAULT 1`,
      );
    }
    // Messages already added to the budget per live room (rooms report
    // their running total while they play, so a long game counts as it
    // goes and a room that never reports its end is still counted).
    sql.exec(`CREATE TABLE IF NOT EXISTS room_messages (
      game_id TEXT PRIMARY KEY, counted INTEGER NOT NULL)`);
    const msgCols = sql
      .exec<{ name: string }>(`PRAGMA table_info(room_messages)`)
      .toArray()
      .map((c) => c.name);
    if (!msgCols.includes("seconds")) {
      sql.exec(
        `ALTER TABLE room_messages ADD COLUMN seconds INTEGER NOT NULL DEFAULT 0`,
      );
    }
  }

  // --- subscribers (/lobbies) ----------------------------------------------------

  async fetch(req: Request): Promise<Response> {
    if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return new Response("expected a WebSocket upgrade", { status: 426 });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    const changed = await this.ensureLobbies();
    const games = this.publicGames();
    // Prime the new subscriber with a full snapshot (counts-only deltas
    // cannot be applied without one).
    server.send(
      encodeLobbyListFrame(
        this.frames.fullMessage(games, this.env.GIT_COMMIT, true),
      ),
    );
    if (changed) this.broadcast(games);
    await this.scheduleAlarm();
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket): Promise<void> {
    // The feed is one-way; Node terminates a socket that talks.
    ws.close(1003, "unexpected message");
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    await this.subscriberLeft(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.subscriberLeft(ws);
  }

  private subscribers(except?: WebSocket): WebSocket[] {
    return this.ctx
      .getWebSockets()
      .filter((w) => w !== except && w.readyState === 1);
  }

  private async subscriberLeft(ws: WebSocket): Promise<void> {
    if (this.subscribers(ws).length > 0) return;
    // Nobody is watching: the queued lobbies stay (dropping and re-creating
    // them on every page load or lobby poll used the free tier's daily
    // storage writes, and broke joins to a lobby just picked), but only a
    // room someone joined keeps the alarm, and the DO, awake.
    this.flushOtherRequests();
    await this.scheduleAlarm();
  }

  // --- scheduling ------------------------------------------------------------------

  private lobbies(type?: ScheduledPublicGameType): LobbyRow[] {
    const sql = this.ctx.storage.sql;
    const rows =
      type === undefined
        ? sql.exec<LobbyRow>(`SELECT * FROM lobbies`).toArray()
        : sql
            .exec<LobbyRow>(`SELECT * FROM lobbies WHERE type = ?`, type)
            .toArray();
    // The one counting down first, then the queue oldest first.
    return rows.sort((a, b) => {
      if (a.starts_at !== null && b.starts_at !== null) {
        return a.starts_at - b.starts_at;
      }
      if (a.starts_at !== null) return -1;
      if (b.starts_at !== null) return 1;
      if (a.created_at !== b.created_at) return a.created_at - b.created_at;
      return a.game_id < b.game_id ? -1 : 1;
    });
  }

  private getPlaylist(): MapPlaylist {
    this.playlist ??= edgePlaylist();
    return this.playlist;
  }

  /**
   * Gives each type's front lobby a countdown and, while anyone is
   * subscribed, tops the queue up. Returns whether anything changed.
   */
  private async ensureLobbies(now = Date.now()): Promise<boolean> {
    let changed = this.expireStarted(now);
    const watching = this.subscribers().length > 0;
    const budgetOk = !this.overBudget(now);
    for (const type of SCHEDULED_PUBLIC_GAME_TYPES) {
      const list = this.lobbies(type);
      if (watching && budgetOk) {
        for (let n = list.length; n < QUEUED_LOBBIES_PER_TYPE; n++) {
          const config = await this.getPlaylist().gameConfig(type);
          const row: LobbyRow = {
            game_id: newGameId(),
            type,
            config: JSON.stringify(config),
            created_at: now + n,
            starts_at: null,
            materialized: 0,
            clients: 0,
          };
          this.ctx.storage.sql.exec(
            `INSERT INTO lobbies (game_id, type, config, created_at) VALUES (?, ?, ?, ?)`,
            row.game_id,
            row.type,
            row.config,
            row.created_at,
          );
          list.push(row);
          changed = true;
        }
      }
      const front = list[0];
      if (front !== undefined && front.starts_at === null) {
        const startsAt = now + lobbyCountdownMs(this.env);
        this.ctx.storage.sql.exec(
          `UPDATE lobbies SET starts_at = ? WHERE game_id = ?`,
          startsAt,
          front.game_id,
        );
        changed = true;
        if (front.materialized !== 0) {
          // The room already exists (someone joined while it was queued).
          await gameRoomStub(this.env, front.game_id)
            .setStartsAt(startsAt)
            .catch((error: unknown) =>
              this.log.warn(`setStartsAt failed: ${error}`),
            );
        }
      }
    }
    return changed;
  }

  /** Drops lobbies whose countdown is over (their room, if any, starts itself). */
  private expireStarted(now: number): boolean {
    const res = this.ctx.storage.sql.exec(
      `DELETE FROM lobbies WHERE starts_at IS NOT NULL AND starts_at <= ?`,
      now,
    );
    return res.rowsWritten > 0;
  }

  private async scheduleAlarm(): Promise<void> {
    const row = this.ctx.storage.sql
      .exec<{ t: number | null }>(
        this.subscribers().length > 0
          ? `SELECT min(starts_at) AS t FROM lobbies WHERE starts_at IS NOT NULL`
          : `SELECT min(starts_at) AS t FROM lobbies WHERE starts_at IS NOT NULL AND materialized != 0`,
      )
      .one();
    if (row.t === null) {
      await this.ctx.storage.deleteAlarm();
    } else {
      await this.ctx.storage.setAlarm(row.t);
    }
  }

  async alarm(): Promise<void> {
    this.flushOtherRequests();
    const changed = await this.ensureLobbies();
    if (changed) this.broadcast(this.publicGames());
    await this.scheduleAlarm();
  }

  private publicGames(now = Date.now()): InternalPublicGames {
    const games: Record<string, InternalGameInfo[]> = {
      ffa: [],
      team: [],
      special: [],
    };
    for (const row of this.lobbies()) {
      games[row.type].push({
        gameID: row.game_id,
        numClients: row.clients,
        startsAt: row.starts_at ?? undefined,
        gameConfig: JSON.parse(row.config) as GameConfig,
        publicGameType: row.type,
        createdAt: row.created_at,
      });
    }
    return { serverTime: now, games };
  }

  private broadcast(games: InternalPublicGames): void {
    const sockets = this.subscribers();
    if (sockets.length === 0) return;
    const frame = encodeLobbyListFrame(
      this.frames.nextMessage(games, this.env.GIT_COMMIT, true),
    );
    for (const ws of sockets) {
      try {
        ws.send(frame);
      } catch {
        // Closing; webSocketClose cleans up.
      }
    }
  }

  // --- budget -------------------------------------------------------------------------

  private budgetRow(now = Date.now()): BudgetRow {
    const day = utcDay(now);
    const sql = this.ctx.storage.sql;
    sql.exec(`INSERT OR IGNORE INTO budget (day) VALUES (?)`, day);
    sql.exec(`DELETE FROM budget WHERE day < ?`, day - 7);
    return sql.exec<BudgetRow>(`SELECT * FROM budget WHERE day = ?`, day).one();
  }

  /** Estimated DO requests today: billed messages plus a few per room. */
  private estimatedRequests(b: BudgetRow): number {
    return (
      Math.ceil(b.room_messages / 20) +
      b.rooms_created * 20 +
      b.other_requests +
      this.pendingOther
    );
  }

  /**
   * Adds the part of a room's running message and alive-seconds totals not
   * yet counted. Totals, not deltas, so a retried or reordered report never
   * counts twice.
   */
  private countRoomMessages(
    gameID: string,
    total: number,
    now: number,
    seconds = 0,
  ): void {
    const sql = this.ctx.storage.sql;
    const row = sql
      .exec<{ counted: number; seconds: number }>(
        `SELECT counted, seconds FROM room_messages WHERE game_id = ?`,
        gameID,
      )
      .toArray()[0];
    const counted = row?.counted ?? 0;
    const countedS = row?.seconds ?? 0;
    const delta = Math.max(0, Math.floor(total) - counted);
    // A room lives at most a few hours; anything larger is not a report.
    const deltaS = Math.max(
      0,
      Math.min(86_400, Math.floor(seconds)) - countedS,
    );
    if (delta === 0 && deltaS === 0) return;
    this.budgetRow(now);
    sql.exec(
      `UPDATE budget SET room_messages = room_messages + ?, room_seconds = room_seconds + ? WHERE day = ?`,
      delta,
      deltaS,
      utcDay(now),
    );
    sql.exec(
      `INSERT OR REPLACE INTO room_messages (game_id, counted, seconds) VALUES (?, ?, ?)`,
      gameID,
      counted + delta,
      countedS + deltaS,
    );
  }

  /**
   * Counted in memory and written in batches: one storage write per request
   * was a large share of the free tier's daily rows-written allowance.
   */
  private addOtherRequests(n: number, now: number): void {
    if (utcDay(now) !== utcDay(this.pendingSince || now)) {
      this.flushOtherRequests(this.pendingSince);
    }
    if (this.pendingOther === 0) this.pendingSince = now;
    this.pendingOther += n;
    if (
      this.pendingOther >= OTHER_REQUESTS_BATCH ||
      now - this.pendingSince >= OTHER_REQUESTS_FLUSH_MS
    ) {
      this.flushOtherRequests(now);
    }
  }

  private flushOtherRequests(now = Date.now()): void {
    if (this.pendingOther === 0) return;
    const n = this.pendingOther;
    this.pendingOther = 0;
    this.pendingSince = 0;
    this.budgetRow(now);
    this.ctx.storage.sql.exec(
      `UPDATE budget SET other_requests = other_requests + ? WHERE day = ?`,
      n,
      utcDay(now),
    );
  }

  private overBudget(now = Date.now()): boolean {
    const b = this.budgetRow(now);
    return (
      this.estimatedRequests(b) >=
        DAILY_REQUEST_BUDGET * BUDGET_STOP_FRACTION ||
      b.room_seconds >= DAILY_ROOM_SECONDS_BUDGET * BUDGET_STOP_FRACTION
    );
  }

  // --- RPC -------------------------------------------------------------------------------

  async materialize(gameID: string): Promise<MaterializeResult> {
    const now = Date.now();
    const row = this.ctx.storage.sql
      .exec<LobbyRow>(`SELECT * FROM lobbies WHERE game_id = ?`, gameID)
      .toArray()[0];
    if (row === undefined) return { ok: false, reason: "unknown" };
    if (row.starts_at !== null && row.starts_at <= now) {
      return { ok: false, reason: "started" };
    }
    if (row.materialized !== 0) return { ok: true };
    if (this.overBudget(now)) return { ok: false, reason: "budget" };
    const res = await gameRoomStub(this.env, gameID).init({
      gameID,
      origin: "public",
      gameConfig: JSON.parse(row.config) as GameConfig,
      startsAt: row.starts_at ?? undefined,
      publicGameType: row.type,
      createdAt: row.created_at,
    });
    if (!res.ok && res.reason !== "exists") {
      this.log.error(
        `materialize ${gameID} failed: ${res.message ?? res.reason}`,
      );
      return { ok: false, reason: "unknown" };
    }
    this.ctx.storage.sql.exec(
      `UPDATE lobbies SET materialized = 1 WHERE game_id = ?`,
      gameID,
    );
    return { ok: true };
  }

  /** Not in LobbyDirectoryRpc: a virtual lobby's info (/api/game/:id, exists). */
  async lobbyInfo(gameID: string): Promise<GameInfo | null> {
    const row = this.ctx.storage.sql
      .exec<LobbyRow>(`SELECT * FROM lobbies WHERE game_id = ?`, gameID)
      .toArray()[0];
    if (row === undefined) return null;
    const now = Date.now();
    if (row.starts_at !== null && row.starts_at <= now) return null;
    return {
      gameID,
      clients: [],
      gameConfig: JSON.parse(row.config) as GameConfig,
      startsAt: row.starts_at ?? undefined,
      serverTime: now,
      publicGameType: row.type,
    };
  }

  /**
   * Not in LobbyDirectoryRpc: whether a game socket for `gameID` should be
   * forwarded to its GameRoom. True for a live room; a virtual public lobby
   * is materialized first, at most MAX_MATERIALIZE_PER_IP times per window
   * for one `ip` (the upgrade carries no token). False wakes nothing. Each
   * upgrade is billed (this RPC, and the room's fetch when forwarded).
   */
  async route(gameID: string, ip = ""): Promise<boolean> {
    const now = Date.now();
    if (this.roomKnown(gameID, now)) {
      this.addOtherRequests(2, now);
      return true;
    }
    this.addOtherRequests(1, now);
    const sql = this.ctx.storage.sql;
    const virtual =
      sql
        .exec(
          `SELECT 1 FROM lobbies WHERE game_id = ? AND materialized = 0`,
          gameID,
        )
        .toArray().length > 0;
    if (virtual) {
      sql.exec(
        `DELETE FROM materializers WHERE at <= ?`,
        now - MATERIALIZE_WINDOW_MS,
      );
      const recent = sql
        .exec<{ n: number }>(
          `SELECT count(*) AS n FROM materializers WHERE ip = ?`,
          ip,
        )
        .one().n;
      if (recent >= MAX_MATERIALIZE_PER_IP) {
        this.log.info(`not materializing ${gameID}: ip limit`);
        return false;
      }
    }
    const m = await this.materialize(gameID);
    if (!m.ok && m.reason !== "unknown") {
      this.log.info(`not materializing ${gameID}: ${m.reason}`);
    }
    if (m.ok) {
      if (virtual) {
        sql.exec(`INSERT INTO materializers (ip, at) VALUES (?, ?)`, ip, now);
      }
      this.addOtherRequests(1, now);
    }
    return m.ok;
  }

  /** Not in LobbyDirectoryRpc: whether `gameID` is a live room's id. */
  async hasRoom(gameID: string): Promise<boolean> {
    return this.roomKnown(gameID);
  }

  private roomKnown(gameID: string, now = Date.now()): boolean {
    return (
      this.ctx.storage.sql
        .exec(
          `SELECT 1 FROM rooms WHERE game_id = ? AND phase != 'finished' AND updated_at > ?`,
          gameID,
          now - ROOM_STALE_MS,
        )
        .toArray().length > 0
    );
  }

  /**
   * Not in LobbyDirectoryRpc: reserves a private lobby for `creator` before
   * /api/create_game makes its room. One open (unstarted) lobby per
   * account, at most MAX_ROOMS_PER_CREATOR live rooms (a started game still
   * holds its slot until it ends), and none once the day's budget is spent
   * (audit #7, #13).
   */
  async claimPrivateLobby(
    creator: string,
    gameID: string,
  ): Promise<
    | { ok: true }
    | { ok: false; reason: "budget" }
    | { ok: false; reason: "open_lobby"; gameID: string }
    | { ok: false; reason: "open_rooms" }
  > {
    const now = Date.now();
    if (this.overBudget(now)) return { ok: false, reason: "budget" };
    const sql = this.ctx.storage.sql;
    const held = sql
      .exec<{ game_id: string; at: number }>(
        `SELECT game_id, at FROM creator_rooms WHERE creator = ? AND game_id != ?`,
        creator,
        gameID,
      )
      .toArray();
    // Reserved before the awaits below, so a concurrent claim sees it.
    sql.exec(
      `INSERT OR REPLACE INTO creator_rooms (game_id, creator, at) VALUES (?, ?, ?)`,
      gameID,
      creator,
      now,
    );
    let lobby: string | null = null;
    let live = 0;
    for (const h of held) {
      const state = await this.creatorRoomState(h.game_id, h.at, now);
      if (state === "gone") {
        sql.exec(`DELETE FROM creator_rooms WHERE game_id = ?`, h.game_id);
        continue;
      }
      live++;
      if (state === "lobby") lobby = h.game_id;
    }
    if (lobby !== null || live >= MAX_ROOMS_PER_CREATOR) {
      sql.exec(`DELETE FROM creator_rooms WHERE game_id = ?`, gameID);
      return lobby !== null
        ? { ok: false, reason: "open_lobby", gameID: lobby }
        : { ok: false, reason: "open_rooms" };
    }
    return { ok: true };
  }

  /** Whether a creator's room is an open lobby, a running game, or gone. */
  private async creatorRoomState(
    gameID: string,
    claimedAt: number,
    now: number,
  ): Promise<"lobby" | "active" | "gone"> {
    const room = this.ctx.storage.sql
      .exec<{ phase: string }>(
        `SELECT phase FROM rooms WHERE game_id = ? AND updated_at > ?`,
        gameID,
        now - ROOM_STALE_MS,
      )
      .toArray()[0];
    // A claim whose room never registered (its init failed) lapses.
    if (room === undefined) return now - claimedAt < 60_000 ? "lobby" : "gone";
    if (room.phase === "finished") return "gone";
    // Ask the room: it reports an ended lobby on its next tick only, and a
    // room lost to an eviction never reports its end.
    const summary = await gameRoomStub(this.env, gameID)
      .summary()
      .catch(() => null);
    if (summary === null || summary.phase === "finished") return "gone";
    return summary.phase === "lobby" ? "lobby" : "active";
  }

  /** Not in LobbyDirectoryRpc: drops a claim whose room was not made. */
  async releasePrivateLobby(gameID: string): Promise<void> {
    this.ctx.storage.sql.exec(
      `DELETE FROM creator_rooms WHERE game_id = ?`,
      gameID,
    );
  }

  /**
   * A public lobby whose room ended: a room nobody joined goes back to being
   * virtual (under a new id, since a GameRoom is single-use) while its
   * countdown has not run out, so an empty upgrade cannot make advertised
   * lobbies vanish. Anything else leaves the list. Returns whether the list
   * changed.
   */
  private retireLobby(gameID: string, charged: boolean, now: number): boolean {
    const sql = this.ctx.storage.sql;
    const row = sql
      .exec<LobbyRow>(`SELECT * FROM lobbies WHERE game_id = ?`, gameID)
      .toArray()[0];
    if (row === undefined) return false;
    if (
      !charged &&
      (row.starts_at === null || row.starts_at > now) &&
      this.subscribers().length > 0
    ) {
      sql.exec(
        `UPDATE lobbies SET game_id = ?, materialized = 0, clients = 0 WHERE game_id = ?`,
        newGameId(),
        gameID,
      );
    } else {
      sql.exec(`DELETE FROM lobbies WHERE game_id = ?`, gameID);
    }
    return true;
  }

  private roomCharged(gameID: string): boolean {
    const row = this.ctx.storage.sql
      .exec<{ charged: number }>(
        `SELECT charged FROM rooms WHERE game_id = ?`,
        gameID,
      )
      .toArray()[0];
    return row === undefined || row.charged !== 0;
  }

  async roomChanged(update: RoomUpdate): Promise<void> {
    const now = Date.now();
    const sql = this.ctx.storage.sql;
    if (update.phase === "finished") {
      sql.exec(`DELETE FROM creator_rooms WHERE game_id = ?`, update.gameID);
    }
    const prior = sql
      .exec<{ charged: number }>(
        `SELECT charged FROM rooms WHERE game_id = ?`,
        update.gameID,
      )
      .toArray()[0];
    // A public room counts as a room once someone has joined it; until
    // then (an upgrade nobody followed with a join) it costs a few requests.
    const joined = update.clients > 0 || update.phase === "active";
    const charge = update.origin !== "public" || joined;
    if (prior === undefined && !charge) {
      this.addOtherRequests(UNJOINED_ROOM_REQUESTS, now);
    } else if (charge && (prior === undefined || prior.charged === 0)) {
      this.budgetRow(now);
      sql.exec(
        `UPDATE budget SET rooms_created = rooms_created + 1 WHERE day = ?`,
        utcDay(now),
      );
    }
    const charged = charge || prior?.charged === 1 ? 1 : 0;
    sql.exec(
      `INSERT INTO rooms (game_id, origin, phase, clients, created_at, starts_at, public_game_type, updated_at, charged)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (game_id) DO UPDATE SET phase = excluded.phase, clients = excluded.clients,
         starts_at = excluded.starts_at, updated_at = excluded.updated_at, charged = excluded.charged`,
      update.gameID,
      update.origin,
      update.phase,
      update.clients,
      update.createdAt,
      update.startsAt ?? null,
      update.publicGameType ?? null,
      now,
      charged,
    );
    if (update.origin !== "public") return;
    let changed: boolean;
    if (update.phase === "lobby") {
      const numClients =
        update.info?.clients?.filter((c) => !c.spectator).length ??
        update.clients;
      changed =
        sql.exec(
          `UPDATE lobbies SET clients = ? WHERE game_id = ? AND clients != ?`,
          numClients,
          update.gameID,
          numClients,
        ).rowsWritten > 0;
    } else if (update.phase === "finished") {
      changed = this.retireLobby(update.gameID, charged === 1, now);
    } else {
      changed =
        sql.exec(`DELETE FROM lobbies WHERE game_id = ?`, update.gameID)
          .rowsWritten > 0;
    }
    if (!changed) return;
    if (this.subscribers().length > 0) {
      await this.ensureLobbies(now);
      this.broadcast(this.publicGames(now));
    }
    await this.scheduleAlarm();
  }

  /**
   * Not in LobbyDirectoryRpc: a live room's running total of received
   * messages, sent about once a minute. Ignored for a room the directory no
   * longer lists (it ended, so roomEnded counted it).
   */
  async roomMessages(
    gameID: string,
    total: number,
    liveSeconds = 0,
  ): Promise<void> {
    const now = Date.now();
    const known =
      this.ctx.storage.sql
        .exec(`SELECT 1 FROM rooms WHERE game_id = ?`, gameID)
        .toArray().length > 0;
    if (known) this.countRoomMessages(gameID, total, now, liveSeconds);
  }

  /**
   * Not in LobbyDirectoryRpc: billed requests the directory cannot see,
   * reported in batches (Matchmaking alarms).
   */
  async extraRequests(count: number): Promise<void> {
    this.addOtherRequests(
      Math.max(0, Math.min(10_000, Math.floor(count))),
      Date.now(),
    );
  }

  async roomEnded(gameID: string, stats: RoomEndStats): Promise<void> {
    const now = Date.now();
    const sql = this.ctx.storage.sql;
    // Only what the room's running reports have not counted yet.
    this.countRoomMessages(gameID, stats.messagesIn, now, stats.liveSeconds);
    const charged = this.roomCharged(gameID);
    sql.exec(`DELETE FROM room_messages WHERE game_id = ?`, gameID);
    sql.exec(`DELETE FROM rooms WHERE game_id = ?`, gameID);
    sql.exec(`DELETE FROM creator_rooms WHERE game_id = ?`, gameID);
    this.budgetRow(now);
    sql.exec(
      `UPDATE budget SET d1_writes = d1_writes + ? WHERE day = ?`,
      Math.max(0, Math.floor(stats.d1Writes)),
      utcDay(now),
    );
    const removed = this.retireLobby(gameID, charged, now);
    this.log.info("room ended", { gameID, ...stats });
    if (removed && this.subscribers().length > 0) {
      await this.ensureLobbies(now);
      this.broadcast(this.publicGames(now));
      await this.scheduleAlarm();
    }
  }

  async live(): Promise<AdminLiveResponse> {
    const now = Date.now();
    const sql = this.ctx.storage.sql;
    const rows = sql.exec<RoomRow>(`SELECT * FROM rooms`).toArray();
    const rooms: AdminLiveResponse["rooms"] = [];
    for (const r of rows) {
      // Ask the room itself: a room lost to an eviction or a deploy never
      // reports its end.
      let summary = null;
      try {
        summary = await gameRoomStub(this.env, r.game_id).summary();
      } catch {
        summary = null;
      }
      if (
        summary === null ||
        summary.phase === "finished" ||
        now - r.updated_at > ROOM_STALE_MS
      ) {
        sql.exec(`DELETE FROM rooms WHERE game_id = ?`, r.game_id);
        // Its messages were counted up to its last report.
        sql.exec(`DELETE FROM room_messages WHERE game_id = ?`, r.game_id);
        continue;
      }
      rooms.push({
        gameId: r.game_id,
        clients: summary.clients,
        phase: summary.phase,
        createdAt: r.created_at,
      });
    }
    return { count: rooms.length, rooms };
  }

  /**
   * Takes one of today's KV writes for a game archive (Workers Free: 1,000 a
   * day). Solo games stop at ARCHIVE_SOLO_WRITE_LIMIT, so games with other
   * players keep being archived until ARCHIVE_WRITE_LIMIT.
   */
  async reserveArchiveWrite(solo: boolean): Promise<boolean> {
    const now = Date.now();
    const b = this.budgetRow(now);
    const limit = solo ? ARCHIVE_SOLO_WRITE_LIMIT : ARCHIVE_WRITE_LIMIT;
    if (b.kv_writes >= limit) return false;
    this.ctx.storage.sql.exec(
      `UPDATE budget SET kv_writes = kv_writes + 1 WHERE day = ?`,
      utcDay(now),
    );
    return true;
  }

  async budget(): Promise<AdminBudgetResponse> {
    const b = this.budgetRow();
    return {
      day: b.day,
      roomsCreated: b.rooms_created,
      roomMessages: b.room_messages,
      d1Writes: b.d1_writes,
    };
  }
}
