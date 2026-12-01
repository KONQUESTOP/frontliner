// FROZEN CONTRACTS between the Frontliner edge work packages
// (docs/Frontliner-Cloudflare.md §11). WP2..WP5 code against these in
// parallel. Changing a signature here is a coordinated change: say so in your
// report instead of editing this file.
//
// Coordinated change (parties): PARTY_ROOM / USER_INBOX stubs, registerParty
// on GameRoomRpc and MatchmakingRpc (types from
// packages/shared/src/party/PartyContract.ts) and UserInboxRpc.
//
// Coordinated change (round 2, friends): UserInboxRpc gains deliver() (held
// party invites), friendEvent() and presence(); the friends routes
// (routes/friends.ts) are new. Types from packages/shared/src/friends/
// FriendsSchemas.ts and party/PartySchemas.ts.
//
// Where each implementation lives (the module path is part of the contract):
//
//   verifyToken       edge/src/auth/jwt.ts         (WP2; WP1 ships a working base)
//   buildUserMe       edge/src/core/userMe.ts      (WP2)
//   ingestGameRecord  edge/src/core/ingest.ts      (WP3)
//   privilegeFor      edge/src/game/privilege.ts   (WP5)
//   GameRoom          edge/src/game/GameRoom.ts    (WP5)  implements GameRoomRpc
//   LobbyDirectory    edge/src/lobby/LobbyDirectory.ts (WP5) implements LobbyDirectoryRpc
//   Matchmaking       edge/src/lobby/Matchmaking.ts    (WP5) implements MatchmakingRpc
//   PartyRoom         edge/src/party/PartyRoom.ts      (parties)
//   UserInbox         edge/src/party/UserInbox.ts      (parties) implements UserInboxRpc
//
// Each of those files exports a `const` typed with the type below (for
// example `export const verifyToken: VerifyToken = ...`) or a class that
// `implements` the RPC interface. Until a package lands, WP1's stub stands in.
//
// Route ownership (edge/src/routes/*.ts; each exports `register(router)`):
//   auth.ts     /papi/.well-known/jwks.json, /papi/auth/*                  (WP2)
//   profile.ts  /papi/users/@me (GET/PATCH/DELETE), /papi/cosmetics.json   (WP2)
//   economy.ts  /papi/battlepass/*, /papi/crates/*, /papi/ranked/*,
//               /papi/users/@me/equipped, /papi/users/@me/xp/:gameId       (WP3)
//   stats.ts    /papi/leaderboard/*, /papi/public/player/*, /papi/player/*,
//               /papi/game/:id, /papi/archive_singleplayer_game,
//               /papi/public/clans/leaderboard, /papi/public/clans/skill   (WP3)
//   admin.ts    /papi/admin/*                                              (WP3)
//   verifier.ts /papi/verifier/*                                           (WP3)
//   clans.ts    /papi/clans*, /papi/public/clan/:tag/exists,
//               /papi/reserved_clan_tags                                   (WP4)
//   game.ts     /w0?gameID=, /api/create_game, /api/game/*, /w0/api/game/*,
//               /api/singleplayer/:id/heartbeat                            (WP5)
//   lobby.ts    /w0/lobbies, /lobbies, /papi/matchmaking/join              (WP5)
//   party.ts    /papi/party/:id/ws, /papi/inbox/:publicId/ws               (parties)
//   dev.ts      /papi/dev/login (GAME_ENV=dev only)                        (parties)
//   friends.ts  /papi/friends, /papi/friends/overview, /papi/friends/requests*,
//               /papi/friends/:publicId                                    (friends)
// /api/health is answered by index.ts itself.

import type { GameConfig } from "@openfront/engine-api/Schemas";
import type {
  TokenPayload,
  UserMeResponse,
} from "@openfront/shared/ApiSchemas";
import type {
  FriendEvent,
  PresenceUpdate,
} from "@openfront/shared/friends/FriendsSchemas";
import type {
  AdminBudgetResponse,
  AdminLiveResponse,
} from "@openfront/shared/FrontlinerApiSchemas";
import type {
  RegisterPartyParams,
  RegisterPartyResult,
  RegisterQueuePartyParams,
  RegisterQueuePartyResult,
} from "@openfront/shared/party/PartyContract";
import type {
  InviteDelivery,
  PartyInvite,
} from "@openfront/shared/party/PartySchemas";
import type {
  PlayerCard,
  PlayerCardRefs,
} from "@openfront/shared/PlayerCardSchemas";
import type {
  GameInfo,
  GameRecord,
  PlayerCosmeticRefs,
  PlayerCosmetics,
  PublicGameType,
} from "@openfront/shared/WireSchemas";
import type { Env } from "../env";

