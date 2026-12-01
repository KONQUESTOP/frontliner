import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import {
  newPartyId,
  PARTY_PING,
  PARTY_PONG,
  PARTY_SESSION_KEY,
  PartyCloseCode,
  PartyIdSchema,
  PartyServerFrameSchema,
  type InviteDelivery,
  type PartyClientFrame,
  type PartyInviteReason,
  type PartyServerFrame,
  type PartyTarget,
} from "@openfront/shared/party/PartySchemas";
import { userAuth } from "../Auth";
import { ClientEnv } from "../ClientEnv";
import { showInGameConfirm } from "../InGameModal";
import { LAND_CHANGED_EVENT, readLandChoice } from "../inventory/Loadout";
import { equippedSkinId } from "../inventory/OwnedSkins";
import { lastUserMeResponse } from "../UserMeBroadcast";
import type { UsernameInput } from "../UsernameInput";
import { PATTERN_KEY, USER_SETTINGS_CHANGED_EVENT } from "../UserSettings";
import { showToast, translateText } from "../Utils";
import {
  partyState,
  partyStatus,
  setPartyState,
  setPartyStatus,
  toPartyView,
} from "./PartyState";

// The socket to the player's PartyRoom (edge /papi/party/:id/ws). A party of
// 1 has no socket: one opens when the player presses "Invite friends"
// (create), follows an invite link or accepts an invite (join), or reloads a
// tab that was in a party (sessionStorage, join). Hibernation-friendly: the
// keepalive is the DO's "ping"/"pong" auto-response.
//
// Out (document CustomEvents): `party-changed` (PartyState.ts), `party-go`
// {goId, target}, `party-cancel` {by}, and `party-invite-result` (the panel's
// feedback line). In: `party-unqueue` (the matchmaking modal closed by the
// user), the equipped skin changing and `party-land-changed` (the land you
// stand on, inventory/Loadout.ts), both sent as a debounced profile frame.

export const PARTY_GO_EVENT = "party-go";
export const PARTY_CANCEL_EVENT = "party-cancel";
export const PARTY_UNQUEUE_EVENT = "party-unqueue";
export const PARTY_INVITE_RESULT_EVENT = "party-invite-result";

export interface PartyGoDetail {
  goId: string;
  target: PartyTarget;
}
export interface PartyCancelDetail {
  by: string;
}
export interface PartyInviteResultDetail {
  ok: boolean;
  username?: string;
  reason?: PartyInviteReason;
  /** ok:true only: shown now, or held until they are back on the menu. */
  delivery?: InviteDelivery;
  candidates?: { publicId: string; username: string }[];
}

const BACKOFF_MS = [1_000, 2_000, 5_000, 10_000, 30_000];
const PING_MS = 25_000;
const PROFILE_DEBOUNCE_MS = 300;

function readSession(): string | null {
  try {
    const id = sessionStorage.getItem(PARTY_SESSION_KEY);
    return id !== null && PartyIdSchema.safeParse(id).success ? id : null;
  } catch {
    return null;
  }
}

function writeSession(id: string | null): void {
  try {
    if (id === null) sessionStorage.removeItem(PARTY_SESSION_KEY);
    else sessionStorage.setItem(PARTY_SESSION_KEY, id);
  } catch {
    // Private mode without storage: the party just doesn't survive reloads.
  }
}

function signedInPublicId(response: UserMeResponse | false): string | null {
  if (response === false) return null;
  const id = response.player.publicId;
  return id ? id : null;
}

/** The name the player shows: the name box, else the account, else stored. */
export function localPartyName(): string {
  const input = document.querySelector<UsernameInput>("username-input");
  let name: string | undefined;
  try {
    name = input?.getUsername?.()?.trim();
  } catch {
    name = undefined;
  }
  if (!name) {
    const me = lastUserMeResponse()?.response;
    name = me ? (me.player.username ?? undefined)?.trim() : undefined;
  }
  if (!name) {
    try {
      name = localStorage.getItem("username")?.trim() ?? undefined;
    } catch {
      name = undefined;
    }
  }
  return (name ?? "").slice(0, 40);
}

