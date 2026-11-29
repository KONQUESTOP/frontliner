// Ranked matchmaking, one queue per Durable Object (idFromName("1v1" | "2v2"
// | "clanwars"), docs/Frontliner-Cloudflare.md §7.5). Hibernating: queued
// players are WebSocket attachments, so an idle queue costs nothing and a
// waking DO finds its queue intact.
//
// Protocol (what src/client/Matchmaking.ts speaks): the client opens
// /papi/matchmaking/join?mode=, sends {type:"join", jwt, clanTag?} once, and
// is sent {type:"queue-size", count, clanCount} while it waits and
// {type:"match-assignment", gameId} when matched. Only accounts may queue.
//
// Pairing runs on every enqueue. Every alarm is a billed DO request, so the
// alarm is kept cheap (free plan: 100k requests a day for everything):
//   - while the queue could form a match (2 players for 1v1, 4 for 2v2, two
//     full clans for clan wars) it re-pairs every 2 s, backing off to 12 s as
//     the oldest wait grows (the Elo window keeps widening meanwhile);
//   - otherwise it only keeps the sockets alive every 12 s: the client
//     (src/client/Matchmaking.ts) reconnects after 15 s without a frame, and
//     a reconnect costs more than a keepalive;
//   - a socket queued for MAX_QUEUE_WAIT_MS is closed with TryAgainLater
//     (the client re-queues), so nothing waits forever.
// Players are paired by Elo (player_stats) with a window that widens the
// longer they wait; players from one network are never put in one match. A
// bot account (users.is_bot, core/bots.ts) counts as its own network: the
// admin's bots all run from one machine, and must still meet each other so
// the ranked ladders have games. Two bots are also exempt from the rematch
// cooldown (they are one operator's accounts either way); a bot and a person
// follow the normal rules. A match mints a game id, creates the GameRoom (allowlist, team split, clan
// tags, a 15 s start deadline) and then tells the players.

import { CloseCode, CloseReason } from "@openfront/shared/CloseCodes";
import { DurableObject } from "cloudflare:workers";
import type { MapPlaylist } from "src/server/MapPlaylist";
import { z } from "zod";
import { verifyToken } from "../auth/jwt";
import {
  gameRoomStub,
  lobbyDirectoryStub,
  MATCHMAKING_QUEUES,
  type MatchmakingQueue,
  type MatchmakingRpc,
} from "../core/contracts";
import type { Env } from "../env";
import { roomIp } from "../game/limits";
import { edgeLog, edgePlaylist, newGameId } from "../game/runtime";
import { clientIp, ipGroup } from "../http";

/** After match-assignment, how long the room waits for every player. */
export const MATCH_START_DEADLINE_MS = 15_000;
/** Pairing cadence while a match is possible, at the start of a wait. */
export const PAIR_ALARM_MS = 2_000;
/**
 * The slowest cadence: the pairing interval backs off to this, and a queue
 * that cannot form a match only sends queue-size this often. Under the
 * client's 15 s silence watchdog.
 */
export const KEEPALIVE_ALARM_MS = 12_000;
/** The pairing interval grows by 1 s per this much of the oldest wait. */
export const PAIR_BACKOFF_PER_S_MS = 20_000;
/** A queued socket is closed (retryable) after this long without a match. */
export const MAX_QUEUE_WAIT_MS = 10 * 60 * 1000;
/** Alarms are reported to the directory's daily budget in batches of this. */
export const ALARM_REPORT_BATCH = 50;
/** Elo window: this wide at once, then wider by WINDOW_GROWTH per second waited. */
export const BASE_ELO_WINDOW = 100;
export const WINDOW_GROWTH_PER_S = 10;
/** Clan wars: two clans of this many players. */
export const CLAN_WARS_TEAM_SIZE = 2;
/**
 * Two accounts matched together are not matched together again for this
 * long (audit #4, #17: no rematch pairing, so a pair cannot win-trade by
 * queueing at the same moment over and over).
 */
export const REMATCH_COOLDOWN_MS = 20 * 60 * 1000;

/** The order-free key of two accounts (publicIds) in recent_pairs. */
export function pairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

const JoinFrameSchema = z.object({
  type: z.literal("join"),
  jwt: z.string().min(1).max(4096),
  clanTag: z.string().min(2).max(5).optional(),
});

/** One socket's state, kept as its hibernation attachment. */
export interface QueueEntry {
  state: "connected" | "queued" | "matched";
  userId?: string;
  publicId?: string;
  elo?: number;
  joinedAt?: number;
  clanTag?: string;
  /** Salted /24 (/48) of the socket's IP; unset in dev. */
  ipGroup?: string;
  /** An admin-created bot account (users.is_bot). */
  bot?: boolean;
}

