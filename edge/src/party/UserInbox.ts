// An account's inbox, one Durable Object per publicId (idFromName(publicId)).
// Every signed-in tab keeps one socket open, on the menu and in a game
// (/papi/inbox/:publicId/ws, routes/party.ts). It carries:
// - party invites: a PartyRoom calls deliver(); shown at once when a tab is
//   on the menu, otherwise held (one per sender, INVITE_HOLD_MS, at most
//   MAX_HELD_INVITES) and pushed with `held` when a tab reports "menu";
// - friend events (routes/friends.ts calls friendEvent()) and friends'
//   presence changes (their inboxes call presence()), forwarded to every tab;
// - the account's presence: the inbox is its one authority. Each tab says
//   whether it is on the menu or in a game (hello, then `status` frames); any
//   menu tab = online, else any tab = in_game, else offline. The inbox mirrors
//   that into D1 `presence` (migration 0021) so the friends overview reads it
//   in one query, and on a change pushes it to the friends whose own presence
//   row is fresh (K RPCs for K online friends; offline friends cost nothing).
//   Changes are coalesced: at most one D1 write (and fan-out) per
//   PRESENCE_MIN_INTERVAL_MS and PRESENCE_WRITES_PER_HOUR an hour, the last
//   status winning; going offline waits PRESENCE_OFFLINE_GRACE_MS so a
//   reload or a network blip never drops the row. A deferred change is
//   written by a one-shot alarm. Storage is updated only after D1 took the
//   write, so a failed write is retried by the next event.
//
// Hibernating, no polling: an idle inbox costs nothing and a "ping" is
// answered without waking it; the only alarm is that one-shot deferred
// presence write. Storage holds the quota timestamps, `presence`
// ({status, at, writtenAt, the hour's write count} plus the owner's ids) and
// `held`.
//
// Abuse limits (one account can sit in any number of PartyRooms, and frames
// on an open socket never pass the Worker's rate limiter again):
// - spend(): the owner's account-wide quota of party creations and invites,
//   kept in storage (a few timestamps) so an eviction doesn't reset it;
// - deliver(): at most TARGET_INVITES_PER_MINUTE toasts a minute reach this
//   account, and a repeat from the same party within a minute is dropped;
// - `status` frames: STATUS_FRAME_BURST per socket, refilled at
//   STATUS_FRAMES_PER_MINUTE; a socket past that is closed (4429). A real
//   tab sends one on each game start/end and a heartbeat every 50 minutes.
//
// The Worker puts the path's publicId in the x-inbox-owner header; the hello
// frame's account must be that publicId, so nobody can read another
// account's invites.

import {
  type ClientActivity,
  type FriendEvent,
  PRESENCE_RESTAMP_MS,
  PRESENCE_TTL_MS,
  type PresenceStatus,
  type PresenceUpdate,
} from "@openfront/shared/friends/FriendsSchemas";
import {
  INVITE_HOLD_MS,
  type InboxClientMessage,
  InboxClientMessageSchema,
  type InboxServerFrame,
  type InviteDelivery,
  MAX_HELD_INVITES,
  PARTY_PING,
  PARTY_PONG,
  PartyCloseCode,
  type PartyInvite,
  PublicIdSchema,
} from "@openfront/shared/party/PartySchemas";
import { DurableObject } from "cloudflare:workers";
import { verifyToken } from "../auth/jwt";
import {
  type PartyQuotaKind,
  type UserInboxRpc,
  userInboxStub,
} from "../core/contracts";
import type { Env } from "../env";
import { edgeLog } from "../game/runtime";
import {
  D1_DAILY_WRITE_LIMIT,
  D1_NONESSENTIAL_WRITE_SHARE,
  d1WriteEstimate,
} from "../http";
import { INBOX_OWNER_HEADER } from "../routes/party";
import { RequestMeter } from "./PartyRoom";

/** Per account: party creations per CREATE_WINDOW_MS. */
export const CREATES_PER_WINDOW = 10;
export const CREATE_WINDOW_MS = 3_600_000;
/** Per account: invites sent per INVITE_WINDOW_MS, over all its parties. */
export const INVITES_PER_WINDOW = 30;
export const INVITE_WINDOW_MS = 600_000;
/** Per target: invite toasts delivered a minute. */
export const TARGET_INVITES_PER_MINUTE = 5;