function gitCommit(): string | undefined {
  try {
    const c = ClientEnv.gitCommit();
    return c ? c.slice(0, 64) : undefined;
  } catch {
    return undefined;
  }
}

class PartyClient {
  private socket: WebSocket | null = null;
  private partyId: string | null = null;
  private intent: "create" | "join" = "join";
  private attempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private profileTimer: ReturnType<typeof setTimeout> | null = null;
  private started = false;
  private publicId: string | null = null;
  /** Shown once per drop, not once per retry. */
  private lostToastShown = false;
  /** Set by join(): toast "You joined X's party" on the first state. */
  private announceJoin = false;
  private lastGoId: string | null = null;
  /** inviteFriend() before the party was open: sent on the first state. */
  private pendingInvites: string[] = [];

  /** Idempotent: wires the listeners and resumes a stored party. */
  start(): void {
    if (this.started || typeof document === "undefined") return;
    this.started = true;
    document.addEventListener("userMeResponse", (e) =>
      this.onUserMe((e as CustomEvent<UserMeResponse | false>).detail),
    );
    window.addEventListener(
      `${USER_SETTINGS_CHANGED_EVENT}:${PATTERN_KEY}`,
      () => this.queueProfile(),
    );
    window.addEventListener(LAND_CHANGED_EVENT, () => this.queueProfile());
    document.addEventListener(PARTY_UNQUEUE_EVENT, () => {
      if (partyState() !== null) this.send({ type: "cancel" });
    });
    const last = lastUserMeResponse();
    if (last !== null) this.onUserMe(last.response);
  }

  private onUserMe(response: UserMeResponse | false): void {
    const id = signedInPublicId(response);
    if (id === this.publicId) return;
    const switched = this.publicId !== null;
    this.publicId = id;
    if (id === null || switched) {
      // Signed out, or another account: drop this tab's party locally. The
      // server prunes the old member after the offline grace.
      this.teardown();
      setPartyState(null);
      if (id === null) writeSession(null);
    }
    if (id !== null && this.partyId === null) {
      const stored = readSession();
      if (stored !== null) this.open(stored, "join", this.announceJoin);
    }
  }

  signedIn(): boolean {
    return this.publicId !== null;
  }

  /** "Invite friends": makes a new party with this player as leader. */
  create(): void {
    if (!this.signedIn() || this.partyId !== null) return;
    this.open(newPartyId(), "create", false);
  }

  /**
   * Joins a party (invite link or accepted invite). Asks first when the
   * player is already in another party of 2 or more.
   */
  async join(partyId: string): Promise<boolean> {
    if (!PartyIdSchema.safeParse(partyId).success) return false;
    if (!this.signedIn()) {
      // Park the id where onUserMe resumes from: auth may not have resolved
      // yet (an invite link on page load), and a guest who signs in from
      // here (the sign-in round trip keeps this tab's sessionStorage) still
      // lands in the party they were invited to.
      writeSession(partyId);
      this.announceJoin = true;
      if (lastUserMeResponse() === null) return true;
      showToast(translateText("party.sign_in_required"), "red");
      return false;
    }
    if (this.partyId === partyId) return true;
    const cur = partyState();
    if (cur !== null && cur.size >= 2) {
      const ok = await showInGameConfirm(translateText("party.leave_confirm"));
      if (!ok) return false;
    }
    if (this.partyId !== null) this.leave();
    this.open(partyId, "join", true);
    return true;
  }

  /** The current party's id, while connected or connecting. */
  currentId(): string | null {
    return this.partyId;
  }

  inviteLink(): string | null {
    return this.partyId === null
      ? null
      : `${location.origin}/?party=${this.partyId}`;
  }

  leave(): void {
    this.pendingInvites = [];
    this.send({ type: "leave" });
    this.teardown();
    writeSession(null);
    setPartyState(null);
  }

