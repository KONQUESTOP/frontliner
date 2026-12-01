// One game per Durable Object (idFromName(gameID), docs/Frontliner-Cloudflare.md
// §7.3). It runs the reused src/server GameServer unchanged: the same join
// flow (JoinFlow.ts), turn loop, votes, desync check, rejoin and end. What is
// edge-specific is injected:
//
//   archive        ingestGameRecord in-process (D1); ranked games whose stats
//                  vote was not agreed keep their gzip record here for the
//                  offline verifier (F2); a failed ingest is retried by alarm
//                  at 10, 30 and 60 s
//   replayWinner   always fails (no child process on Workers, F2)
//   replayPending  LONE_VOTER_REPLAY_CAP, so a lone vote is archived as voted
//   fetchTribes    [] (no purchased tribe names)
//
// Sockets use new WebSocketPair() + accept(), not hibernation: the GameServer
// lives in memory, so the room stays awake from init to the end of the game.
// A 1 s interval replaces GameManager.tick() (tickGame). A room nobody is
// connected to for 60 s is ended. On end the room tells the LobbyDirectory,
// closes its sockets and clears its timers; it then idles and is evicted.

import {
  type GameConfigPatch,
  isValidGameID,
} from "@openfront/engine-api/Schemas";
import { CloseCode, CloseReason } from "@openfront/shared/CloseCodes";
import { GameEnv } from "@openfront/shared/configuration/Env";
import type {
  RegisterPartyParams,
  RegisterPartyResult,
} from "@openfront/shared/party/PartyContract";
import { replacer } from "@openfront/shared/SharedUtil";
import {
  type GameInfo,
  type GameRecord,
  GameRecordSchema,
  type PartialGameRecord,
} from "@openfront/shared/WireSchemas";
import { DurableObject } from "cloudflare:workers";
import type { Client } from "src/server/Client";
import { createGameConfig, tickGame } from "src/server/GameLifecycle";
import {
  GamePhase,
  GameServer,
  type GameServerDeps,
} from "src/server/GameServer";
import { noopGatekeeper } from "src/server/GatekeeperTypes";
import { handlePreJoinMessage } from "src/server/JoinFlow";
import { LONE_VOTER_REPLAY_CAP } from "src/server/WinnerReplayTypes";
import type WebSocket from "ws";
import {
  type GameRoomInitParams,
  type GameRoomInitResult,
  type GameRoomRpc,
  type IngestResult,
  type LiveRoomSummary,
  lobbyDirectoryStub,
  type RoomEndStats,
  type RoomPhase,
  type RoomUpdate,
  type TournamentRoomSummary,
} from "../core/contracts";
import { writeGameArchive } from "../core/gameArchive";
import { ingestGameRecord } from "../core/ingest";
import {
  markMatchEnded,
  markMatchLive,
  recordMatchWinner,
  winnerOf,
} from "../core/tournamentMatches";
import type { Env } from "../env";
import { clientIp, ipGroup } from "../http";
import { WebSocketShim } from "../shim/ws";
import { edgeJoinDeps, isBotAccount } from "./join";
import {
  EdgeMsgRateLimiter,
  MAX_RETAINED_INTENT_BYTES,
  MAX_SEATS_PER_IP,
  MIN_WINNER_VOTE_TURN,
  roomIp,
} from "./limits";
import { privilegeFor } from "./privilege";
import {
  edgeLog,
  gameEnvOf,
  mintGroupToken,
  TURN_INTERVAL_MS,
} from "./runtime";

/** A room nobody has been connected to for this long is ended. */
export const ABANDON_MS = 60_000;
/** A lobby that has not started after this long is ended (audit #13). */
export const MAX_LOBBY_MS = 15 * 60 * 1000;
/** A room nobody has joined this long after init is ended (audit #7). */
export const UNJOINED_MS = 30_000;
/**
 * A tournament match lobby stays open this long (empty or not), so players
 * have time to come from the tournament page; its host starts it.
 */
export const TOURNAMENT_LOBBY_MS = 60 * 60 * 1000;
/** A started game with fewer than 2 players is ended after this long (audit #13). */
export const MAX_SOLO_GAME_MS = 40 * 60 * 1000;
/** A socket that has not joined after this long is closed (audit #14). */
export const PRE_JOIN_TIMEOUT_MS = 10_000;
/** Frames a socket may send before it has joined (pings while joining). */
export const MAX_PRE_JOIN_FRAMES = 8;
/** Sockets one IP may hold open before they join, outside dev (audit #14). */
export const MAX_PENDING_PER_IP = 4;
/** Ingest retries after a failure (§7.3). */
export const ARCHIVE_RETRY_MS = [10_000, 30_000, 60_000];
/** How long a kept verifier record lives (§3). */
export const VERIFIER_KEEP_MS = 14 * 24 * 60 * 60 * 1000;
/** After the game ends, how long the room waits for its archive to land. */
const ARCHIVE_WAIT_MS = 30_000;
/** DO SQLite holds at most 2 MB per value; records are split below that. */
const CHUNK_BYTES = 1_000_000;
/** Tick samples kept for the end-of-game p50/p99. */
const MAX_TICK_SAMPLES = 20_000;
/** How often a live room reports its message total to the directory. */
const MESSAGES_REPORT_MS = 60_000;

