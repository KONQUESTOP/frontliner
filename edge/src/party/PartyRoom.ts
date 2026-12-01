// A party of up to PARTY_MAX_SIZE accounts, one Durable Object per party id
// (idFromName(partyId), routes/party.ts). It exists only once a player
// presses "Invite friends"; a party of one has no room at all.
//
// Protocol (JSON text frames, packages/shared/src/party/PartySchemas.ts):
// the client opens /papi/party/:id/ws and sends `hello` first; the room
// answers every change with a `state` frame to every member. The leader's
// `go` registers the party with a public lobby (GameRoom.registerParty) or
// the Ranked 2v2 queue (Matchmaking.registerParty) and then tells every
// member to follow (`go`).
//
// Round 2: each member's chosen `land` (validated with partyLandOrNull) is
// stored and broadcast; invites go through UserInbox.deliver(), which holds
// them for a target in a game or offline instead of refusing.
//
// Request budget: sockets hibernate, "ping" is an auto-response (never
// wakes the room), no alarms, offline members are pruned lazily on the next
// hello. Billed requests are counted in memory and reported to the
// directory's daily budget in batches (RequestMeter).

import { catalogSkin } from "@openfront/shared/FrontlinerCatalog";
import { registerReasonToError } from "@openfront/shared/party/PartyContract";
import {
  PARTY_MAX_SIZE,
  PARTY_OFFLINE_GRACE_MS,
  PARTY_PING,
  PARTY_PONG,
  type PartyClientFrame,
  PartyClientFrameSchema,
  PartyCloseCode,
  type InviteDelivery,
  type PartyErrorCode,
  PartyIdSchema,
  type PartyInviteReason,
  partyLandOrNull,
  type PartyMember,
  type PartyServerFrame,
  type PartyTarget,
} from "@openfront/shared/party/PartySchemas";
import { DurableObject } from "cloudflare:workers";
import { verifyToken } from "../auth/jwt";
import { checkUsername } from "../auth/username";
import {
  gameRoomStub,
  lobbyDirectoryStub,
  matchmakingStub,
  userInboxStub,
} from "../core/contracts";
import { inviteRelation } from "../core/friends";
import type { Env } from "../env";
import { edgeLog } from "../game/runtime";

/** Billed requests are reported to the directory in batches of this. */
export const REQUEST_REPORT_BATCH = 50;
/** One incoming WebSocket message bills this fraction of a request. */
export const WS_MESSAGE_REQUEST_SHARE = 1 / 20;
/** Per socket: at most this many frames per FRAME_WINDOW_MS (token bucket). */
export const FRAME_BURST = 20;
export const FRAME_WINDOW_MS = 10_000;
/** Per party: at most this many invites a minute. */
export const INVITES_PER_MINUTE = 10;
/** Per party: a `go` at most this often (each one costs RPCs and a seat hold). */
export const GO_COOLDOWN_MS = 5_000;
/** A meter whose last socket closed reports only from this many requests on. */
export const IDLE_FLUSH_MIN = 3;

/**
 * Counts a Durable Object's billed requests (1 per fetch, 1 per outgoing RPC,
 * 1/20 per incoming WebSocket message) in memory and reports them to
 * LobbyDirectory.extraRequests in batches, or when the last socket closes
 * with at least IDLE_FLUSH_MIN pending (a report is itself a billed RPC, so a
 * socket that just opened and closed is not worth one; its count waits for
 * the next one). Each report counts itself too. An eviction loses at most one
 * batch of the estimate.
 */
export class RequestMeter {
  private pending = 0;
  private readonly log;

  constructor(
    private readonly ctx: DurableObjectState,
    private readonly env: Env,
    comp: string,
  ) {
    this.log = edgeLog({ comp });
  }

  add(n: number): void {
    this.pending += n;
    if (this.pending >= REQUEST_REPORT_BATCH) this.flush();
  }