// --- Constants ------------------------------------------------------------------

/** Every edge game id starts with this letter (generateGameID). */
export const EDGE_INSTANCE_LETTER = "a";
/** The one worker path the static bootstrap routes every game to. */
export const EDGE_WORKER_PATH = "w0";
/** idFromName of the singleton LobbyDirectory. */
export const LOBBY_DIRECTORY_NAME = "directory";
/** Matchmaking queues: one Matchmaking DO per name. */
export const MATCHMAKING_QUEUES = ["1v1", "2v2", "clanwars"] as const;
export type MatchmakingQueue = (typeof MATCHMAKING_QUEUES)[number];

export function gameRoomStub(env: Env, gameID: string) {
  return env.GAME_ROOM.get(env.GAME_ROOM.idFromName(gameID));
}
export function lobbyDirectoryStub(env: Env) {
  return env.LOBBY_DIRECTORY.get(
    env.LOBBY_DIRECTORY.idFromName(LOBBY_DIRECTORY_NAME),
  );
}
export function matchmakingStub(env: Env, queue: MatchmakingQueue) {
  return env.MATCHMAKING.get(env.MATCHMAKING.idFromName(queue));
}
/** The PartyRoom of a party (idFromName(partyId)). */
export function partyRoomStub(env: Env, partyId: string) {
  return env.PARTY_ROOM.get(env.PARTY_ROOM.idFromName(partyId));
}
/** The invite inbox of an account (idFromName(publicId)). */
export function userInboxStub(env: Env, publicId: string) {
  return env.USER_INBOX.get(env.USER_INBOX.idFromName(publicId));
}

// --- Tokens (§4.3, §4.5) ------------------------------------------------------------

/**
 * Same shape as the Node server's verifyClientToken result (src/server/jwt.ts),
 * so JoinFlow takes either. `persistentId` is the dashed user UUID; `claims`
 * is null only for an accepted bare-UUID guest token.
 */
export type VerifyTokenResult =
  | { type: "success"; persistentId: string; claims: TokenPayload | null }
  | { type: "error"; message: string };

export interface VerifyTokenOptions {
  /**
   * Accept a bare UUID as a guest (claims null). Default: only when
   * GAME_ENV=dev, as upstream. The GameRoom passes true in staging/prod for a
   * join that passed Turnstile (§4.5); nothing else ever does.
   */
  allowGuestUuid?: boolean;
}

/**
 * Verifies an access token in-process (no network): EdDSA against
 * JWT_PUBLIC_JWK, then JWT_PREVIOUS_PUBLIC_JWK (matched by `kid`), with
 * issuer = jwtIssuer(env), audience = jwtAudience(env), and the payload parsed
 * with TokenPayloadSchema. Never throws.
 */
export type VerifyToken = (
  env: Env,
  token: string,
  opts?: VerifyTokenOptions,
) => Promise<VerifyTokenResult>;

/** Mints an access token for a user (WP2's refresh route; tests). */
export type SignAccessToken = (
  env: Env,
  user: { id: string; role: string },
  provider: string,
  nowMs?: number,
) => Promise<{ jwt: string; expiresIn: number }>;

// --- /users/@me (§5.1) ------------------------------------------------------------------

/**
 * Builds the caller's UserMeResponse from D1 (it must parse with
 * UserMeResponseSchema), including the `frontliner` block. Resolves null when
 * the user does not exist or is soft-deleted. A banned user is still built:
 * callers decide from the role (the JWT's, or `users.role`).
 */
export type BuildUserMe = (
  db: D1Database,
  userId: string,
  opts?: { now?: number },
) => Promise<UserMeResponse | null>;

// --- Game ingest (§6.1) -------------------------------------------------------------

export interface IngestOptions {
  /** Client ids whose join presented a verified account JWT. Only these get a user_id. */
  authedClientIds: readonly string[];
  /** clientID -> salted hash of the client's /24 (or /48), for game_players.ip_group. */
  ipGroupByClient: Readonly<Record<string, string>>;
  /** True when the room stored gzip turns in its DO SQLite (every matchmade ranked game). */
  turnsKept: boolean;
  /** True only for games the edge Matchmaking DO created; ranked Elo applies only then. */
  matchmade: boolean;
  /** clientID -> the "winner|statsDigest" each client voted, for verifier strikes. */
  votesByClient?: Readonly<Record<string, string>>;
  /** Defaults to Date.now(). */
  now?: number;
}