const META_PARAMS = "params";
const META_STATE = "state";
const META_ARCHIVE_OPTS = "archive_opts";
const META_ARCHIVE_ATTEMPT = "archive_attempt";
const META_ARCHIVE_AT = "archive_at";
const META_VERIFIER_EXPIRES = "verifier_expires";

interface ArchiveOpts {
  authedClientIds: string[];
  ipGroupByClient: Record<string, string>;
  turnsKept: boolean;
  matchmade: boolean;
  votesByClient: Record<string, string>;
}

export async function gzipText(text: string): Promise<Uint8Array> {
  const stream = new Blob([text])
    .stream()
    .pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function gunzipText(bytes: Uint8Array): Promise<string> {
  const stream = new Blob([bytes])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).text();
}

function percentile(sorted: number[], p: number): number | undefined {
  if (sorted.length === 0) return undefined;
  const i = Math.min(sorted.length - 1, Math.floor(p * sorted.length));
  return sorted[i];
}

function sameParams(a: GameRoomInitParams, b: GameRoomInitParams): boolean {
  const strip = (p: GameRoomInitParams) => ({ ...p, createdAt: undefined });
  return JSON.stringify(strip(a)) === JSON.stringify(strip(b));
}

export class GameRoom extends DurableObject<Env> implements GameRoomRpc {
  private params: GameRoomInitParams | null = null;
  private createdAt = 0;
  /** When this room was made (createdAt may be the virtual lobby's). */
  private initAt = 0;
  private startedAt: number | null = null;
  private gs: GameServer | null = null;
  private ended = false;
  private log = edgeLog({ comp: "room" });

  private tickTimer: ReturnType<typeof setInterval> | undefined;
  private emptySince: number | null = null;
  private finishing: { at: number } | null = null;
  private archiveInFlight: Promise<void> | null = null;
  private lastPush = "";