  setReady(ready: boolean): void {
    this.send({ type: "ready", ready });
  }
  invite(target: { username: string } | { publicId: string }): void {
    this.send({ type: "invite", ...target });
  }
  /**
   * One click "Invite to party" (friends panel, round 2): invites now when in
   * a party; otherwise creates the party and sends the invite as soon as the
   * room answers with its first state. False when signed out.
   */
  inviteFriend(publicId: string): boolean {
    if (!this.signedIn()) return false;
    if (this.partyId !== null && partyStatus() === "open") {
      this.invite({ publicId });
      return true;
    }
    if (!this.pendingInvites.includes(publicId)) {
      this.pendingInvites.push(publicId);
    }
    if (this.partyId === null) this.create();
    return true;
  }
  kick(publicId: string): void {
    this.send({ type: "kick", publicId });
  }
  promote(publicId: string): void {
    this.send({ type: "promote", publicId });
  }
  go(target: PartyTarget): void {
    this.send({ type: "go", target });
  }
  cancel(): void {
    this.send({ type: "cancel" });
  }
  /** Sends the current name, equipped skin and land (debounced). */
  queueProfile(): void {
    if (this.partyId === null) return;
    if (this.profileTimer !== null) clearTimeout(this.profileTimer);
    this.profileTimer = setTimeout(() => {
      this.profileTimer = null;
      this.send({
        type: "profile",
        username: localPartyName() || undefined,
        skin: equippedSkinId(),
        land: readLandChoice(),
      });
    }, PROFILE_DEBOUNCE_MS);
  }

  private send(frame: PartyClientFrame): boolean {
    const s = this.socket;
    if (s === null || s.readyState !== WebSocket.OPEN) return false;
    if (partyStatus() !== "open" && frame.type !== "hello") return false;
    s.send(JSON.stringify(frame));
    return true;
  }

  private open(
    partyId: string,
    intent: "create" | "join",
    announce: boolean,
  ): void {
    this.teardown();
    this.partyId = partyId;
    this.intent = intent;
    this.announceJoin = announce;
    this.attempt = 0;
    this.lostToastShown = false;
    writeSession(partyId);
    setPartyStatus("connecting");
    this.connect();
  }

  private connect(): void {
    const partyId = this.partyId;
    if (partyId === null) return;
    let socket: WebSocket;
    try {
      socket = new WebSocket(`${ClientEnv.jwtIssuer()}/party/${partyId}/ws`);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;
    socket.onopen = async () => {
      const auth = await userAuth();
      if (this.socket !== socket || socket.readyState !== WebSocket.OPEN) {
        return;
      }
      if (auth === false) {
        socket.close();
        return;
      }
      socket.send(
        JSON.stringify({
          type: "hello",
          jwt: auth.jwt,
          intent: this.intent,
          username: localPartyName(),
          skin: equippedSkinId(),
          land: readLandChoice(),
          gitCommit: gitCommit(),
        } satisfies PartyClientFrame),
      );
      this.startPing(socket);
    };
    socket.onmessage = (ev) => {
      if (this.socket !== socket) return;
      if (typeof ev.data !== "string" || ev.data === PARTY_PONG) return;
      let raw: unknown;
      try {
        raw = JSON.parse(ev.data);
      } catch {
        return;
      }
      const parsed = PartyServerFrameSchema.safeParse(raw);
      if (!parsed.success) return;
      this.onFrame(parsed.data);
    };
    socket.onclose = (ev) => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.stopPing();
      this.onClose(ev.code);
    };
    socket.onerror = () => {
      // onclose follows and decides.
    };
  }