export interface MatchCandidate {
  publicId: string;
  elo: number;
  joinedAt: number;
  clanTag?: string;
  ipGroup?: string;
  /** A bot account: its own network, and no rematch cooldown against bots. */
  bot?: boolean;
}

/**
 * Two players on one network are never put in one match (audit #4). A bot
 * is its own network, whoever shares its IP.
 */
export function sameNetwork(a: MatchCandidate, b: MatchCandidate): boolean {
  if (a.bot === true || b.bot === true) return false;
  return a.ipGroup !== undefined && a.ipGroup === b.ipGroup;
}

/**
 * Two players that may not meet: one network, or matched too recently
 * (unless both are bots).
 */
function apart(
  a: MatchCandidate,
  b: MatchCandidate,
  recent: ReadonlySet<string>,
): boolean {
  if (sameNetwork(a, b)) return true;
  if (a.bot === true && b.bot === true) return false;
  return recent.has(pairKey(a.publicId, b.publicId));
}

function anyApart(
  xs: readonly MatchCandidate[],
  ys: readonly MatchCandidate[],
  recent: ReadonlySet<string>,
): boolean {
  return xs.some((x) => ys.some((y) => apart(x, y, recent)));
}

/** Clans with at least a full team queued, oldest first. */
function readyClans(
  byAge: readonly MatchCandidate[],
): [string, MatchCandidate[]][] {
  const clans = new Map<string, MatchCandidate[]>();
  for (const c of byAge) {
    if (c.clanTag === undefined) continue;
    const list = clans.get(c.clanTag) ?? [];
    list.push(c);
    clans.set(c.clanTag, list);
  }
  return [...clans.entries()].filter(
    ([, list]) => list.length >= CLAN_WARS_TEAM_SIZE,
  );
}

/**
 * Whether the queue holds enough players for the mode to form a match at
 * all (the Elo window and the network rule aside). Below it, waiting longer
 * cannot help, so no pairing alarm runs.
 */
export function canEverMatch(
  mode: MatchmakingQueue,
  queue: readonly MatchCandidate[],
): boolean {
  if (mode === "1v1") return queue.length >= 2;
  if (mode === "2v2") return queue.length >= 4;
  return readyClans(queue).length >= 2;
}

/** The pairing interval for a queue whose oldest player has waited this long. */
export function pairIntervalMs(oldestWaitMs: number): number {
  const backoff = Math.floor(Math.max(0, oldestWaitMs) / PAIR_BACKOFF_PER_S_MS);
  return Math.min(KEEPALIVE_ALARM_MS, PAIR_ALARM_MS + backoff * 1000);
}

function windowFor(c: MatchCandidate, now: number): number {
  return (
    BASE_ELO_WINDOW +
    (WINDOW_GROWTH_PER_S * Math.max(0, now - c.joinedAt)) / 1000
  );
}

/**
 * The next match in a queue, or null. Pure, so the pairing rules are tested
 * without sockets. Returns the teams as publicIds (one team per side), and
 * for clan wars the clan each team plays for.
 */
export function findMatch(
  mode: MatchmakingQueue,
  queue: readonly MatchCandidate[],
  now: number,
  /** pairKey()s of accounts matched together within REMATCH_COOLDOWN_MS. */
  recent: ReadonlySet<string> = new Set(),
): { teams: string[][]; clanTags?: string[] } | null {
  const byAge = [...queue].sort((a, b) => a.joinedAt - b.joinedAt);
  if (mode === "1v1") {
    for (const a of byAge) {
      let best: MatchCandidate | null = null;
      for (const b of byAge) {
        if (b === a || apart(a, b, recent)) continue;
        const diff = Math.abs(a.elo - b.elo);
        if (diff > Math.max(windowFor(a, now), windowFor(b, now))) continue;
        if (best === null || diff < Math.abs(a.elo - best.elo)) best = b;
      }
      if (best !== null) return { teams: [[a.publicId], [best.publicId]] };
    }
    return null;
  }
  if (mode === "2v2") {
    for (const a of byAge) {
      const candidates = byAge
        .filter(
          (b) =>
            b !== a &&
            !apart(a, b, recent) &&
            Math.abs(a.elo - b.elo) <= windowFor(a, now),
        )
        .sort((x, y) => Math.abs(a.elo - x.elo) - Math.abs(a.elo - y.elo));
      // Closest first, skipping anyone who shares a network with a player
      // already picked: no two of the four may (the Elo balance below can
      // put any two on opposite teams).
      const near: MatchCandidate[] = [];
      for (const b of candidates) {
        if (near.length === 3) break;
        if (!anyApart([b], near, recent)) near.push(b);
      }
      if (near.length < 3) continue;
      // Balance by Elo: strongest + weakest against the middle two.
      const four = [a, ...near].sort((x, y) => y.elo - x.elo);
      return {
        teams: [
          [four[0].publicId, four[3].publicId],
          [four[1].publicId, four[2].publicId],
        ],
      };
    }
    return null;
  }
  // Clan wars: the two clans that have waited longest with a full team,
  // where no player of one shares a network with a player of the other (one
  // person with accounts in two clans must not play, and farm, themselves).
  const ready = readyClans(byAge);
  for (let i = 0; i < ready.length; i++) {
    const [tagA, listA] = ready[i];
    const teamA = listA.slice(0, CLAN_WARS_TEAM_SIZE);
    for (let j = i + 1; j < ready.length; j++) {
      const [tagB, listB] = ready[j];
      // The oldest members of B who share no network with A's team.
      const teamB = listB
        .filter((b) => !anyApart([b], teamA, recent))
        .slice(0, CLAN_WARS_TEAM_SIZE);
      if (teamB.length < CLAN_WARS_TEAM_SIZE) continue;
      return {
        teams: [teamA.map((c) => c.publicId), teamB.map((c) => c.publicId)],
        clanTags: [tagA, tagB],
      };
    }
  }
  return null;
}

