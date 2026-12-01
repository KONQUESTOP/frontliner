import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import {
  type ClientActivity,
  type FriendEvent,
  PRESENCE_HEARTBEAT_MS,
  type PresenceUpdate,
} from "@openfront/shared/friends/FriendsSchemas";
import {
  type InboxClientMessage,
  InboxServerFrameSchema,
  PARTY_PING,
  PARTY_PONG,
  PartyCloseCode,
} from "@openfront/shared/party/PartySchemas";
import { userAuth } from "../Auth";
import { ClientEnv } from "../ClientEnv";
import {
  INBOX_CONNECTED_EVENT,
  INBOX_FRIEND_EVENT,
  INBOX_PRESENCE_EVENT,
  type PartyInviteDetail,
} from "../friends/FriendsContract";
import { lastUserMeResponse } from "../UserMeBroadcast";

// The player's inbox (edge /papi/inbox/:publicId/ws): open while signed in,
// on the menu AND in a game, because the inbox is the authority on presence
// (online / in game / offline) and holds party invites until the player is
// back on the menu. The hello says which this tab is on, a `status` frame
// reports every switch (body.in-game) and is re-sent every
// PRESENCE_HEARTBEAT_MS to keep the D1 presence row fresh.
//
// It stays open while the tab is hidden: the socket hibernates on the edge
// and its "ping" is an auto-response, so an idle inbox costs nothing, whereas
// closing and reopening it would cost a Worker request, a DO request, a token
// check and a D1 read each time.
//
// Out (document events, FriendsContract.ts): `party-invite`
// (PartyInviteDetail), INBOX_FRIEND_EVENT, INBOX_PRESENCE_EVENT, and
// INBOX_CONNECTED_EVENT after each hello.

export const PARTY_INVITE_EVENT = "party-invite";

const BACKOFF_MS = [1_000, 2_000, 5_000, 10_000, 30_000];
const PING_MS = 25_000;
/**
 * A switch back to the menu is reported after this pause. Leaving a game by
 * navigating (exitGame, a reload) clears body.in-game in `beforeunload`:
 * reported at once, the inbox would flush its held invites into the page
 * that is going away, and they would be lost. The pause lets the unload win;
 * the next page's hello reports the menu instead.
 */
const MENU_REPORT_DELAY_MS = 600;
/** A `beforeunload` that did not unload (the leave prompt was cancelled). */
const UNLOAD_CANCELLED_MS = 3_000;

function activity(): ClientActivity {
  return document.body.classList.contains("in-game") ? "game" : "menu";
}

class InboxClient {
  private socket: WebSocket | null = null;
  private publicId: string | null = null;
  private started = false;
  private attempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  /** The activity last told to the inbox on this socket (null before hello). */
  private sentActivity: ClientActivity | null = null;
  /** Refused (4401) for this account: wait for the next userMe. */
  private refused = false;
  /** The page is unloading: report nothing more (see MENU_REPORT_DELAY_MS). */
  private unloading = false;
  private menuTimer: ReturnType<typeof setTimeout> | null = null;

  start(): void {
    if (this.started || typeof document === "undefined") return;
    this.started = true;
    document.addEventListener("userMeResponse", (e) =>
      this.onUserMe((e as CustomEvent<UserMeResponse | false>).detail),
    );
    new MutationObserver(() => this.onActivityChange()).observe(document.body, {
      attributes: true,
      attributeFilter: ["class"],
    });
    // Capture: at the window it runs before Main's beforeunload listener,
    // which is what clears body.in-game.
    window.addEventListener(
      "beforeunload",
      () => {
        this.unloading = true;
        setTimeout(() => {
          this.unloading = false;
          this.onActivityChange();
        }, UNLOAD_CANCELLED_MS);
      },
      { capture: true },
    );
    window.addEventListener("pagehide", () => {
      this.unloading = true;
    });
    // Back from the bfcache: the page lives on.
    window.addEventListener("pageshow", (e) => {
      if (!e.persisted) return;
      this.unloading = false;
      this.onActivityChange();
    });
    const last = lastUserMeResponse();
    if (last !== null) this.onUserMe(last.response);
  }

  /** True once this account's hello went out on the open socket. */
  isConnected(): boolean {
    return this.sentActivity !== null;
  }

  private onUserMe(response: UserMeResponse | false): void {
    const id = response === false ? null : response.player.publicId || null;
    if (id !== this.publicId) {
      this.close();
      this.publicId = id;
      this.attempt = 0;
    }
    this.refused = false;
    this.sync();
  }

  private wanted(): boolean {
    return this.publicId !== null && !this.refused;
  }