  private onFrame(frame: PartyServerFrame): void {
    switch (frame.type) {
      case "state": {
        const wasCreate = this.intent === "create";
        // From now on a reconnect rejoins, it never creates.
        this.intent = "join";
        this.attempt = 0;
        this.lostToastShown = false;
        const view = toPartyView(frame.partyId, frame.you, frame.members);
        setPartyState(view, "open");
        if (this.pendingInvites.length > 0) {
          const queued = this.pendingInvites;
          this.pendingInvites = [];
          for (const publicId of queued) this.invite({ publicId });
        }
        if (this.announceJoin && !wasCreate) {
          this.announceJoin = false;
          const leader = frame.members.find((m) => m.leader);
          if (leader && leader.publicId !== frame.you) {
            showToast(
              translateText("party.joined", { name: leader.username }),
              "green",
            );
          }
        }
        return;
      }
      case "go": {
        if (frame.goId === this.lastGoId) return;
        this.lastGoId = frame.goId;
        if (document.body.classList.contains("in-game")) return;
        document.dispatchEvent(
          new CustomEvent<PartyGoDetail>(PARTY_GO_EVENT, {
            detail: { goId: frame.goId, target: frame.target },
          }),
        );
        return;
      }
      case "cancel":
        document.dispatchEvent(
          new CustomEvent<PartyCancelDetail>(PARTY_CANCEL_EVENT, {
            detail: { by: frame.by },
          }),
        );
        return;
      case "inviteResult": {
        const detail: PartyInviteResultDetail = {
          ok: frame.ok,
          username: frame.username,
          reason: frame.reason,
          delivery: frame.delivery,
          candidates: frame.candidates,
        };
        document.dispatchEvent(
          new CustomEvent<PartyInviteResultDetail>(PARTY_INVITE_RESULT_EVENT, {
            detail,
          }),
        );
        return;
      }
      case "error":
        showToast(translateText(`party.err_${frame.code}`), "red");
        return;
    }
  }

  private onClose(code: number): void {
    const end = (key: string | null, color: "red" | "green" = "red") => {
      this.pendingInvites = [];
      this.teardown();
      writeSession(null);
      setPartyState(null);
      if (key !== null) showToast(translateText(key), color);
    };
    switch (code) {
      case PartyCloseCode.Left:
        return end(null);
      case PartyCloseCode.Kicked:
        return end("party.kicked");
      case PartyCloseCode.NotFound:
        return end("party.not_found");
      case PartyCloseCode.Full:
        return end("party.full");
      case PartyCloseCode.VersionMismatch:
        return end("party.version_mismatch");
      case PartyCloseCode.Unauthorized:
        return end("party.sign_in_required");
      case PartyCloseCode.BadRequest:
        return end("party.err_generic");
      case PartyCloseCode.RateLimited:
        // Creating a party is capped per account: retrying would only be
        // refused again. A member's frame flood just reconnects.
        if (this.intent === "create") return end("party.err_rate_limited");
        this.scheduleReconnect();
        return;
      case PartyCloseCode.Replaced:
        // Another tab of this account took the seat: this one steps back
        // quietly, and keeps no claim on the party.
        this.teardown();
        writeSession(null);
        setPartyState(null);
        return;
      default:
        this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.partyId === null) return;
    if (partyState() !== null) {
      setPartyStatus("reconnecting");
      if (!this.lostToastShown) {
        this.lostToastShown = true;
        showToast(translateText("party.connection_lost"), "red");
      }
    }
    const delay = BACKOFF_MS[Math.min(this.attempt, BACKOFF_MS.length - 1)];
    this.attempt++;
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private startPing(socket: WebSocket): void {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      if (socket.readyState === WebSocket.OPEN) socket.send(PARTY_PING);
    }, PING_MS);
  }

  private stopPing(): void {
    if (this.pingTimer !== null) clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  /** Closes the socket and timers, keeping nothing. */
  private teardown(): void {
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (this.profileTimer !== null) clearTimeout(this.profileTimer);
    this.profileTimer = null;
    this.stopPing();
    const s = this.socket;
    this.socket = null;
    this.partyId = null;
    if (s !== null) {
      s.onopen = null;
      s.onmessage = null;
      s.onclose = null;
      s.onerror = null;
      if (
        s.readyState === WebSocket.OPEN ||
        s.readyState === WebSocket.CONNECTING
      ) {
        s.close(1000);
      }
    }
  }
}

export const partyClient = new PartyClient();

/**
 * The party this tab was in before a reload, still to be rejoined (or the
 * current one). Its size is unknown until the room answers, so callers that
 * run early (the requeue URL) treat it as a party.
 */
export function storedPartyId(): string | null {
  return readSession();
}

/** Invite links: `${origin}/?party=<id>`. Main calls this from handleUrl. */
export function joinPartyFromLink(partyId: string): Promise<boolean> {
  partyClient.start();
  return partyClient.join(partyId);
}