export type GameBucket =
  | "1v1"
  | "2v2"
  | "ffa"
  | "team"
  | "hvn"
  | "clanwars"
  | "other";

export type IngestResult =
  | { status: "duplicate" }
  | {
      status: "stored";
      bucket: GameBucket;
      verifyState: "none" | "pending";
      /** Whether credit was applied now. */
      applied: boolean;
      /** Why no credit, when applied is false (e.g. "not_agreed", "too_short"). */
      reason?: string;
      /** User ids that were credited. */
      credited: string[];
    };

/**
 * Stores a finished game and applies credit, idempotently (`games` ON CONFLICT
 * DO NOTHING, every credit a `ledger_once` row). Called in-process by the
 * GameRoom's archive dep. Throws only on a D1 failure (the room retries).
 */
export type IngestGameRecord = (
  db: D1Database,
  record: GameRecord,
  opts: IngestOptions,
) => Promise<IngestResult>;

// --- Join privilege (§4.5) ----------------------------------------------------------

/**
 * Structurally the same as src/server/Privilege.ts PrivilegeChecker (restated
 * so the edge's type graph does not pull in the Node-only ServerEnv): a
 * PrivilegeCheckerImpl is assignable to it, and it is assignable to
 * PrivilegeChecker for JoinFlow.
 */
export interface EdgePrivilegeChecker {
  isAllowed(
    flares: string[],
    refs: PlayerCosmeticRefs,
  ):
    | { type: "allowed"; cosmetics: PlayerCosmetics }
    | { type: "forbidden"; reason: string };
  resolveCard(
    flares: string[],
    refs: PlayerCardRefs | null | undefined,
    publicId: string | undefined,
  ): PlayerCard | undefined;
  resolveClanTag(
    clanTag: string | null,
    ownedClanTags: string[],
  ): { tag: string | null; dropped: boolean };
}

/**
 * The PrivilegeChecker a GameRoom uses at join: the bundled catalog plus every
 * registered clan tag (`SELECT tag FROM clans`), cached 3 minutes per isolate.
 * Owned skins reach it as `skin:<id>` flares from buildUserMe.
 */
export type PrivilegeFor = (env: Env) => Promise<EdgePrivilegeChecker>;

// --- Durable Object RPC (§7) -------------------------------------------------------------

/** How a room came to exist. */
export type RoomOrigin = "private" | "public" | "matchmaking";
export type RoomPhase = "lobby" | "active" | "finished";

/** GameRoom.init: the GameServerOptions a room is built from (§7.3). */
export interface GameRoomInitParams {
  gameID: string;
  origin: RoomOrigin;
  /** Merged over the GameManager.createGame defaults. */
  gameConfig: Partial<GameConfig>;
  creatorPersistentID?: string;
  startsAt?: number;
  publicGameType?: PublicGameType;
  matchmakingTeams?: string[][];
  matchmakingClanTags?: string[];
  /** Matchmade games: end the room if it has not started by then (ms epoch). */
  startDeadline?: number;
  /** Defaults to Date.now() inside the room. */
  createdAt?: number;
  /** A tournament match lobby (core/tournamentMatches.ts). */
  tournament?: TournamentRoomParams;
}

/**
 * A tournament match's room: started by the host (or at startsAt), never by
 * a lobby creator; open longer than a private lobby; reports its status and
 * winner to tournament_matches. `teams` runs parallel to matchmakingTeams.
 */
export interface TournamentRoomParams {
  matchId: string;
  teams?: { tag: string; name: string }[];
}

/** What the tournament page shows of a live match room. */
export interface TournamentRoomSummary {
  phase: RoomPhase;
  players: number;
  spectators: number;
  startsAt?: number;
}

export type GameRoomInitResult =
  | { ok: true; info: GameInfo }
  | { ok: false; reason: "exists" | "invalid"; message?: string };

export interface LiveRoomSummary {
  gameId: string;
  origin: RoomOrigin;
  phase: RoomPhase;
  clients: number;
  createdAt: number;
  startsAt?: number;
  publicGameType?: PublicGameType;
}

/**
 * GameRoom (idFromName(gameID)). WebSockets are not RPC: the Worker forwards
 * the upgrade request with `stub.fetch(request)` (`/w0?gameID=<id>`).
 */