/** At most one presence D1 write (and fan-out) per inbox this often. */
export const PRESENCE_MIN_INTERVAL_MS = 3_000;
/** Going offline is written this long after the last tab closed (reloads). */
export const PRESENCE_OFFLINE_GRACE_MS = 5_000;
/** Presence D1 writes per inbox per hour; past it, changes wait for the next hour. */
export const PRESENCE_WRITES_PER_HOUR = 60;
const HOUR_MS = 3_600_000;
/** A failed presence write is tried again this much later. */
export const PRESENCE_RETRY_MS = 60_000;
/** Per socket: `status` frames (token bucket). */
export const STATUS_FRAME_BURST = 10;
export const STATUS_FRAMES_PER_MINUTE = 10;

/** Storage keys. */
export const PRESENCE_KEY = "presence";
export const HELD_KEY = "held";
/** When the last tab closed (the offline grace runs from there). */
export const OFFLINE_SINCE_KEY = "offlineSince";

const QUOTA: Record<PartyQuotaKind, { max: number; windowMs: number }> = {
  create: { max: CREATES_PER_WINDOW, windowMs: CREATE_WINDOW_MS },
  invite: { max: INVITES_PER_WINDOW, windowMs: INVITE_WINDOW_MS },
};

type InboxAttachment =
  | {
      state: "connected";
      owner: string;
      /** The hello is being checked (set while its awaits run). */
      verifying?: boolean;
      /** The activity to start with: the hello's, or a later `status`. */
      pending?: ClientActivity;
    }
  | {
      state: "ready";
      publicId: string;
      userId: string;
      activity: ClientActivity;
      /** `status` frame tokens (STATUS_FRAME_BURST) as of `tokensAt`. */
      tokens?: number;
      tokensAt?: number;
    }
  | { state: "closed" };

type ReadyAttachment = Extract<InboxAttachment, { state: "ready" }>;

/** The last aggregate status, and when D1 was last written. */
export interface StoredPresence {
  status: PresenceStatus;
  /** When the status last changed (ms). */
  at: number;
  /** When the D1 row was last written (ms). */
  writtenAt: number;
  /** D1 writes since `hourStart` (PRESENCE_WRITES_PER_HOUR). */
  hourStart?: number;
  hourWrites?: number;
  userId: string;
  publicId: string;
}

/** An invite waiting for the owner to be back on the menu. */
export interface HeldInvite {
  invite: PartyInvite;
  held: "in_game" | "offline";
  expiresAt: number;
}

/** online when any tab is on the menu, in_game when only games are open. */
export function aggregateStatus(
  activities: readonly ClientActivity[],
): PresenceStatus {
  if (activities.includes("menu")) return "online";
  return activities.length > 0 ? "in_game" : "offline";
}