  private sync(): void {
    if (this.wanted()) {
      if (this.socket === null && this.reconnectTimer === null) this.connect();
    } else {
      this.close();
    }
  }

  private send(frame: InboxClientMessage): boolean {
    const s = this.socket;
    if (s === null || s.readyState !== WebSocket.OPEN) return false;
    s.send(JSON.stringify(frame));
    return true;
  }

  /** body.in-game changed: a game is reported at once, the menu a moment later. */
  private onActivityChange(): void {
    if (this.menuTimer !== null) clearTimeout(this.menuTimer);
    this.menuTimer = null;
    if (activity() === "game") {
      this.sendStatus(false);
      return;
    }
    this.menuTimer = setTimeout(() => {
      this.menuTimer = null;
      this.sendStatus(false);
    }, MENU_REPORT_DELAY_MS);
  }

  /** Tells the inbox this tab's activity: on a switch, or always (heartbeat). */
  private sendStatus(always: boolean): void {
    if (this.sentActivity === null || this.unloading) return;
    const now = activity();
    if (!always && now === this.sentActivity) return;
    if (this.send({ type: "status", status: now })) this.sentActivity = now;
  }

  private connect(): void {
    const publicId = this.publicId;
    if (publicId === null) return;
    let socket: WebSocket;
    try {
      socket = new WebSocket(
        `${ClientEnv.jwtIssuer()}/inbox/${encodeURIComponent(publicId)}/ws`,
      );
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;
    this.sentActivity = null;
    socket.onopen = async () => {
      const auth = await userAuth();
      if (this.socket !== socket || socket.readyState !== WebSocket.OPEN) {
        return;
      }
      if (auth === false) {
        this.refused = true;
        this.close();
        return;
      }
      const status = activity();
      this.send({ type: "hello", jwt: auth.jwt, status });
      this.sentActivity = status;
      this.attempt = 0;
      this.pingTimer = setInterval(() => {
        if (socket.readyState === WebSocket.OPEN) socket.send(PARTY_PING);
      }, PING_MS);
      this.heartbeatTimer = setInterval(
        () => this.sendStatus(true),
        PRESENCE_HEARTBEAT_MS,
      );
      document.dispatchEvent(
        new CustomEvent<{ publicId: string }>(INBOX_CONNECTED_EVENT, {
          detail: { publicId },
        }),
      );
    };
    socket.onmessage = (ev) => {
      if (typeof ev.data !== "string" || ev.data === PARTY_PONG) return;
      let raw: unknown;
      try {
        raw = JSON.parse(ev.data);
      } catch {
        return;
      }
      const parsed = InboxServerFrameSchema.safeParse(raw);
      if (!parsed.success) return;
      const frame = parsed.data;
      switch (frame.type) {
        case "invite": {
          const detail: PartyInviteDetail = { ...frame.invite };
          if (frame.held !== undefined) detail.held = frame.held;
          document.dispatchEvent(
            new CustomEvent<PartyInviteDetail>(PARTY_INVITE_EVENT, { detail }),
          );
          return;
        }
        case "friend":
          document.dispatchEvent(
            new CustomEvent<FriendEvent>(INBOX_FRIEND_EVENT, {
              detail: frame.event,
            }),
          );
          return;
        case "presence":
          document.dispatchEvent(
            new CustomEvent<PresenceUpdate>(INBOX_PRESENCE_EVENT, {
              detail: frame.update,
            }),
          );
          return;
      }
    };
    socket.onclose = (ev) => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.sentActivity = null;
      this.clearTimers();
      if (ev.code === PartyCloseCode.Unauthorized) {
        this.refused = true;
        return;
      }
      if (ev.code === PartyCloseCode.Replaced) return;
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    if (!this.wanted()) return;
    const delay = BACKOFF_MS[Math.min(this.attempt, BACKOFF_MS.length - 1)];
    this.attempt++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.wanted() && this.socket === null) this.connect();
    }, delay);
  }

  private clearTimers(): void {
    if (this.pingTimer !== null) clearInterval(this.pingTimer);
    this.pingTimer = null;
    if (this.heartbeatTimer !== null) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  private close(): void {
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.clearTimers();
    this.sentActivity = null;
    const s = this.socket;
    this.socket = null;
    if (s !== null) {
      s.onopen = null;
      s.onmessage = null;
      s.onclose = null;
      if (
        s.readyState === WebSocket.OPEN ||
        s.readyState === WebSocket.CONNECTING
      ) {
        s.close(1000);
      }
    }
  }
}

export const inboxClient = new InboxClient();