export class Matchmaking extends DurableObject<Env> implements MatchmakingRpc {
  private readonly log = edgeLog({ comp: "matchmaking" });
  private playlist: MapPlaylist | null = null;
  private mode: MatchmakingQueue | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)`,
    );
    // Pairs of accounts matched together lately (REMATCH_COOLDOWN_MS).
    ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS recent_pairs (pair TEXT PRIMARY KEY, at INTEGER NOT NULL)`,
    );
    const row = ctx.storage.sql
      .exec<{ v: string }>(`SELECT v FROM meta WHERE k = 'mode'`)
      .toArray()[0];
    if (row !== undefined) this.mode = row.v as MatchmakingQueue;
    // A client that pings is answered without waking (or billing) the DO.
    ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair(
        JSON.stringify({ type: "ping" }),
        JSON.stringify({ type: "pong" }),
      ),
    );
  }

  async fetch(req: Request): Promise<Response> {
    if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return new Response("expected a WebSocket upgrade", { status: 426 });
    }
    const mode = new URL(req.url).searchParams.get("mode");
    if (!MATCHMAKING_QUEUES.includes(mode as MatchmakingQueue)) {
      return new Response("unknown mode", { status: 400 });
    }
    if (this.mode === null) {
      this.mode = mode as MatchmakingQueue;
      this.ctx.storage.sql.exec(
        `INSERT OR REPLACE INTO meta (k, v) VALUES ('mode', ?)`,
        this.mode,
      );
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    const group =
      this.env.GAME_ENV === "dev"
        ? undefined
        : // Expanded first, so every form of one IPv6 /48 hashes alike.
          await ipGroup(this.env, roomIp(clientIp(req)));
    server.serializeAttachment({
      state: "connected",
      ipGroup: group,
    } satisfies QueueEntry);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    const entry = ws.deserializeAttachment() as QueueEntry | null;
    if (entry?.state !== "connected") return; // only the first join counts
    let frame: z.infer<typeof JoinFrameSchema>;
    try {
      const text =
        typeof message === "string"
          ? message
          : new TextDecoder().decode(message);
      frame = JoinFrameSchema.parse(JSON.parse(text));
    } catch {
      ws.close(CloseCode.BadRequest, CloseReason.InvalidMessage);
      return;
    }
    const auth = await verifyToken(this.env, frame.jwt, {
      allowGuestUuid: false,
    });
    if (auth.type !== "success" || auth.claims === null) {
      ws.close(CloseCode.Unauthorized, CloseReason.LoginRequired);
      return;
    }
    const userId = auth.persistentId;
    const mode = this.mode!;
    const statsMode = mode === "2v2" ? "2v2" : mode === "1v1" ? "1v1" : "ffa";
    const [user, stats, clan, verification] = await this.env.DB.batch<
      Record<string, unknown>
    >([
      this.env.DB.prepare(
        `SELECT public_id, role, deleted_at, is_bot FROM users WHERE id = ?`,
      ).bind(userId),
      this.env.DB.prepare(
        `SELECT elo FROM player_stats WHERE user_id = ? AND mode = ?`,
      ).bind(userId, statsMode),
      this.env.DB.prepare(
        `SELECT tag FROM clan_members WHERE user_id = ?`,
      ).bind(userId),
      this.env.DB.prepare(
        `SELECT status FROM account_verification WHERE user_id = ?`,
      ).bind(userId),
    ]);
    const u = user.results[0] as
      | {
          public_id: string;
          role: string;
          deleted_at: number | null;
          is_bot: number;
        }
      | undefined;
    if (u === undefined || u.deleted_at !== null) {
      ws.close(CloseCode.Unauthorized, CloseReason.InvalidToken);
      return;
    }
    if (u.role === "banned" || auth.claims.role === "banned") {
      ws.close(CloseCode.Banned, CloseReason.Banned);
      return;
    }
    // Ranked (every queue here) is for Verified accounts only. A bot
    // account (admin-created, no Discord to verify with) counts as Verified.
    const bot = u.is_bot === 1;
    const status = (verification.results[0] as { status: string } | undefined)
      ?.status;
    if ((status !== "verified" && !bot) || u.role === "flagged") {
      ws.close(CloseCode.NotTrusted, CloseReason.NotTrusted);
      return;
    }
    let clanTag: string | undefined;
    if (mode === "clanwars") {
      const member = (clan.results[0] as { tag: string } | undefined)?.tag;
      if (
        member === undefined ||
        frame.clanTag === undefined ||
        frame.clanTag.toUpperCase() !== member
      ) {
        ws.close(CloseCode.InvalidClan, CloseReason.InvalidClan);
        return;
      }
      clanTag = member;
    }
    // One queue slot per account: a second tab replaces the first.
    for (const other of this.ctx.getWebSockets()) {
      if (other === ws) continue;
      const e = other.deserializeAttachment() as QueueEntry | null;
      if (e?.state === "queued" && e.userId === userId) {
        other.serializeAttachment({ state: "matched" } satisfies QueueEntry);
        other.close(CloseCode.Normal, "replaced");
      }
    }
    ws.serializeAttachment({
      state: "queued",
      ipGroup: entry.ipGroup,
      userId,
      publicId: u.public_id,
      elo: (stats.results[0] as { elo: number } | undefined)?.elo ?? 1000,
      joinedAt: Date.now(),
      clanTag,
      ...(bot ? { bot: true } : {}),
    } satisfies QueueEntry);
    await this.pairAndBroadcast();
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    ws.serializeAttachment({ state: "matched" } satisfies QueueEntry);
    this.broadcastQueueSize();
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws);
  }

  async alarm(): Promise<void> {
    this.countAlarm();
    const now = Date.now();
    for (const { ws, entry } of this.queued()) {
      if (now - (entry.joinedAt ?? now) < MAX_QUEUE_WAIT_MS) continue;
      ws.serializeAttachment({ state: "matched" } satisfies QueueEntry);
      // Retryable: the client re-queues with a fresh wait.
      ws.close(CloseCode.TryAgainLater, "queue wait limit");
    }
    await this.pairAndBroadcast();
  }

  /**
   * Alarms are billed requests the directory's daily budget would not see;
   * they are reported in batches so the report itself stays cheap.
   */
  private countAlarm(): void {
    const sql = this.ctx.storage.sql;
    const row = sql
      .exec<{ v: string }>(`SELECT v FROM meta WHERE k = 'alarms'`)
      .toArray()[0];
    const count = Number(row?.v ?? 0) + 1;
    if (count < ALARM_REPORT_BATCH) {
      sql.exec(
        `INSERT OR REPLACE INTO meta (k, v) VALUES ('alarms', ?)`,
        String(count),
      );
      return;
    }
    sql.exec(`DELETE FROM meta WHERE k = 'alarms'`);
    this.ctx.waitUntil(
      lobbyDirectoryStub(this.env)
        .extraRequests(count)
        .catch((error: unknown) => {
          this.log.warn(`directory extraRequests failed: ${error}`);
        }),
    );
  }

  async queueSize(): Promise<{ count: number; clanCount: number }> {
    return this.sizes(this.queued());
  }

  private queued(): { ws: WebSocket; entry: QueueEntry }[] {
    const out: { ws: WebSocket; entry: QueueEntry }[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.readyState !== 1) continue;
      const entry = ws.deserializeAttachment() as QueueEntry | null;
      if (entry?.state === "queued") out.push({ ws, entry });
    }
    return out;
  }

  private sizes(queued: { entry: QueueEntry }[]) {
    const clans = new Set(
      queued.map((q) => q.entry.clanTag).filter((t) => t !== undefined),
    );
    return { count: queued.length, clanCount: clans.size };
  }

  private broadcastQueueSize(): void {
    const queued = this.queued();
    const msg = JSON.stringify({ type: "queue-size", ...this.sizes(queued) });
    for (const { ws } of queued) {
      try {
        ws.send(msg);
      } catch {
        // Closing.
      }
    }
  }

  private candidates(
    queued: { entry: QueueEntry }[],
    now: number,
  ): MatchCandidate[] {
    return queued.map((q) => ({
      publicId: q.entry.publicId!,
      elo: q.entry.elo ?? 1000,
      joinedAt: q.entry.joinedAt ?? now,
      clanTag: q.entry.clanTag,
      ipGroup: q.entry.ipGroup,
      bot: q.entry.bot,
    }));
  }

  private async pairAndBroadcast(): Promise<void> {
    const mode = this.mode;
    if (mode === null) return;
    for (;;) {
      const queued = this.queued();
      const now = Date.now();
      const queue = this.candidates(queued, now);
      if (!canEverMatch(mode, queue)) break;
      const match = findMatch(mode, queue, now, this.recentPairs(now));
      if (match === null) break;
      await this.startMatch(mode, match, queued);
    }
    this.broadcastQueueSize();
    await this.scheduleAlarm(mode);
  }

  /** See the cadence rules at the top of this file. */
  private async scheduleAlarm(mode: MatchmakingQueue): Promise<void> {
    const now = Date.now();
    const queue = this.candidates(this.queued(), now);
    if (queue.length === 0) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    const oldest = Math.min(...queue.map((c) => c.joinedAt));
    const interval = canEverMatch(mode, queue)
      ? pairIntervalMs(now - oldest)
      : KEEPALIVE_ALARM_MS;
    const expiry = oldest + MAX_QUEUE_WAIT_MS;
    await this.ctx.storage.setAlarm(
      Math.max(now + 1, Math.min(now + interval, expiry)),
    );
  }

  /** pairKey()s of the accounts matched together within the cooldown. */
  private recentPairs(now: number): Set<string> {
    return new Set(
      this.ctx.storage.sql
        .exec<{
          pair: string;
        }>(
          `SELECT pair FROM recent_pairs WHERE at > ?`,
          now - REMATCH_COOLDOWN_MS,
        )
        .toArray()
        .map((r) => r.pair),
    );
  }

  private rememberPairs(players: readonly string[], now: number): void {
    const sql = this.ctx.storage.sql;
    sql.exec(
      `DELETE FROM recent_pairs WHERE at <= ?`,
      now - REMATCH_COOLDOWN_MS,
    );
    for (let i = 0; i < players.length; i++) {
      for (let j = i + 1; j < players.length; j++) {
        sql.exec(
          `INSERT OR REPLACE INTO recent_pairs (pair, at) VALUES (?, ?)`,
          pairKey(players[i], players[j]),
          now,
        );
      }
    }
  }

  private async startMatch(
    mode: MatchmakingQueue,
    match: { teams: string[][]; clanTags?: string[] },
    queued: { ws: WebSocket; entry: QueueEntry }[],
  ): Promise<void> {
    const players = match.teams.flat();
    const sockets = queued.filter((q) => players.includes(q.entry.publicId!));
    // Taken out of the queue before the await, so a concurrent pass cannot
    // match them twice.
    for (const { ws } of sockets) {
      ws.serializeAttachment({ state: "matched" } satisfies QueueEntry);
    }
    this.playlist ??= edgePlaylist();
    const base =
      mode === "1v1"
        ? this.playlist.get1v1Config()
        : mode === "2v2"
          ? this.playlist.get2v2Config()
          : this.playlist.getClanWarsConfig(match.teams.length, players.length);
    const gameID = newGameId();
    const res = await gameRoomStub(this.env, gameID).init({
      gameID,
      origin: "matchmaking",
      gameConfig: { ...base, allowedPublicIds: players },
      matchmakingTeams: match.teams,
      matchmakingClanTags: match.clanTags,
      startDeadline: Date.now() + MATCH_START_DEADLINE_MS,
    });
    if (!res.ok) {
      this.log.error(`match room init failed: ${res.reason}`, { gameID });
      for (const { ws } of sockets) {
        ws.close(CloseCode.TryAgainLater, CloseReason.InternalError);
      }
      return;
    }
    this.rememberPairs(players, Date.now());
    this.log.info("match made", { gameID, mode, players: players.length });
    const msg = JSON.stringify({ type: "match-assignment", gameId: gameID });
    for (const { ws } of sockets) {
      try {
        ws.send(msg);
      } catch {
        // The player left in the meantime; the deadline cancels the match.
      }
    }
  }
}