export class UserInbox extends DurableObject<Env> implements UserInboxRpc {
  private readonly meter: RequestMeter;
  private readonly log = edgeLog({ comp: "inbox" });
  /** Invites shown to this account in the last minute (in memory). */
  private delivered: { partyId: string; at: number }[] = [];
  /** Presence syncs run one after another (each awaits D1). */
  private presenceChain: Promise<void> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.meter = new RequestMeter(ctx, env, "inbox");
    ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair(PARTY_PING, PARTY_PONG),
    );
  }

  async fetch(req: Request): Promise<Response> {
    this.meter.add(1);
    if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return new Response("expected a WebSocket upgrade", { status: 426 });
    }
    const owner = req.headers.get(INBOX_OWNER_HEADER) ?? "";
    if (!PublicIdSchema.safeParse(owner).success) {
      return new Response("bad inbox owner", { status: 400 });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({
      state: "connected",
      owner,
    } satisfies InboxAttachment);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    this.meter.addMessage();
    const att = ws.deserializeAttachment() as InboxAttachment | null;
    if (att === null || att.state === "closed") return;
    let frame: InboxClientMessage;
    try {
      const text =
        typeof message === "string"
          ? message
          : new TextDecoder().decode(message);
      frame = InboxClientMessageSchema.parse(JSON.parse(text));
    } catch {
      this.closeWith(ws, PartyCloseCode.BadRequest, "bad_request");
      return;
    }
    if (att.state === "connected") {
      if (frame.type === "status") {
        if (att.verifying !== true) {
          this.closeWith(ws, PartyCloseCode.BadRequest, "hello_first");
          return;
        }
        // Sent right behind the hello, which is still being checked: keep it.
        ws.serializeAttachment({
          ...att,
          pending: frame.status,
        } satisfies InboxAttachment);
        return;
      }
      if (att.verifying === true) return; // a second hello in flight
      await this.hello(ws, att.owner, frame.jwt, frame.status);
      return;
    }
    if (frame.type === "hello") return; // already in
    const now = Date.now();
    const tokens = Math.min(
      STATUS_FRAME_BURST,
      (att.tokens ?? STATUS_FRAME_BURST) +
        ((now - (att.tokensAt ?? now)) * STATUS_FRAMES_PER_MINUTE) / 60_000,
    );
    if (tokens < 1) {
      this.closeWith(ws, PartyCloseCode.RateLimited, "rate_limited");
      await this.syncPresence();
      return;
    }
    const was = att.activity;
    ws.serializeAttachment({
      ...att,
      activity: frame.status,
      tokens: tokens - 1,
      tokensAt: now,
    } satisfies InboxAttachment);
    if (frame.status === "menu" && was !== "menu") await this.flushHeld();
    await this.syncPresence();
  }

  private async hello(
    ws: WebSocket,
    owner: string,
    jwt: string,
    status: ClientActivity | undefined,
  ): Promise<void> {
    // Marks the hello as in flight (a repeat is ignored meanwhile).
    ws.serializeAttachment({
      state: "connected",
      owner,
      verifying: true,
      pending: status ?? "menu",
    } satisfies InboxAttachment);
    const auth = await verifyToken(this.env, jwt, { allowGuestUuid: false });
    if (auth.type !== "success" || auth.claims === null) {
      this.closeWith(ws, PartyCloseCode.Unauthorized, "unauthorized");
      return;
    }
    const row = await this.env.DB.prepare(
      `SELECT public_id, deleted_at FROM users WHERE id = ?`,
    )
      .bind(auth.persistentId)
      .first<{ public_id: string; deleted_at: number | null }>();
    if (row === null || row.deleted_at !== null || row.public_id !== owner) {
      this.closeWith(ws, PartyCloseCode.Unauthorized, "unauthorized");
      return;
    }
    const now = ws.deserializeAttachment() as InboxAttachment | null;
    if (now?.state !== "connected" || ws.readyState !== 1) return; // closed meanwhile
    // A round-1 client sends no status: it is on the menu.
    const activity = now.pending ?? "menu";
    ws.serializeAttachment({
      state: "ready",
      publicId: row.public_id,
      userId: auth.persistentId,
      activity,
    } satisfies InboxAttachment);
    if (activity === "menu") await this.flushHeld();
    await this.syncPresence();
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    const att = ws.deserializeAttachment() as InboxAttachment | null;
    ws.serializeAttachment({ state: "closed" } satisfies InboxAttachment);
    if (att?.state === "ready") await this.syncPresence();
    if (this.openSockets().length === 0) this.meter.flushIdle();
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws);
  }

  // --- Presence -----------------------------------------------------------------------------

  /** Recomputes the aggregate status; serialized so D1 sees them in order. */
  private syncPresence(): Promise<void> {
    const next = this.presenceChain.then(() =>
      this.syncPresenceOnce().catch(async (e: unknown) => {
        this.log.warn(`presence sync failed: ${e}`);
        // Nothing was stored: try again even if no tab says anything more
        // (the last one may have closed).
        await this.deferPresence(Date.now() + PRESENCE_RETRY_MS).catch(
          () => {},
        );
      }),
    );
    this.presenceChain = next;
    return next;
  }

  private async syncPresenceOnce(): Promise<void> {
    const ready = this.readyAttachments();
    const status = aggregateStatus(ready.map((r) => r.att.activity));
    const prev = await this.ctx.storage.get<StoredPresence>(PRESENCE_KEY);
    const now = Date.now();
    const changed = (prev?.status ?? "offline") !== status;
    const stale =
      prev !== undefined &&
      status !== "offline" &&
      now - prev.writtenAt >= PRESENCE_RESTAMP_MS;
    if (status !== "offline") {
      await this.ctx.storage.delete(OFFLINE_SINCE_KEY);
    }
    if (!changed && !stale) return;
    const ids = ready[0]?.att ?? prev;
    if (ids === undefined) return; // never signed in here
    const { userId, publicId } = ids;
    let hourStart = prev?.hourStart ?? now;
    let hourWrites = prev?.hourWrites ?? 0;
    if (now - hourStart >= HOUR_MS) {
      hourStart = now;
      hourWrites = 0;
    }
    if (changed && prev !== undefined) {
      let offlineSince = 0;
      if (status === "offline") {
        offlineSince =
          (await this.ctx.storage.get<number>(OFFLINE_SINCE_KEY)) ?? now;
        if (offlineSince === now) {
          await this.ctx.storage.put(OFFLINE_SINCE_KEY, now);
        }
      }
      // Coalesced: the alarm writes whatever the tabs say by then.
      const due = Math.max(
        prev.writtenAt + PRESENCE_MIN_INTERVAL_MS,
        status === "offline" ? offlineSince + PRESENCE_OFFLINE_GRACE_MS : 0,
        hourWrites >= PRESENCE_WRITES_PER_HOUR ? hourStart + HOUR_MS : 0,
      );
      if (due > now) {
        await this.deferPresence(due);
        return;
      }
    }
    const db = this.env.DB;
    if (
      (await d1WriteEstimate(db, now)) >=
      D1_DAILY_WRITE_LIMIT * D1_NONESSENTIAL_WRITE_SHARE
    ) {
      return; // Near the day's D1 quota: presence is the first to go.
    }
    const write =
      status === "offline"
        ? db.prepare(`DELETE FROM presence WHERE user_id = ?`).bind(userId)
        : db
            .prepare(
              `INSERT INTO presence (user_id, status, at) VALUES (?1, ?2, ?3)
               ON CONFLICT (user_id) DO UPDATE SET status = ?2, at = ?3`,
            )
            .bind(userId, status, now);
    // Storage follows D1 only once D1 took the write: after a failed write
    // the old status is still stored, so the next event (or alarm) retries.
    const stored: StoredPresence = {
      status,
      at: changed ? now : (prev?.at ?? now),
      writtenAt: now,
      hourStart,
      hourWrites: hourWrites + 1,
      userId,
      publicId,
    };
    if (!changed) {
      await write.run();
      await this.ctx.storage.put(PRESENCE_KEY, stored);
      return;
    }
    // A change: the write and the online friends in one round trip.
    const [, friends] = await db.batch([
      write,
      db
        .prepare(
          `SELECT u.public_id FROM friendships f
             JOIN presence p ON p.user_id = f.friend_id AND p.at > ?2
             JOIN users u ON u.id = f.friend_id AND u.deleted_at IS NULL
            WHERE f.user_id = ?1`,
        )
        .bind(userId, now - PRESENCE_TTL_MS),
    ]);
    await this.ctx.storage.put(PRESENCE_KEY, stored);
    const targets = (friends.results as { public_id: string }[]).map(
      (r) => r.public_id,
    );
    if (targets.length === 0) return;
    const update: PresenceUpdate = { publicId, status, at: now };
    this.meter.add(targets.length);
    this.ctx.waitUntil(
      Promise.allSettled(
        targets.map((pid) => userInboxStub(this.env, pid).presence(update)),
      ),
    );
  }

  /** Arms the one-shot alarm for a coalesced presence write (an earlier one stays). */
  private async deferPresence(due: number): Promise<void> {
    const cur = await this.ctx.storage.getAlarm();
    if (cur === null || cur > due) await this.ctx.storage.setAlarm(due);
  }

  /** The deferred presence write: whatever the tabs say now. */
  async alarm(): Promise<void> {
    this.meter.add(1);
    await this.syncPresence();
    if (this.openSockets().length === 0) this.meter.flushIdle();
  }

  // --- RPC ------------------------------------------------------------------------------------

  /** Round 1: the invite reached a tab on the menu. */
  async notify(invite: PartyInvite): Promise<boolean> {
    this.meter.add(1);
    return (await this.deliverInvite(invite)) === "sent";
  }

  async deliver(invite: PartyInvite): Promise<InviteDelivery> {
    this.meter.add(1);
    return this.deliverInvite(invite);
  }

  private async deliverInvite(invite: PartyInvite): Promise<InviteDelivery> {
    const now = Date.now();
    const stored = (await this.ctx.storage.get<HeldInvite[]>(HELD_KEY)) ?? [];
    const held = stored.filter((h) => h.expiresAt > now);
    const ready = this.readyAttachments();
    const menu = ready.filter((r) => r.att.activity === "menu");
    if (menu.length > 0) {
      if (held.length !== stored.length) await this.putHeld(held);
      this.showInvite(
        menu.map((r) => r.ws),
        invite,
        now,
      );
      return "sent";
    }
    const kind = ready.length > 0 ? "in_game" : "offline";
    // One per sender (the newest wins), the oldest dropped past the cap.
    const next = held.filter(
      (h) => h.invite.fromPublicId !== invite.fromPublicId,
    );
    next.push({ invite, held: kind, expiresAt: now + INVITE_HOLD_MS });
    await this.putHeld(next.slice(-MAX_HELD_INVITES));
    return kind === "in_game" ? "held_in_game" : "held_offline";
  }

  /** Pushes an invite to the menu tabs, with the per-minute flood and repeat rules. */
  private showInvite(
    sockets: WebSocket[],
    invite: PartyInvite,
    now: number,
  ): void {
    this.delivered = this.delivered.filter((d) => d.at > now - 60_000);
    if (
      this.delivered.some((d) => d.partyId === invite.partyId) ||
      this.delivered.length >= TARGET_INVITES_PER_MINUTE
    ) {
      return; // A repeat, or a flood: not shown again.
    }
    if (this.send(sockets, { type: "invite", invite })) {
      this.delivered.push({ partyId: invite.partyId, at: now });
    }
  }

  /** A tab is (back) on the menu: the held invites go out, then are dropped. */
  private async flushHeld(): Promise<void> {
    const stored = await this.ctx.storage.get<HeldInvite[]>(HELD_KEY);
    if (stored === undefined) return;
    await this.ctx.storage.delete(HELD_KEY);
    const now = Date.now();
    const menu = this.readyAttachments()
      .filter((r) => r.att.activity === "menu")
      .map((r) => r.ws);
    for (const h of stored) {
      if (h.expiresAt <= now) continue;
      this.send(menu, { type: "invite", invite: h.invite, held: h.held });
    }
  }

  private async putHeld(held: HeldInvite[]): Promise<void> {
    if (held.length === 0) await this.ctx.storage.delete(HELD_KEY);
    else await this.ctx.storage.put(HELD_KEY, held);
  }

  async friendEvent(event: FriendEvent): Promise<void> {
    this.meter.add(1);
    this.pushAll({ type: "friend", event });
  }

  async presence(update: PresenceUpdate): Promise<void> {
    this.meter.add(1);
    this.pushAll({ type: "presence", update });
  }

  /** To every ready tab, in a game too (the client queues what it shows). */
  private pushAll(frame: InboxServerFrame): void {
    this.send(
      this.readyAttachments().map((r) => r.ws),
      frame,
    );
  }

  async spend(kind: PartyQuotaKind): Promise<number> {
    this.meter.add(1);
    const { max, windowMs } = QUOTA[kind];
    const now = Date.now();
    const key = `quota:${kind}`;
    const times = ((await this.ctx.storage.get<number[]>(key)) ?? []).filter(
      (t) => t > now - windowMs,
    );
    if (times.length >= max) return Math.max(1, times[0] + windowMs - now);
    times.push(now);
    await this.ctx.storage.put(key, times);
    return 0;
  }

  // --- Sockets --------------------------------------------------------------------------------

  /** True when at least one socket took the frame. */
  private send(sockets: WebSocket[], frame: InboxServerFrame): boolean {
    const msg = JSON.stringify(frame);
    let reached = false;
    for (const ws of sockets) {
      try {
        ws.send(msg);
        reached = true;
      } catch {
        // Closing.
      }
    }
    return reached;
  }

  private readyAttachments(): { ws: WebSocket; att: ReadyAttachment }[] {
    const out: { ws: WebSocket; att: ReadyAttachment }[] = [];
    for (const ws of this.openSockets()) {
      const att = ws.deserializeAttachment() as InboxAttachment | null;
      if (att?.state === "ready") out.push({ ws, att });
    }
    return out;
  }

  private openSockets(): WebSocket[] {
    return this.ctx
      .getWebSockets()
      .filter(
        (ws) =>
          ws.readyState === 1 &&
          (ws.deserializeAttachment() as InboxAttachment | null)?.state !==
            "closed",
      );
  }

  private closeWith(ws: WebSocket, code: number, reason: string): void {
    ws.serializeAttachment({ state: "closed" } satisfies InboxAttachment);
    try {
      ws.close(code, reason);
    } catch {
      // Already closed.
    }
  }
}