export interface GameRoomRpc {
  /** Idempotent on the same params; a second, different init -> "exists". */
  init(params: GameRoomInitParams): Promise<GameRoomInitResult>;
  /** /api/game/:id. null when the room was never initialised or has ended. */
  info(): Promise<GameInfo | null>;
  /** /api/game/:id/exists. */
  exists(): Promise<boolean>;
  /** For /papi/admin/live via the directory. */
  summary(): Promise<LiveRoomSummary | null>;
  /** The gzip GameRecord JSON kept for the verifier (§1 F2), or null. */
  verifierRecord(): Promise<Uint8Array | null>;
  /** Drops the kept turns once the verifier has read them. */
  dropVerifierRecord(): Promise<void>;
  /**
   * A party is about to join this public lobby: holds its seats for
   * PARTY_RESERVATION_MS and pins its members to one team at start.
   * "not_found" when the room is not live.
   */
  registerParty(p: RegisterPartyParams): Promise<RegisterPartyResult>;
}

/** A room's push to the directory, sent only on change (§7.4). */
export interface RoomUpdate {
  gameID: string;
  origin: RoomOrigin;
  phase: RoomPhase;
  clients: number;
  createdAt: number;
  startsAt?: number;
  publicGameType?: PublicGameType;
  /** The lobby-list entry, for public lobbies still in the lobby phase. */
  info?: GameInfo;
}

export interface RoomEndStats {
  /** WebSocket messages the room received (the billed direction). */
  messagesIn: number;
  /** D1 rows the room's ingest wrote, as reported by meta.rows_written. */
  d1Writes: number;
  /** Seconds the room was alive (its DO duration), for the daily budget. */
  liveSeconds?: number;
  /** Tick timing, logged once at game end. */
  tickP50Ms?: number;
  tickP99Ms?: number;
}

export type MaterializeResult =
  | { ok: true }
  | { ok: false; reason: "unknown" | "started" | "budget" };

/**
 * LobbyDirectory (singleton, hibernating). Its WebSocket (`/w0/lobbies`,
 * `/lobbies`) is forwarded with `stub.fetch(request)`.
 */
export interface LobbyDirectoryRpc {
  /** Creates the GameRoom for a virtual public lobby on its first join. Idempotent. */
  materialize(gameID: string): Promise<MaterializeResult>;
  /** A room registers itself (any origin) and pushes changes. */
  roomChanged(update: RoomUpdate): Promise<void>;
  roomEnded(gameID: string, stats: RoomEndStats): Promise<void>;
  /** /papi/admin/live. */
  live(): Promise<AdminLiveResponse>;
  /** /papi/admin/budget. */
  budget(): Promise<AdminBudgetResponse>;
}

/**
 * Matchmaking (idFromName(queue), hibernating). Its WebSocket
 * (`/papi/matchmaking/join?mode=`) is forwarded with `stub.fetch(request)`.
 */
export interface MatchmakingRpc {
  queueSize(): Promise<{ count: number; clanCount: number }>;
  /** A premade 2v2 party (PARTY_QUEUE_TTL_MS); its members join with `party`. */
  registerParty(p: RegisterQueuePartyParams): Promise<RegisterQueuePartyResult>;
}

/**
 * UserInbox (idFromName(publicId), hibernating). Its WebSocket
 * (`/papi/inbox/:publicId/ws`) is forwarded with `stub.fetch(request)`.
 */
export interface UserInboxRpc {
  /**
   * Legacy (round 1): sends the invite to every signed-in socket; false when
   * none is open. New callers use deliver().
   */
  notify(invite: PartyInvite): Promise<boolean>;
  /**
   * A party invite (round 2): pushed now when a tab of the owner is on the
   * menu ("sent"); otherwise kept in the inbox's storage for INVITE_HOLD_MS
   * (one per sender, newest wins, at most MAX_HELD_INVITES) and pushed with
   * `held` the moment a tab reports "menu" ("held_in_game" / "held_offline").
   */
  deliver(invite: PartyInvite): Promise<InviteDelivery>;
  /** A friends change for the owner (routes/friends.ts): forwarded to every ready socket. */
  friendEvent(event: FriendEvent): Promise<void>;
  /** A friend's presence changed: forwarded to every ready socket. */
  presence(update: PresenceUpdate): Promise<void>;
  /**
   * The account-wide party quota of this inbox's owner (PartyRoom calls it
   * on the sender's inbox before creating a party or sending an invite): 0
   * and the use is counted, or the ms until one is free again.
   */
  spend(kind: PartyQuotaKind): Promise<number>;
}

export type PartyQuotaKind = "create" | "invite";