  private readonly sockets = new Set<WebSocketShim>();
  private readonly pendingByIp = new Map<string, number>();
  private messagesIn = 0;
  /** When the running message total last went to the directory's budget. */
  private messagesReportedAt = 0;
  private readonly clients = new Map<string, Client>();
  private readonly guests = new Set<string>();
  private tickSamples: number[] = [];
  private d1Writes = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    void ctx.blockConcurrencyWhile(async () => {
      const sql = ctx.storage.sql;
      sql.exec(`CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)`);
      sql.exec(
        `CREATE TABLE IF NOT EXISTS turn_chunks (n INTEGER PRIMARY KEY, data BLOB)`,
      );
      sql.exec(
        `CREATE TABLE IF NOT EXISTS archive_chunks (n INTEGER PRIMARY KEY, data BLOB)`,
      );
      const params = this.meta(META_PARAMS);
      if (params !== null) {
        this.params = JSON.parse(params) as GameRoomInitParams;
        this.createdAt = this.params.createdAt ?? 0;
        // In-memory games do not survive an eviction or a deploy: a room
        // that comes back without its GameServer is over.
        this.ended = true;
      }
    });
  }

  // --- storage helpers ---------------------------------------------------------

  private meta(k: string): string | null {
    const rows = this.ctx.storage.sql
      .exec<{ v: string }>(`SELECT v FROM meta WHERE k = ?`, k)
      .toArray();
    return rows.length > 0 ? rows[0].v : null;
  }

  private setMeta(k: string, v: string | null): void {
    if (v === null) {
      this.ctx.storage.sql.exec(`DELETE FROM meta WHERE k = ?`, k);
    } else {
      this.ctx.storage.sql.exec(
        `INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v`,
        k,
        v,
      );
    }
  }

  private putChunks(
    table: "turn_chunks" | "archive_chunks",
    bytes: Uint8Array,
  ) {
    const sql = this.ctx.storage.sql;
    sql.exec(`DELETE FROM ${table}`);
    for (let i = 0, n = 0; i < bytes.length; i += CHUNK_BYTES, n++) {
      sql.exec(
        `INSERT INTO ${table} (n, data) VALUES (?, ?)`,
        n,
        bytes.slice(i, i + CHUNK_BYTES),
      );
    }
  }

  private getChunks(
    table: "turn_chunks" | "archive_chunks",
  ): Uint8Array | null {
    const rows = this.ctx.storage.sql
      .exec<{ data: ArrayBuffer }>(`SELECT data FROM ${table} ORDER BY n`)
      .toArray();
    if (rows.length === 0) return null;
    const parts = rows.map((r) => new Uint8Array(r.data));
    const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
    let o = 0;
    for (const p of parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  }

  // --- RPC ---------------------------------------------------------------------------

  async init(params: GameRoomInitParams): Promise<GameRoomInitResult> {
    if (this.params !== null) {
      if (!this.ended && this.gs !== null && sameParams(this.params, params)) {
        return { ok: true, info: this.gs.gameInfo() };
      }
      return { ok: false, reason: "exists" };
    }
    if (!isValidGameID(params.gameID)) {
      return { ok: false, reason: "invalid", message: "bad game id" };
    }
    if (params.origin === "public" && params.publicGameType === undefined) {
      return { ok: false, reason: "invalid", message: "no publicGameType" };
    }
    const createdAt = params.createdAt ?? Date.now();
    const stored: GameRoomInitParams = { ...params, createdAt };
    let gs: GameServer;
    try {
      gs = new GameServer(
        {
          id: params.gameID,
          log: this.log,
          createdAt,
          gameConfig: createGameConfig(params.gameConfig),
          creatorPersistentID: params.creatorPersistentID,
          // A matchmade game starts (or is cancelled) at its deadline.
          startsAt: params.startsAt ?? params.startDeadline,
          publicGameType: params.publicGameType,
          matchmakingTeams: params.matchmakingTeams,
          matchmakingClanTags: params.matchmakingClanTags,
          // A registered-teams match lets anyone watch.
          allowlistSpectators: params.tournament !== undefined,
          // The host's Start (or the scheduled time) starts a match, never
          // the lobby filling up.
          hostStarts: params.tournament !== undefined,
        },
        this.deps(),
      );
    } catch (error) {
      return { ok: false, reason: "invalid", message: String(error) };
    }
    this.params = stored;
    this.createdAt = createdAt;
    this.gs = gs;
    this.instrument(gs);
    this.setMeta(META_PARAMS, JSON.stringify(stored));
    this.setMeta(META_STATE, "live");
    this.log = edgeLog({ comp: "room", gameID: params.gameID });
    this.initAt = Date.now();
    this.emptySince = this.initAt;
    this.tickTimer = setInterval(() => this.tick(), 1000);
    // Awaited: the Worker routes sockets by the directory's room list, so
    // the room must be on it before its id is handed out.
    await this.pushIfChanged();
    return { ok: true, info: gs.gameInfo() };
  }

  async info(): Promise<GameInfo | null> {
    return this.live() ? this.gs!.gameInfo() : null;
  }

  async exists(): Promise<boolean> {
    return this.live();
  }

  async summary(): Promise<LiveRoomSummary | null> {
    if (this.params === null || this.gs === null) return null;
    return {
      gameId: this.params.gameID,
      origin: this.params.origin,
      phase: this.roomPhase(),
      clients: this.gs.numClients(),
      createdAt: this.createdAt,
      startsAt: this.gs.gameInfo().startsAt,
      publicGameType: this.params.publicGameType,
    };
  }

  async verifierRecord(): Promise<Uint8Array | null> {
    const expires = Number(this.meta(META_VERIFIER_EXPIRES) ?? 0);
    if (expires !== 0 && Date.now() > expires) {
      await this.dropVerifierRecord();
      return null;
    }
    return this.getChunks("turn_chunks");
  }

  async dropVerifierRecord(): Promise<void> {
    this.ctx.storage.sql.exec(`DELETE FROM turn_chunks`);
    this.setMeta(META_VERIFIER_EXPIRES, null);
    await this.scheduleAlarm();
  }

  /**
   * The PartyRoom registers a party right before its members join this
   * lobby: GameServer refuses lobbies the party can't play together in, holds
   * its seats and pins it to one team at start.
   */
  async registerParty(p: RegisterPartyParams): Promise<RegisterPartyResult> {
    if (!this.live()) return { ok: false, reason: "not_found" };
    return this.gs!.registerParty(p.partyId, p.publicIds, Date.now());
  }

  /**
   * Not in GameRoomRpc: the LobbyDirectory gives a materialized public lobby
   * its countdown when it reaches the front of its queue.
   */
  async setStartsAt(startsAt: number): Promise<void> {
    if (this.live() && !this.gs!.hasStarted()) {
      this.gs!.setStartsAt(startsAt);
      void this.pushIfChanged();
    }
  }

  /**
   * Not in GameRoomRpc: the reuse-lobby flow of /api/create_game?previous=
   * (Worker.ts). Whether `persistentId` may give this lobby a successor, and
   * the successor it already has.
   */
  async successorFor(
    persistentId: string,
  ): Promise<
    | { ok: false; status: 403 | 404; error: string }
    | { ok: true; existing: string | null }
  > {
    if (!this.live()) {
      return { ok: false, status: 404, error: "Previous game not found" };
    }
    const gs = this.gs!;
    if (!gs.isCreator(persistentId)) {
      return {
        ok: false,
        status: 403,
        error: "Only the lobby creator can create a successor lobby",
      };
    }
    if (gs.isPublic()) {
      return {
        ok: false,
        status: 403,
        error: "Public games cannot spawn a successor lobby",
      };
    }
    return { ok: true, existing: gs.successorLobby() };
  }

  /** Not in GameRoomRpc: records and announces the successor lobby. */
  async setSuccessorLobby(gameID: string): Promise<void> {
    if (this.live()) this.gs!.setSuccessorLobby(gameID);
  }

  // --- Tournament matches (core/tournamentMatches.ts) -------------------------

  /** Not in GameRoomRpc: the tournament page's view of this match room. */
  async tournamentSummary(): Promise<TournamentRoomSummary | null> {
    if (this.params?.tournament === undefined || this.gs === null) return null;
    const clients = this.live() ? this.gs.activeClients() : [];
    return {
      phase: this.roomPhase(),
      players: clients.filter((c) => !c.spectator).length,
      spectators: clients.filter((c) => c.spectator).length,
      startsAt: this.live() ? this.gs.gameInfo().startsAt : undefined,
    };
  }

  /** Not in GameRoomRpc: the host starts the match now. */
  async tournamentStart(): Promise<"ok" | "not_open" | "started" | "empty"> {
    if (this.params?.tournament === undefined || !this.live()) {
      return "not_open";
    }
    const gs = this.gs!;
    if (gs.hasStarted()) return "started";
    if (gs.activeClients().filter((c) => !c.spectator).length === 0) {
      return "empty";
    }
    // The match's start delay (Create Lobby's), if it has one.
    gs.setStartsAt(Date.now() + (gs.gameConfig.startDelay ?? 0) * 1000);
    void this.pushIfChanged();
    return "ok";
  }

  /** Not in GameRoomRpc: a scheduled start moved (null: the host starts it). */
  async tournamentStartsAt(startsAt: number | null): Promise<void> {
    if (this.params?.tournament === undefined || !this.live()) return;
    if (this.gs!.hasStarted()) return;
    this.gs!.setStartsAt(startsAt ?? (undefined as unknown as number));
    void this.pushIfChanged();
  }

  /** Not in GameRoomRpc: the host changed the settings of the open lobby. */
  async tournamentConfig(config: GameConfigPatch): Promise<void> {
    if (this.params?.tournament === undefined || !this.live()) return;
    if (this.gs!.hasStarted()) return;
    this.gs!.updateGameConfig(config);
  }

  /** Not in GameRoomRpc: the host cancelled the match; everyone leaves. */
  async tournamentCancel(): Promise<void> {
    if (this.params?.tournament === undefined || !this.live()) return;
    await this.gs!.end();
    this.finishing ??= { at: Date.now() };
    void this.pushIfChanged();
  }

  /** Not in GameRoomRpc: who is in the room, for the host (no account ids). */
  async tournamentRoster(): Promise<
    | {
        username: string;
        clanTag: string | null;
        spectator: boolean;
        team: string | null;
      }[]
    | null
  > {
    if (this.params?.tournament === undefined || !this.live()) return null;
    return this.gs!.activeClients().map((c) => ({
      username: c.username,
      clanTag: c.clanTag,
      spectator: c.spectator,
      team: this.tournamentTeamOf(c.publicId)?.tag ?? null,
    }));
  }

  private tournamentTeamOf(
    publicId: string | undefined,
  ): { tag: string; name: string } | undefined {
    const teams = this.params?.tournament?.teams;
    const pins = this.params?.matchmakingTeams;
    if (publicId === undefined || teams === undefined || pins === undefined) {
      return undefined;
    }
    const i = pins.findIndex((t) => t.includes(publicId));
    return i === -1 ? undefined : teams[i];
  }

  /** Tells tournament_matches what happened to its room; never throws. */
  private async tournamentHook(
    what: "live" | "ended",
    started = false,
  ): Promise<void> {
    const t = this.params?.tournament;
    if (t === undefined) return;
    try {
      if (what === "live") {
        await markMatchLive(
          this.env.DB,
          t.matchId,
          this.params!.gameID,
          Date.now(),
        );
      } else {
        await markMatchEnded(
          this.env.DB,
          t.matchId,
          this.params!.gameID,
          started,
          Date.now(),
        );
      }
    } catch (error) {
      this.log.warn(`tournament match update failed: ${error}`);
    }
  }

  // --- WebSocket ------------------------------------------------------------------

  async fetch(req: Request): Promise<Response> {
    if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return new Response("expected a WebSocket upgrade", { status: 426 });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const ip = roomIp(clientIp(req));
    if (!this.live()) {
      server.accept();
      server.close(CloseCode.GameNotFound, CloseReason.GameNotFound);
      return new Response(null, { status: 101, webSocket: client });
    }
    let privilege;
    try {
      privilege = await privilegeFor(this.env);
    } catch (error) {
      this.log.error(`privilege load failed: ${error}`);
      server.accept();
      server.close(CloseCode.InternalError, CloseReason.InternalError);
      return new Response(null, { status: 101, webSocket: client });
    }
    const ws = new WebSocketShim(server);
    const deps = edgeJoinDeps(this.env, this.joinRoom(), privilege);
    const pendingHere = this.pendingByIp.get(ip) ?? 0;
    if (
      gameEnvOf(this.env) !== GameEnv.Dev &&
      pendingHere >= MAX_PENDING_PER_IP
    ) {
      server.accept();
      server.close(CloseCode.TryAgainLater, CloseReason.InternalError);
      return new Response(null, { status: 101, webSocket: client });
    }
    this.pendingByIp.set(ip, pendingHere + 1);
    let pending = true;
    const settle = () => {
      if (!pending) return;
      pending = false;
      const n = (this.pendingByIp.get(ip) ?? 1) - 1;
      if (n > 0) this.pendingByIp.set(ip, n);
      else this.pendingByIp.delete(ip);
    };
    this.sockets.add(ws);
    this.emptySince = null;
    // One join attempt at a time, a few frames at most, and a deadline: a
    // socket that never joins must not keep the room (and its quota) busy.
    let frames = 0;
    let inFlight = false;
    const preJoin = (message: Uint8Array) => {
      if (++frames > MAX_PRE_JOIN_FRAMES || (inFlight && frames > 2)) {
        ws.close(CloseCode.BadRequest, CloseReason.InvalidMessage);
        return;
      }
      inFlight = true;
      void handlePreJoinMessage(
        ws as unknown as WebSocket,
        ip,
        message,
        deps,
      ).finally(() => {
        inFlight = false;
        // GameServer took the socket over (its own listeners replaced ours).
        if (!ws.hasListener("message", preJoin)) settle();
      });
    };
    ws.on("message", preJoin);
    const deadline = setTimeout(() => {
      if (ws.hasListener("message", preJoin) && ws.readyState === ws.OPEN) {
        ws.close(CloseCode.BadRequest, CloseReason.InvalidMessage);
      }
    }, PRE_JOIN_TIMEOUT_MS);
    ws.on("close", () => {
      clearTimeout(deadline);
      settle();
      ws.removeAllListeners();
      this.sockets.delete(ws);
      this.messagesIn += ws.messagesIn;
      if (this.sockets.size === 0) this.emptySince = Date.now();
    });
    server.accept();
    return new Response(null, { status: 101, webSocket: client });
  }

  // --- alarms: ingest retries and the verifier record's expiry -------------

  async alarm(): Promise<void> {
    const now = Date.now();
    const retryAt = Number(this.meta(META_ARCHIVE_AT) ?? 0);
    if (retryAt !== 0 && now >= retryAt) {
      await this.retryArchive();
    }
    const expires = Number(this.meta(META_VERIFIER_EXPIRES) ?? 0);
    if (expires !== 0 && now >= expires) {
      this.ctx.storage.sql.exec(`DELETE FROM turn_chunks`);
      this.setMeta(META_VERIFIER_EXPIRES, null);
    }
    await this.scheduleAlarm();
  }

  private async scheduleAlarm(): Promise<void> {
    const times = [
      Number(this.meta(META_ARCHIVE_AT) ?? 0),
      Number(this.meta(META_VERIFIER_EXPIRES) ?? 0),
    ].filter((t) => t > 0);
    if (times.length === 0) {
      await this.ctx.storage.deleteAlarm();
    } else {
      await this.ctx.storage.setAlarm(Math.min(...times));
    }
  }

  // --- internals -----------------------------------------------------------------

  private live(): boolean {
    return this.gs !== null && !this.ended && !this.gs.hasEnded();
  }

  private roomPhase(): RoomPhase {
    if (this.gs === null || this.ended || this.gs.hasEnded()) return "finished";
    const phase = this.gs.phase();
    if (phase === GamePhase.Finished) return "finished";
    return this.gs.hasStarted() ? "active" : "lobby";
  }

  private deps(): GameServerDeps {
    return {
      archive: (record) => {
        const p = this.archive(record)
          .catch((error: unknown) => {
            this.log.error(`archive failed: ${error}`);
          })
          .finally(() => {
            if (this.archiveInFlight === p) this.archiveInFlight = null;
          });
        this.archiveInFlight = p;
        return p;
      },
      replayWinner: async () => null,
      replayPending: () => LONE_VOTER_REPLAY_CAP,
      fetchTribes: async () => [],
      env: () => gameEnvOf(this.env),
      turnIntervalMs: () => TURN_INTERVAL_MS,
      gatekeeper: noopGatekeeper,
      mintGroupToken,
      msgRateLimiter: () => new EdgeMsgRateLimiter(),
      maxRetainedIntentBytes: MAX_RETAINED_INTENT_BYTES,
      maxSeatsPerIp: MAX_SEATS_PER_IP,
      seatExempt: (client) => isBotAccount(client.persistentID),
      // Admin-created bots share one IP; each votes as itself.
      voteIdentity: (client) =>
        isBotAccount(client.persistentID)
          ? `bot:${client.persistentID}`
          : client.ip,
      // Dev keeps quick test games (and their votes) working.
      minWinnerVoteTurn:
        gameEnvOf(this.env) === GameEnv.Dev ? undefined : MIN_WINNER_VOTE_TURN,
    };
  }

  private joinRoom() {
    const gameID = this.params!.gameID;
    return {
      games: {
        game: (id: string) => (id === gameID && this.live() ? this.gs : null),
        joinClient: (client: Client, id: string) =>
          id === gameID && this.live()
            ? this.gs!.joinClient(client)
            : ("not_found" as const),
        rejoinClient: (
          ws: WebSocket,
          persistentID: string,
          id: string,
          lastTurn?: number,
          identityUpdate?: { username: string; clanTag: string | null },
        ) =>
          id === gameID && this.live()
            ? this.gs!.rejoinClient(ws, persistentID, lastTurn, identityUpdate)
            : false,
      },
      hasGuestSeat: (persistentId: string) => this.guests.has(persistentId),
      onJoinResult: (client: Client, result: string) => {
        if (result === "joined") {
          this.clients.set(client.clientID, client);
          if (client.claims === null) this.guests.add(client.persistentID);
        }
        void this.pushIfChanged();
      },
    };
  }

  // endTurn's cost, sampled for the p50/p99 logged at game end.
  private instrument(gs: GameServer): void {
    const target = gs as unknown as { endTurn: () => void };
    const original = target.endTurn.bind(gs);
    target.endTurn = () => {
      const t0 = performance.now();
      original();
      if (this.tickSamples.length < MAX_TICK_SAMPLES) {
        this.tickSamples.push(performance.now() - t0);
      }
    };
  }

  /** Tick timing so far (tests, and the end-of-game log). */
  tickStats(): { samples: number; p50?: number; p99?: number } {
    const sorted = [...this.tickSamples].sort((a, b) => a - b);
    return {
      samples: sorted.length,
      p50: percentile(sorted, 0.5),
      p99: percentile(sorted, 0.99),
    };
  }

  private tick(): void {
    const gs = this.gs;
    if (gs === null) return;
    const now = Date.now();
    this.reportMessages(now);
    if (this.finishing !== null) {
      if (
        this.archiveInFlight === null ||
        now - this.finishing.at > ARCHIVE_WAIT_MS
      ) {
        void this.finalize();
      }
      return;
    }
    let state: "active" | "finished";
    try {
      state = tickGame(gs, this.log);
    } catch (error) {
      this.log.error(`tick failed: ${error}`);
      state = "active";
    }
    const tournamentLobby =
      this.params?.tournament !== undefined && !gs.hasStarted();
    if (
      state === "active" &&
      this.sockets.size === 0 &&
      this.emptySince !== null &&
      now - this.emptySince >
        (tournamentLobby ? TOURNAMENT_LOBBY_MS : ABANDON_MS)
    ) {
      this.log.info("room abandoned, ending", { gameID: gs.id });
      gs.end().catch((error) => this.log.error(`end failed: ${error}`));
      state = "finished";
    }
    if (state === "active" && gs.hasStarted() && this.startedAt === null) {
      this.startedAt = now;
      void this.tournamentHook("live");
    }
    if (
      state === "active" &&
      !gs.hasStarted() &&
      this.clients.size === 0 &&
      now - this.initAt > (tournamentLobby ? TOURNAMENT_LOBBY_MS : UNJOINED_MS)
    ) {
      this.log.info("nobody joined, ending", { gameID: gs.id });
      gs.end().catch((error) => this.log.error(`end failed: ${error}`));
      state = "finished";
    }
    if (
      state === "active" &&
      this.startedAt !== null &&
      now - this.startedAt > MAX_SOLO_GAME_MS &&
      // Who is connected now: this.clients keeps everyone who ever joined
      // (for the archive), so a second tab that left must not count.
      gs.activeClients().filter((c) => !c.spectator).length < 2
    ) {
      this.log.info("solo game past its cap, ending", { gameID: gs.id });
      gs.end().catch((error) => this.log.error(`end failed: ${error}`));
      state = "finished";
    }
    if (
      state === "active" &&
      !gs.hasStarted() &&
      now - this.createdAt >
        (tournamentLobby ? TOURNAMENT_LOBBY_MS : MAX_LOBBY_MS)
    ) {
      this.log.info("lobby never started, ending", { gameID: gs.id });
      gs.end().catch((error) => this.log.error(`end failed: ${error}`));
      state = "finished";
    }
    if (state === "finished") {
      this.finishing = { at: now };
      void this.pushIfChanged();
      return;
    }
    void this.pushIfChanged();
  }

  private async finalize(): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    if (this.tickTimer !== undefined) clearInterval(this.tickTimer);
    this.tickTimer = undefined;
    this.setMeta(META_STATE, "ended");
    for (const ws of this.sockets) {
      this.messagesIn += ws.messagesIn;
      ws.close(CloseCode.Normal, CloseReason.GameEnded);
    }
    const t = this.tickStats();
    this.log.info("room ended", {
      gameID: this.params?.gameID,
      ticks: t.samples,
      tickP50Ms: t.p50,
      tickP99Ms: t.p99,
      messagesIn: this.messagesIn,
    });
    const stats: RoomEndStats = {
      messagesIn: this.messagesIn,
      d1Writes: this.d1Writes,
      liveSeconds: this.liveSeconds(Date.now()),
      tickP50Ms: t.p50,
      tickP99Ms: t.p99,
    };
    await this.tournamentHook(
      "ended",
      this.startedAt !== null || this.gs?.hasStarted() === true,
    );
    try {
      await lobbyDirectoryStub(this.env).roomEnded(this.params!.gameID, stats);
    } catch (error) {
      this.log.warn(`directory roomEnded failed: ${error}`);
    }
  }

  /**
   * The day's budget counts room messages as they arrive (about once a
   * minute), not only at the end: a long game counts while it is played, and
   * a room lost to an eviction or a deploy has been counted up to then.
   */
  private reportMessages(now: number): void {
    if (this.params === null || this.ended) return;
    if (this.messagesReportedAt === 0) this.messagesReportedAt = now;
    if (now - this.messagesReportedAt < MESSAGES_REPORT_MS) return;
    this.messagesReportedAt = now;
    let total = this.messagesIn;
    for (const ws of this.sockets) total += ws.messagesIn;
    lobbyDirectoryStub(this.env)
      .roomMessages(this.params.gameID, total, this.liveSeconds(now))
      .catch((error: unknown) => {
        this.log.warn(`directory roomMessages failed: ${error}`);
      });
  }

  /** Wall-clock seconds since init: what a never-hibernating room bills. */
  private liveSeconds(now: number): number {
    return this.initAt === 0 ? 0 : Math.floor((now - this.initAt) / 1000);
  }

  private pushIfChanged(): Promise<void> {
    if (this.params === null || this.gs === null) return Promise.resolve();
    const phase = this.roomPhase();
    const info = this.gs.gameInfo();
    const clients = this.gs.numClients();
    const signature = JSON.stringify([phase, clients, info.startsAt]);
    if (signature === this.lastPush) return Promise.resolve();
    this.lastPush = signature;
    const update: RoomUpdate = {
      gameID: this.params.gameID,
      origin: this.params.origin,
      phase,
      clients,
      createdAt: this.createdAt,
      startsAt: info.startsAt,
      publicGameType: this.params.publicGameType,
      info:
        this.params.origin === "public" && phase === "lobby" ? info : undefined,
    };
    return lobbyDirectoryStub(this.env)
      .roomChanged(update)
      .catch((error: unknown) => {
        this.log.warn(`directory roomChanged failed: ${error}`);
      });
  }

  private archiveOpts(record: GameRecord): Promise<ArchiveOpts> {
    const ranked = record.info.config.rankedType !== undefined;
    // Only a matchmade ranked game is worth a verifier record: create_game
    // strips rankedType, and this keeps a stray one from filling the
    // verifier queue and DO storage. Kept even when every vote agreed: ingest
    // holds all matchmade ranked credit for the verifier (audit #4).
    const turnsKept = ranked && this.params?.origin === "matchmaking";
    const authed: string[] = [];
    const votes: Record<string, string> = {};
    const groups: Promise<[string, string]>[] = [];
    for (const [clientID, client] of this.clients) {
      if (client.claims !== null) authed.push(clientID);
      if (client.reportedVote !== null)
        votes[clientID] = client.reportedVote.key;
      groups.push(
        ipGroup(this.env, client.ip).then(
          (g) => [clientID, g] as [string, string],
        ),
      );
    }
    return Promise.all(groups).then((pairs) => ({
      authedClientIds: authed,
      ipGroupByClient: Object.fromEntries(pairs),
      turnsKept,
      matchmade: this.params?.origin === "matchmaking",
      votesByClient: votes,
    }));
  }

  private async archive(partial: PartialGameRecord): Promise<void> {
    const record: GameRecord = {
      ...partial,
      gitCommit: this.env.GIT_COMMIT,
      domain: this.env.DOMAIN,
    };
    const opts = await this.archiveOpts(record);
    await this.recordTournamentWinner(record);
    const json = JSON.stringify(record, replacer);
    if (opts.turnsKept) {
      this.putChunks("turn_chunks", await gzipText(json));
      this.setMeta(
        META_VERIFIER_EXPIRES,
        String(Date.now() + VERIFIER_KEEP_MS),
      );
    }
    // The public archive (Stats page, replays) is independent of the ingest:
    // written once, here, whether the ingest lands now or on a retry.
    const archived = this.writeArchive(record);
    try {
      const result = await ingestGameRecord(this.env.DB, record, opts);
      this.noteIngest(record, result);
    } catch (error) {
      this.log.warn(`ingest failed, retrying by alarm: ${error}`, {
        gameID: record.info.gameID,
      });
      this.putChunks("archive_chunks", await gzipText(json));
      this.setMeta(META_ARCHIVE_OPTS, JSON.stringify(opts));
      this.setMeta(META_ARCHIVE_ATTEMPT, "0");
      this.setMeta(META_ARCHIVE_AT, String(Date.now() + ARCHIVE_RETRY_MS[0]));
    }
    await archived;
    await this.scheduleAlarm();
  }

  /** A tournament match's winner, from its record; never throws. */
  private async recordTournamentWinner(record: GameRecord): Promise<void> {
    const t = this.params?.tournament;
    if (t === undefined) return;
    try {
      const pins = this.params!.matchmakingTeams ?? [];
      const teams = t.teams?.map((x, i) => ({
        ...x,
        publicIds: pins[i] ?? [],
      }));
      const winner = winnerOf(
        record,
        (clientID) => this.clients.get(clientID)?.publicId,
        teams,
      );
      await recordMatchWinner(
        this.env.DB,
        t.matchId,
        this.params!.gameID,
        winner,
        Date.now(),
      );
    } catch (error) {
      this.log.warn(`tournament winner not recorded: ${error}`);
    }
  }

  /** Stores the game's public record in the KV archive; never throws. */
  private async writeArchive(record: GameRecord): Promise<void> {
    const gameID = record.info.gameID;
    try {
      const result = await writeGameArchive(
        this.env.GAME_ARCHIVE,
        record,
        (solo) => lobbyDirectoryStub(this.env).reserveArchiveWrite(solo),
      );
      this.log.info("game archive", { gameID, ...result });
    } catch (error) {
      this.log.warn(`game archive write failed: ${error}`, { gameID });
    }
  }

  private async retryArchive(): Promise<void> {
    const bytes = this.getChunks("archive_chunks");
    const optsText = this.meta(META_ARCHIVE_OPTS);
    const attempt = Number(this.meta(META_ARCHIVE_ATTEMPT) ?? 0) + 1;
    const clear = () => {
      this.ctx.storage.sql.exec(`DELETE FROM archive_chunks`);
      this.setMeta(META_ARCHIVE_OPTS, null);
      this.setMeta(META_ARCHIVE_ATTEMPT, null);
      this.setMeta(META_ARCHIVE_AT, null);
    };
    if (bytes === null || optsText === null) {
      clear();
      return;
    }
    const raw: unknown = JSON.parse(await gunzipText(bytes));
    const parsed = GameRecordSchema.safeParse(raw);
    const record = (parsed.success ? parsed.data : raw) as GameRecord;
    try {
      const result = await ingestGameRecord(
        this.env.DB,
        record,
        JSON.parse(optsText) as ArchiveOpts,
      );
      this.noteIngest(record, result);
      clear();
    } catch (error) {
      if (attempt >= ARCHIVE_RETRY_MS.length) {
        this.log.error(
          `ingest failed after ${attempt + 1} attempts, giving up: ${error}`,
          { gameID: record.info?.gameID },
        );
        clear();
        return;
      }
      this.setMeta(META_ARCHIVE_ATTEMPT, String(attempt));
      this.setMeta(
        META_ARCHIVE_AT,
        String(Date.now() + ARCHIVE_RETRY_MS[attempt]),
      );
    }
  }

  private noteIngest(record: GameRecord, result: IngestResult): void {
    // Rough D1 row count for the budget counter: the game, its players and
    // a few credit rows each.
    this.d1Writes += 1 + record.info.players.length * 4;
    this.log.info("game ingested", {
      gameID: record.info.gameID,
      ...result,
    });
  }
}