  addMessage(): void {
    this.add(WS_MESSAGE_REQUEST_SHARE);
  }

  /** The last socket closed: report unless the count is tiny. */
  flushIdle(): void {
    if (this.pending >= IDLE_FLUSH_MIN) this.flush();
  }

  flush(): void {
    const n = Math.ceil(this.pending - 1e-9);
    if (n <= 0) return;
    this.pending = 0;
    this.ctx.waitUntil(
      lobbyDirectoryStub(this.env)
        .extraRequests(n + 1)
        .catch((error: unknown) => {
          this.log.warn(`directory extraRequests failed: ${error}`);
        }),
    );
  }
}

/** One socket's state, kept as its hibernation attachment. */
type PartyAttachment =
  | { state: "connected"; partyId: string }
  | {
      state: "member";
      partyId: string;
      publicId: string;
      userId: string;
      /** Token bucket (FRAME_BURST per FRAME_WINDOW_MS). */
      tokens: number;
      at: number;
    }
  /** Closed by the room (kicked, replaced, left): never counts as online. */
  | { state: "closed" };

type MemberAttachment = Extract<PartyAttachment, { state: "member" }>;

type MemberRow = {
  public_id: string;
  user_id: string;
  username: string;
  skin: string | null;
  /** Chosen land (PARTY_LAND_IDS) or null; added in round 2 (migrated). */
  land: string | null;
  ready: number;
  ord: number;
  offline_since: number | null;
};

export class PartyRoom extends DurableObject<Env> {
  private readonly log = edgeLog({ comp: "party" });
  private readonly meter: RequestMeter;
  /** Invite times (ms) within the last minute, in memory. */
  private inviteTimes: number[] = [];
  /**
   * Members whose account-wide invite quota (their UserInbox.spend) is used
   * up, until when: refused here without another RPC.
   */
  private readonly inviteBlocked = new Map<string, number>();
  /** A `go` is waiting on its RPCs: a second one is refused meanwhile. */
  private going = false;
  /** When the last `go` started (GO_COOLDOWN_MS). */
  private lastGoAt = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.meter = new RequestMeter(ctx, env, "party");
    this.ensureSchema();
    ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair(PARTY_PING, PARTY_PONG),
    );
  }

  private ensureSchema(): void {
    const sql = this.ctx.storage.sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS members (
      public_id TEXT PRIMARY KEY, user_id TEXT NOT NULL, username TEXT NOT NULL,
      skin TEXT, ready INTEGER NOT NULL DEFAULT 0, ord INTEGER NOT NULL,
      offline_since INTEGER)`);
    sql.exec(
      `CREATE TABLE IF NOT EXISTS kicked (public_id TEXT PRIMARY KEY, at INTEGER)`,
    );
    // Round 2: live rooms already have a members table without `land`.
    const hasLand = sql
      .exec<{ name: string }>(`PRAGMA table_info(members)`)
      .toArray()
      .some((c) => c.name === "land");
    if (!hasLand) sql.exec(`ALTER TABLE members ADD COLUMN land TEXT`);
  }

  async fetch(req: Request): Promise<Response> {
    this.meter.add(1);
    if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return new Response("expected a WebSocket upgrade", { status: 426 });
    }
    // /papi/party/:id/ws (the route already checked the id).
    const parts = new URL(req.url).pathname.split("/");
    const partyId = parts[parts.length - 2] ?? "";
    if (!PartyIdSchema.safeParse(partyId).success) {
      return new Response("bad party id", { status: 400 });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({
      state: "connected",
      partyId,
    } satisfies PartyAttachment);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    this.meter.addMessage();
    const att = ws.deserializeAttachment() as PartyAttachment | null;
    if (att === null || att.state === "closed") return;
    let frame: PartyClientFrame;
    try {
      const text =
        typeof message === "string"
          ? message
          : new TextDecoder().decode(message);
      frame = PartyClientFrameSchema.parse(JSON.parse(text));
    } catch {
      this.closeWith(ws, PartyCloseCode.BadRequest, "bad_request");
      return;
    }
    if (att.state === "connected") {
      if (frame.type !== "hello") {
        this.closeWith(ws, PartyCloseCode.BadRequest, "hello_first");
        return;
      }
      await this.hello(ws, att.partyId, frame);
      return;
    }
    // A member: the token bucket first.
    const now = Date.now();
    const tokens = Math.min(
      FRAME_BURST,
      att.tokens + ((now - att.at) * FRAME_BURST) / FRAME_WINDOW_MS,
    );
    if (tokens < 1) {
      this.closeWith(ws, PartyCloseCode.RateLimited, "rate_limited");
      return;
    }
    const me: MemberAttachment = { ...att, tokens: tokens - 1, at: now };
    ws.serializeAttachment(me satisfies PartyAttachment);
    // The member may have been removed while this socket stayed open.
    if (this.member(me.publicId) === null) {
      this.closeWith(ws, PartyCloseCode.Left, "not_member");
      return;
    }
    switch (frame.type) {
      case "hello":
        return; // already in
      case "profile":
        this.profile(me, frame);
        this.broadcastState();
        return;
      case "ready":
        if (this.leader() !== me.publicId) {
          this.ctx.storage.sql.exec(
            `UPDATE members SET ready = ? WHERE public_id = ?`,
            frame.ready ? 1 : 0,
            me.publicId,
          );
        }
        this.broadcastState();
        return;
      case "invite":
        await this.invite(ws, me, frame.username, frame.publicId);
        return;
      case "kick":
        this.kick(ws, me, frame.publicId);
        return;
      case "promote":
        this.promote(ws, me, frame.publicId);
        return;
      case "leave":
        await this.leave(me.publicId);
        return;
      case "go":
        await this.go(ws, me, frame.target);
        return;
      case "cancel":
        this.broadcast({ type: "cancel", by: me.publicId });
        return;
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    const att = ws.deserializeAttachment() as PartyAttachment | null;
    ws.serializeAttachment({ state: "closed" } satisfies PartyAttachment);
    if (att?.state === "member" && this.member(att.publicId) !== null) {
      if (!this.online(att.publicId)) {
        this.ctx.storage.sql.exec(
          `UPDATE members SET offline_since = ? WHERE public_id = ?`,
          Date.now(),
          att.publicId,
        );
        this.broadcastState();
      }
    }
    if (this.memberSockets().length === 0) this.meter.flushIdle();
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws);
  }

  // --- hello ------------------------------------------------------------------------------

  private async hello(
    ws: WebSocket,
    partyId: string,
    frame: Extract<PartyClientFrame, { type: "hello" }>,
  ): Promise<void> {
    const auth = await verifyToken(this.env, frame.jwt, {
      allowGuestUuid: false,
    });
    if (auth.type !== "success" || auth.claims === null) {
      this.closeWith(ws, PartyCloseCode.Unauthorized, "unauthorized");
      return;
    }
    const user = await this.env.DB.prepare(
      `SELECT id, public_id, role, deleted_at, username FROM users WHERE id = ?`,
    )
      .bind(auth.persistentId)
      .first<{
        id: string;
        public_id: string;
        role: string;
        deleted_at: number | null;
        username: string | null;
      }>();
    if (
      user === null ||
      user.deleted_at !== null ||
      user.role === "banned" ||
      auth.claims.role === "banned"
    ) {
      this.closeWith(ws, PartyCloseCode.Unauthorized, "unauthorized");
      return;
    }
    // Creating a party is capped per account (UserInbox.spend), so one
    // account can't open room after room to multiply the per-party limits.
    if (
      frame.intent === "create" &&
      this.memberCount() === 0 &&
      this.member(user.public_id) === null
    ) {
      this.meter.add(1);
      let wait: number;
      try {
        wait = await userInboxStub(this.env, user.public_id).spend("create");
      } catch (e) {
        this.log.warn(`create quota check failed: ${e}`);
        wait = 0;
      }
      if (wait > 0) {
        this.closeWith(ws, PartyCloseCode.RateLimited, "rate_limited");
        return;
      }
    }
    // The socket may have closed during the awaits.
    if (ws.readyState !== 1) return;

    const sql = this.ctx.storage.sql;
    const now = Date.now();
    this.pruneOffline(now);
    const publicId = user.public_id;
    const username =
      validName(frame.username) ?? validName(user.username) ?? "Player";
    const skin = catalogSkin(frame.skin) !== undefined ? frame.skin : null;
    const land = partyLandOrNull(frame.land);

    if (this.member(publicId) !== null) {
      // A reconnect (or a second tab): the newest socket wins.
      for (const other of this.socketsOf(publicId)) {
        if (other !== ws) {
          this.closeWith(other, PartyCloseCode.Replaced, "replaced");
        }
      }
      sql.exec(
        `UPDATE members SET offline_since = NULL, username = ?, skin = ?, land = ?,
          user_id = ? WHERE public_id = ?`,
        username,
        skin,
        land,
        user.id,
        publicId,
      );
    } else {
      const count = this.memberCount();
      if (frame.intent === "create") {
        if (count !== 0) {
          this.closeWith(ws, PartyCloseCode.BadRequest, "party_exists");
          return;
        }
        // A fresh party under this id: nothing of an older one carries over.
        sql.exec(`DELETE FROM meta`);
        sql.exec(`DELETE FROM kicked`);
      } else {
        if (count === 0) {
          this.closeWith(ws, PartyCloseCode.NotFound, "not_found");
          await this.wipeIfEmpty();
          return;
        }
        const kicked = sql
          .exec(`SELECT 1 FROM kicked WHERE public_id = ?`, publicId)
          .toArray();
        if (kicked.length > 0) {
          this.closeWith(ws, PartyCloseCode.Kicked, "kicked");
          return;
        }
        if (count >= PARTY_MAX_SIZE) {
          this.closeWith(ws, PartyCloseCode.Full, "full");
          return;
        }
        const commit = this.meta("git_commit");
        if (
          commit !== null &&
          frame.gitCommit !== undefined &&
          frame.gitCommit !== commit
        ) {
          this.closeWith(ws, PartyCloseCode.VersionMismatch, "version");
          return;
        }
      }
      const maxOrd =
        sql
          .exec<{ m: number | null }>(`SELECT max(ord) AS m FROM members`)
          .toArray()[0]?.m ?? 0;
      sql.exec(
        `INSERT INTO members (public_id, user_id, username, skin, land, ready, ord, offline_since)
         VALUES (?, ?, ?, ?, ?, 0, ?, NULL)`,
        publicId,
        user.id,
        username,
        skin,
        land,
        maxOrd + 1,
      );
      if (this.leader() === null) {
        this.setMeta("leader", publicId);
        if (frame.gitCommit !== undefined) {
          this.setMeta("git_commit", frame.gitCommit);
        }
      }
    }
    ws.serializeAttachment({
      state: "member",
      partyId,
      publicId,
      userId: user.id,
      tokens: FRAME_BURST,
      at: now,
    } satisfies PartyAttachment);
    this.broadcastState();
  }

  /** Drops members offline for longer than PARTY_OFFLINE_GRACE_MS. */
  private pruneOffline(now: number): void {
    const sql = this.ctx.storage.sql;
    const stale = sql
      .exec<{ public_id: string }>(
        `SELECT public_id FROM members WHERE offline_since IS NOT NULL AND offline_since < ?`,
        now - PARTY_OFFLINE_GRACE_MS,
      )
      .toArray()
      .map((r) => r.public_id)
      // Never someone with a live socket.
      .filter((p) => !this.online(p));
    for (const p of stale) {
      sql.exec(`DELETE FROM members WHERE public_id = ?`, p);
    }
    if (stale.length > 0) this.fixLeader();
  }

  // --- member frames ----------------------------------------------------------------------

  private profile(
    me: MemberAttachment,
    frame: Extract<PartyClientFrame, { type: "profile" }>,
  ): void {
    const sql = this.ctx.storage.sql;
    const rawName = frame.username;
    const rawSkin = frame.skin;
    if (rawName !== undefined) {
      const name = validName(rawName);
      if (name !== null) {
        sql.exec(
          `UPDATE members SET username = ? WHERE public_id = ?`,
          name,
          me.publicId,
        );
      }
    }
    if (rawSkin !== undefined) {
      const skin = catalogSkin(rawSkin) !== undefined ? rawSkin : null;
      sql.exec(
        `UPDATE members SET skin = ? WHERE public_id = ?`,
        skin,
        me.publicId,
      );
    }
    // Absent: unchanged; null (or an unknown id): back to the slot default.
    if (frame.land !== undefined) {
      sql.exec(
        `UPDATE members SET land = ? WHERE public_id = ?`,
        partyLandOrNull(frame.land),
        me.publicId,
      );
    }
  }

  private async invite(
    ws: WebSocket,
    me: MemberAttachment,
    rawName: string | undefined,
    rawPublicId: string | undefined,
  ): Promise<void> {
    const result = (
      ok: boolean,
      username?: string,
      reason?: PartyInviteReason,
      candidates?: { publicId: string; username: string }[],
      delivery?: InviteDelivery,
    ) =>
      this.send(ws, {
        type: "inviteResult",
        ok,
        ...(username !== undefined ? { username } : {}),
        ...(reason !== undefined ? { reason } : {}),
        ...(delivery !== undefined ? { delivery } : {}),
        ...(candidates !== undefined ? { candidates } : {}),
      });
    const now = Date.now();
    this.inviteTimes = this.inviteTimes.filter((t) => t > now - 60_000);
    if (this.inviteTimes.length >= INVITES_PER_MINUTE) {
      result(false, rawName, "rate_limited");
      return;
    }
    const blockedUntil = this.inviteBlocked.get(me.publicId);
    if (blockedUntil !== undefined && blockedUntil > now) {
      result(false, rawName, "rate_limited");
      return;
    }
    this.inviteTimes.push(now);
    // The account-wide quota, across every party the sender is in.
    this.meter.add(1);
    let wait: number;
    try {
      wait = await userInboxStub(this.env, me.publicId).spend("invite");
    } catch (e) {
      this.log.warn(`invite quota check failed: ${e}`);
      wait = 0;
    }
    if (wait > 0) {
      this.inviteBlocked.set(me.publicId, now + wait);
      result(false, rawName, "rate_limited");
      return;
    }
    this.inviteBlocked.delete(me.publicId);

    let target: { id: string; public_id: string; username: string } | null;
    try {
      if (rawPublicId !== undefined) {
        target = await this.env.DB.prepare(
          `SELECT id, public_id, username FROM users
            WHERE public_id = ? AND deleted_at IS NULL AND username IS NOT NULL`,
        )
          .bind(rawPublicId)
          .first<{ id: string; public_id: string; username: string }>();
        if (target === null) {
          result(false, rawName, "not_found");
          return;
        }
      } else if (rawName !== undefined && rawName.trim() !== "") {
        const name = rawName.trim();
        const rows = (
          await this.env.DB.prepare(
            `SELECT id, public_id, username FROM users
              WHERE username = ? COLLATE NOCASE AND deleted_at IS NULL LIMIT 5`,
          )
            .bind(name)
            .all<{ id: string; public_id: string; username: string }>()
        ).results;
        if (rows.length === 0) {
          result(false, name, "not_found");
          return;
        }
        if (rows.length > 1) {
          result(
            false,
            name,
            "ambiguous",
            rows.map((r) => ({ publicId: r.public_id, username: r.username })),
          );
          return;
        }
        target = rows[0];
      } else {
        result(false, rawName, "not_found");
        return;
      }
    } catch (e) {
      this.log.warn(`invite lookup failed: ${e}`);
      this.send(ws, { type: "error", code: "generic" });
      return;
    }

    if (target.public_id === me.publicId) {
      result(false, target.username, "self");
      return;
    }
    if (this.member(target.public_id) !== null) {
      result(false, target.username, "already_member");
      return;
    }
    if (this.memberCount() >= PARTY_MAX_SIZE) {
      result(false, target.username, "full");
      return;
    }
    // Only a friend learns where the invite went (shown now / held in a
    // game / held offline): for anyone else that would be the presence the
    // friends system only shows to friends. A blocked inviter is answered
    // like any delivered invite, and nothing is delivered.
    let relation: { blocked: boolean; friends: boolean };
    try {
      relation = await inviteRelation(this.env.DB, me.userId, target.id);
    } catch (e) {
      this.log.warn(`invite relation lookup failed: ${e}`);
      this.send(ws, { type: "error", code: "generic" });
      return;
    }
    if (relation.blocked) {
      result(true, target.username);
      return;
    }
    const from = this.member(me.publicId);
    this.meter.add(1);
    // Shown now when they are on the menu, else held in their inbox until
    // they are (in a game or offline): never refused for being away.
    let delivery: InviteDelivery;
    try {
      delivery = await userInboxStub(this.env, target.public_id).deliver({
        partyId: me.partyId,
        fromName: from?.username ?? "Player",
        fromPublicId: me.publicId,
        at: now,
      });
    } catch (e) {
      this.log.warn(`inbox deliver failed: ${e}`);
      this.send(ws, { type: "error", code: "generic" });
      return;
    }
    result(
      true,
      target.username,
      undefined,
      undefined,
      relation.friends ? delivery : undefined,
    );
  }

  private kick(ws: WebSocket, me: MemberAttachment, target: string): void {
    if (this.leader() !== me.publicId) {
      this.send(ws, { type: "error", code: "not_leader" });
      return;
    }
    if (target === me.publicId || this.member(target) === null) return;
    const sql = this.ctx.storage.sql;
    sql.exec(`DELETE FROM members WHERE public_id = ?`, target);
    sql.exec(
      `INSERT OR REPLACE INTO kicked (public_id, at) VALUES (?, ?)`,
      target,
      Date.now(),
    );
    for (const s of this.socketsOf(target)) {
      this.closeWith(s, PartyCloseCode.Kicked, "kicked");
    }
    this.broadcastState();
  }

  private promote(ws: WebSocket, me: MemberAttachment, target: string): void {
    if (this.leader() !== me.publicId) {
      this.send(ws, { type: "error", code: "not_leader" });
      return;
    }
    if (target === me.publicId || this.member(target) === null) return;
    this.setMeta("leader", target);
    this.broadcastState();
  }

  private async leave(publicId: string): Promise<void> {
    this.ctx.storage.sql.exec(
      `DELETE FROM members WHERE public_id = ?`,
      publicId,
    );
    for (const s of this.socketsOf(publicId)) {
      this.closeWith(s, PartyCloseCode.Left, "left");
    }
    if (await this.wipeIfEmpty()) {
      if (this.memberSockets().length === 0) this.meter.flushIdle();
      return;
    }
    this.fixLeader();
    this.broadcastState();
  }

  private async go(
    ws: WebSocket,
    me: MemberAttachment,
    target: PartyTarget,
  ): Promise<void> {
    const fail = (code: PartyErrorCode) =>
      this.send(ws, { type: "error", code });
    if (this.leader() !== me.publicId) return fail("not_leader");
    const members = this.members();
    if (target.kind === "ranked2v2") {
      if (members.length !== 2) return fail("ranked_size");
    } else if (members.length < 2) {
      return fail("generic");
    }
    if (members.some((m) => !this.online(m.public_id))) {
      return fail("member_offline");
    }
    if (members.some((m) => m.public_id !== me.publicId && m.ready === 0)) {
      return fail("not_ready");
    }
    const now = Date.now();
    if (this.going || now - this.lastGoAt < GO_COOLDOWN_MS) {
      return fail("rate_limited");
    }
    this.going = true;
    this.lastGoAt = now;
    const partyId = me.partyId;
    // The members registered below. The input gate opens during the RPCs, so
    // someone may join or leave meanwhile: only these members follow (a
    // newcomer holds no seat and was never part of the registered party).
    const publicIds = members.map((m) => m.public_id);
    try {
      const code =
        target.kind === "ranked2v2"
          ? await this.goRanked(partyId, publicIds)
          : await this.goLobby(partyId, publicIds, target.gameID);
      if (code !== null) return fail(code);
    } catch (e) {
      this.log.warn(`party go failed: ${e}`, { partyId });
      return fail("generic");
    } finally {
      this.going = false;
    }
    this.ctx.storage.sql.exec(`UPDATE members SET ready = 0`);
    this.broadcast(
      { type: "go", goId: crypto.randomUUID(), target },
      new Set(publicIds),
    );
    this.broadcastState();
  }

  /** §4: both members Verified (or bots), then the 2v2 queue holds the pair. */
  private async goRanked(
    partyId: string,
    publicIds: string[],
  ): Promise<PartyErrorCode | null> {
    const rows = (
      await this.env.DB.prepare(
        `SELECT u.public_id, u.is_bot, v.status FROM users u
           LEFT JOIN account_verification v ON v.user_id = u.id
          WHERE u.public_id IN (?, ?)`,
      )
        .bind(publicIds[0], publicIds[1])
        .all<{ public_id: string; is_bot: number; status: string | null }>()
    ).results;
    const ok = publicIds.every((p) =>
      rows.some(
        (r) => r.public_id === p && (r.status === "verified" || r.is_bot === 1),
      ),
    );
    if (!ok) return "not_verified";
    this.meter.add(1);
    const res = await matchmakingStub(this.env, "2v2").registerParty({
      partyId,
      publicIds,
      mode: "2v2",
    });
    if (!res.ok) return res.reason === "size" ? "ranked_size" : "generic";
    return null;
  }

  /** §3 steps 1-3: materialize the virtual lobby, then hold the party's seats. */
  private async goLobby(
    partyId: string,
    publicIds: string[],
    gameID: string,
  ): Promise<PartyErrorCode | null> {
    this.meter.add(1);
    const mat = await lobbyDirectoryStub(this.env).materialize(gameID);
    if (!mat.ok) {
      if (mat.reason === "started") return "lobby_started";
      if (mat.reason === "budget") return "budget";
      // "unknown": not a listed public lobby. Parties only join public
      // lobbies, and every one of those is listed until it starts, so there
      // is no room worth waking (an arbitrary id would create a GameRoom).
      return "lobby_not_found";
    }
    this.meter.add(1);
    const res = await gameRoomStub(this.env, gameID).registerParty({
      partyId,
      publicIds,
    });
    if (!res.ok) return registerReasonToError(res.reason);
    return null;
  }

  // --- state ------------------------------------------------------------------------------

  private meta(k: string): string | null {
    return (
      this.ctx.storage.sql
        .exec<{ v: string | null }>(`SELECT v FROM meta WHERE k = ?`, k)
        .toArray()[0]?.v ?? null
    );
  }

  private setMeta(k: string, v: string): void {
    this.ctx.storage.sql.exec(
      `INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)`,
      k,
      v,
    );
  }

  private leader(): string | null {
    return this.meta("leader");
  }

  /** Keeps the leader a member: the lowest ord takes over. */
  private fixLeader(): void {
    const leader = this.leader();
    if (leader !== null && this.member(leader) !== null) return;
    const next = this.members()[0];
    if (next !== undefined) this.setMeta("leader", next.public_id);
    else this.ctx.storage.sql.exec(`DELETE FROM meta WHERE k = 'leader'`);
  }

  private members(): MemberRow[] {
    return this.ctx.storage.sql
      .exec<MemberRow>(`SELECT * FROM members ORDER BY ord`)
      .toArray();
  }

  private member(publicId: string): MemberRow | null {
    return (
      this.ctx.storage.sql
        .exec<MemberRow>(`SELECT * FROM members WHERE public_id = ?`, publicId)
        .toArray()[0] ?? null
    );
  }

  private memberCount(): number {
    return (
      this.ctx.storage.sql
        .exec<{ n: number }>(`SELECT count(*) AS n FROM members`)
        .toArray()[0]?.n ?? 0
    );
  }

  /** Nobody left: the whole room's storage goes. True when it was wiped. */
  private async wipeIfEmpty(): Promise<boolean> {
    if (this.memberCount() !== 0) return false;
    await this.ctx.storage.deleteAll();
    this.ensureSchema();
    this.inviteTimes = [];
    this.inviteBlocked.clear();
    return true;
  }

  // --- sockets ----------------------------------------------------------------------------

  /** Open sockets of members, with their attachments. */
  private memberSockets(): { ws: WebSocket; att: MemberAttachment }[] {
    const out: { ws: WebSocket; att: MemberAttachment }[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.readyState !== 1) continue;
      const att = ws.deserializeAttachment() as PartyAttachment | null;
      if (att?.state === "member") out.push({ ws, att });
    }
    return out;
  }

  private socketsOf(publicId: string): WebSocket[] {
    return this.memberSockets()
      .filter((s) => s.att.publicId === publicId)
      .map((s) => s.ws);
  }

  private online(publicId: string): boolean {
    return this.socketsOf(publicId).length > 0;
  }

  private broadcastState(): void {
    const sockets = this.memberSockets();
    if (sockets.length === 0) return;
    const leader = this.leader();
    const online = new Set(sockets.map((s) => s.att.publicId));
    const members: PartyMember[] = this.members().map((m) => ({
      publicId: m.public_id,
      username: m.username,
      skin: m.skin,
      land: partyLandOrNull(m.land),
      ready: m.ready === 1,
      online: online.has(m.public_id),
      leader: m.public_id === leader,
    }));
    for (const { ws, att } of sockets) {
      if (!members.some((m) => m.publicId === att.publicId)) continue;
      this.send(ws, {
        type: "state",
        partyId: att.partyId,
        you: att.publicId,
        members,
      });
    }
  }

  /** To every member, or only to those in `only`. */
  private broadcast(frame: PartyServerFrame, only?: Set<string>): void {
    const msg = JSON.stringify(frame);
    for (const { ws, att } of this.memberSockets()) {
      if (only !== undefined && !only.has(att.publicId)) continue;
      if (this.member(att.publicId) === null) continue;
      try {
        ws.send(msg);
      } catch {
        // Closing.
      }
    }
  }

  private send(ws: WebSocket, frame: PartyServerFrame): void {
    try {
      ws.send(JSON.stringify(frame));
    } catch {
      // Closing.
    }
  }

  private closeWith(ws: WebSocket, code: number, reason: string): void {
    ws.serializeAttachment({ state: "closed" } satisfies PartyAttachment);
    try {
      ws.close(code, reason);
    } catch {
      // Already closed.
    }
  }
}

/** A display name that passes the account rules, or null. */
function validName(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const c = checkUsername(raw);
  return c.ok ? c.username : null;
}
