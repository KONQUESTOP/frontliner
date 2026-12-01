import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import type {
  AddFriendBody,
  FriendCandidate,
  FriendErrorCode,
  FriendEvent,
  PresenceUpdate,
} from "@openfront/shared/friends/FriendsSchemas";
import {
  acceptFriend,
  addFriend,
  blockPlayer,
  deleteFriendRequest,
  fetchFriendsOverview,
  nextFriendRequestsSeq,
  publishFriendRequests,
  removeFriend,
} from "../FriendsApi";
import { inboxClient } from "../party/InboxClient";
import {
  PARTY_INVITE_RESULT_EVENT,
  partyClient,
  type PartyInviteResultDetail,
} from "../party/PartyClient";
import { PARTY_CHANGED_EVENT, type PartyView } from "../party/PartyState";
import { lastUserMeResponse } from "../UserMeBroadcast";
import {
  FRIENDS_CHANGED_EVENT,
  type FriendRelation,
  type FriendsSnapshot,
  INBOX_CONNECTED_EVENT,
  INBOX_FRIEND_EVENT,
  INBOX_PRESENCE_EVENT,
} from "./FriendsContract";
import {
  activeInviteMark,
  addFriendLocal,
  addOutgoingLocal,
  applyFriendEvent,
  applyPresence,
  EMPTY_FRIENDS,
  type FriendsReplay,
  type InviteMark,
  inviteMarkFor,
  nextPresenceDue,
  type PendingOffline,
  relationOf,
  removeFriendLocal,
  mergeOverview,
  pendingSince,
  removeRequestLocal,
  schedulePresence,
  takeDuePresence,
  toLegacyRequests,
} from "./FriendsReducer";

// The one friends state of the tab: <friends-panel>, <add-friend-chip>,
// <notification-cards>, the Account Friends tab and the nav bell all read it.
// It fetches /friends/overview on sign-in and again after every inbox
// reconnect (RECONNECT_OVERVIEW_DELAY_MS later: pushes sent while the socket
// was down were dropped); everything else is pushed through the inbox
// (InboxClient.ts). Pushes that arrive while an overview is in flight are
// replayed onto its answer (mergeOverview). There is no polling: the only
// timers are the offline debounce, the expiry of the invite marks and that
// one reconnect delay.
// The logic lives in FriendsReducer.ts; this file wires events to it.

const OVERVIEW_THROTTLE_MS = 15_000;
/**
 * After a reconnect the overview waits this long: the hello is sent at once
 * but the inbox forwards pushes only once it has checked it, so an overview
 * read before that could miss a push sent in between.
 */
const RECONNECT_OVERVIEW_DELAY_MS = 1_500;
/**
 * On sign-in the first overview waits for the inbox's hello (at most this
 * long): pushes reach an account only once its inbox is up, so an overview
 * read before that could miss a request sent in between.
 */
const FIRST_OVERVIEW_WAIT_MS = 2_500;

export type AddResult =
  | { kind: "requested"; name: string }
  | { kind: "accepted"; name: string }
  | { kind: "ambiguous"; name: string; candidates: FriendCandidate[] }
  | { kind: "error"; code: FriendErrorCode | "generic"; name: string };

export type InviteState = "sent" | "waiting" | null;

class FriendsStore {
  private started = false;
  private snap: FriendsSnapshot = EMPTY_FRIENDS;
  private selfId: string | null = null;
  /** Bumped on every account change: late answers for the old one drop. */
  private generation = 0;
  private lastOverviewAt = 0;
  private overviewInFlight: Promise<void> | null = null;
  private pendingOffline: PendingOffline = {};
  private offlineTimer: ReturnType<typeof setTimeout> | null = null;
  private marks = new Map<string, InviteMark>();
  private markTimer: ReturnType<typeof setTimeout> | null = null;
  /** Friends invited from here, oldest first, awaiting their inviteResult. */
  private invitesAwaiting: string[] = [];
  private lastRequestsKey = "";
  private firstOverviewTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  /** The inbox connected at least once for this account: the next is a reconnect. */
  private sawConnect = false;
  /** Pushes applied while the overview is in flight (null when none is). */
  private replay: FriendsReplay[] | null = null;
  /** A reconnect asked for a fresh overview while one was in flight. */
  private refetchAfterFlight = false;

  /** Idempotent: the panel, the chip and the cards each call it. */
  start(): void {
    if (this.started || typeof document === "undefined") return;
    this.started = true;
    inboxClient.start();
    document.addEventListener("userMeResponse", (e) =>
      this.onUserMe((e as CustomEvent<UserMeResponse | false>).detail),
    );
    document.addEventListener(INBOX_FRIEND_EVENT, (e) =>
      this.onFriendEvent((e as CustomEvent<FriendEvent>).detail),
    );
    document.addEventListener(INBOX_PRESENCE_EVENT, (e) =>
      this.onPresence((e as CustomEvent<PresenceUpdate>).detail),
    );
    document.addEventListener(INBOX_CONNECTED_EVENT, () => {
      const reconnect = this.sawConnect;
      this.sawConnect = true;
      if (this.firstOverviewTimer !== null) {
        this.clearFirstOverview();
        void this.refresh();
      } else if (reconnect) {
        // The socket was down: whatever was pushed meanwhile is lost.
        this.scheduleReconnectOverview();
      } else if (Date.now() - this.lastOverviewAt >= OVERVIEW_THROTTLE_MS) {
        void this.refresh();
      }
    });
    document.addEventListener(PARTY_INVITE_RESULT_EVENT, (e) =>
      this.onInviteResult((e as CustomEvent<PartyInviteResultDetail>).detail),
    );
    document.addEventListener(PARTY_CHANGED_EVENT, (e) =>
      this.onParty((e as CustomEvent<PartyView | null>).detail),
    );
    const last = lastUserMeResponse();
    if (last !== null) this.onUserMe(last.response);
  }

  snapshot(): FriendsSnapshot {
    return this.snap;
  }

  /** The signed-in player's publicId, or null. */
  self(): string | null {
    return this.selfId;
  }

  relation(publicId: string): FriendRelation {
    return relationOf(this.snap, publicId, this.selfId);
  }

  inviteState(publicId: string): InviteState {
    return activeInviteMark(this.marks.get(publicId), Date.now())?.kind ?? null;
  }

  // ---- Inputs -------------------------------------------------------------

  private onUserMe(response: UserMeResponse | false): void {
    const id = response === false ? null : response.player.publicId || null;
    if (
      id === this.selfId &&
      (this.snap.loaded ||
        this.overviewInFlight !== null ||
        this.firstOverviewTimer !== null)
    ) {
      return;
    }
    this.selfId = id;
    this.generation++;
    this.lastOverviewAt = 0;
    this.overviewInFlight = null;
    this.replay = null;
    this.refetchAfterFlight = false;
    this.sawConnect = inboxClient.isConnected();
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.pendingOffline = {};
    this.marks.clear();
    this.invitesAwaiting = [];
    if (id === null) {
      this.clearFirstOverview();
      this.set({ ...EMPTY_FRIENDS, loaded: true });
      return;
    }
    this.set(EMPTY_FRIENDS);
    this.clearFirstOverview();
    if (inboxClient.isConnected()) {
      void this.refresh();
      return;
    }
    this.firstOverviewTimer = setTimeout(() => {
      this.firstOverviewTimer = null;
      void this.refresh();
    }, FIRST_OVERVIEW_WAIT_MS);
  }

  private clearFirstOverview(): void {
    if (this.firstOverviewTimer !== null) clearTimeout(this.firstOverviewTimer);
    this.firstOverviewTimer = null;
  }

  private scheduleReconnectOverview(): void {
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.refresh(true);
    }, RECONNECT_OVERVIEW_DELAY_MS);
  }

  /**
   * Refetches the overview (sign-in, inbox reconnect, a failed action).
   * `force`: a request already in flight may predate what is needed, so
   * another one follows it.
   */
  refresh(force = false): Promise<void> {
    if (this.selfId === null) return Promise.resolve();
    if (this.overviewInFlight !== null) {
      if (force) this.refetchAfterFlight = true;
      return this.overviewInFlight;
    }
    const generation = this.generation;
    this.lastOverviewAt = Date.now();
    const parkedBefore = this.pendingOffline;
    this.replay = [];
    const run = (async () => {
      const o = await fetchFriendsOverview();
      if (generation !== this.generation) return;
      const replay = this.replay ?? [];
      this.replay = null;
      if (o === false) {
        // Show the panel (empty) rather than a spinner forever; the next
        // inbox reconnect or action retries.
        if (!this.snap.loaded) this.set({ ...this.snap, loaded: true });
        this.lastOverviewAt = 0;
        return;
      }
      // Offline updates parked before the request are older than this
      // answer; those parked while it was in flight may be newer: kept.
      this.pendingOffline = pendingSince(this.pendingOffline, parkedBefore);
      this.armOfflineTimer();
      this.set(mergeOverview(o, replay));
    })();
    this.overviewInFlight = run;
    void run.finally(() => {
      if (this.overviewInFlight !== run) return;
      this.overviewInFlight = null;
      if (this.refetchAfterFlight && generation === this.generation) {
        this.refetchAfterFlight = false;
        void this.refresh();
      }
    });
    return run;
  }

  private onFriendEvent(ev: FriendEvent): void {
    if (this.selfId === null) return;
    this.replay?.push({ kind: "friend", event: ev });
    this.set(applyFriendEvent(this.snap, ev));
  }

  private onPresence(u: PresenceUpdate): void {
    if (this.selfId === null) return;
    const now = Date.now();
    const r = schedulePresence(this.pendingOffline, u, now);
    this.pendingOffline = r.pending;
    if (r.apply !== null) {
      this.replay?.push({ kind: "presence", update: r.apply });
      this.set(applyPresence(this.snap, r.apply));
    }
    this.armOfflineTimer();
  }

  private armOfflineTimer(): void {
    if (this.offlineTimer !== null) clearTimeout(this.offlineTimer);
    this.offlineTimer = null;
    const due = nextPresenceDue(this.pendingOffline);
    if (due === null) return;
    this.offlineTimer = setTimeout(
      () => {
        this.offlineTimer = null;
        const r = takeDuePresence(this.pendingOffline, Date.now());
        this.pendingOffline = r.pending;
        let s = this.snap;
        for (const u of r.due) s = applyPresence(s, u);
        this.set(s);
        this.armOfflineTimer();
      },
      Math.max(0, due - Date.now()) + 20,
    );
  }

  private onInviteResult(d: PartyInviteResultDetail): void {
    if (this.invitesAwaiting.length === 0) return;
    const name = d.username?.toLowerCase();
    const byName =
      name === undefined
        ? undefined
        : this.snap.friends.find(
            (f) =>
              f.username.toLowerCase() === name &&
              this.invitesAwaiting.includes(f.publicId),
          )?.publicId;
    const publicId = byName ?? this.invitesAwaiting[0];
    this.invitesAwaiting = this.invitesAwaiting.filter((p) => p !== publicId);
    if (d.ok) this.marks.set(publicId, inviteMarkFor(d.delivery, Date.now()));
    else this.marks.delete(publicId);
    this.armMarkTimer();
    this.emit();
  }

  private onParty(view: PartyView | null): void {
    if (view === null) return;
    let changed = false;
    for (const m of view.members) {
      if (this.marks.delete(m.publicId)) changed = true;
    }
    if (changed) {
      this.armMarkTimer();
      this.emit();
    }
  }

  private armMarkTimer(): void {
    if (this.markTimer !== null) clearTimeout(this.markTimer);
    this.markTimer = null;
    const now = Date.now();
    let next: number | null = null;
    for (const [id, m] of this.marks) {
      if (m.until <= now) this.marks.delete(id);
      else if (next === null || m.until < next) next = m.until;
    }
    if (next === null) return;
    this.markTimer = setTimeout(
      () => {
        this.markTimer = null;
        this.armMarkTimer();
        this.emit();
      },
      next - now + 20,
    );
  }

  // ---- Actions ------------------------------------------------------------

  /** Add by name, or by publicId (a chip, an ambiguous pick). */
  async add(target: string | { publicId: string; username?: string }) {
    const body: AddFriendBody =
      typeof target === "string"
        ? { username: target.trim() }
        : { publicId: target.publicId };
    const name =
      typeof target === "string" ? target.trim() : (target.username ?? "");
    const generation = this.generation;
    const r = await addFriend(body);
    if (generation !== this.generation) {
      return { kind: "error", code: "generic", name } satisfies AddResult;
    }
    if ("error" in r) {
      const code = r.error === "request_failed" ? "generic" : r.error;
      if (code === "already_friends" || code === "already_requested") {
        void this.refresh();
      }
      return { kind: "error", code, name } satisfies AddResult;
    }
    switch (r.status) {
      case "requested":
        this.set(addOutgoingLocal(this.snap, r.to));
        return { kind: "requested", name: r.to.username } satisfies AddResult;
      case "accepted":
        this.set(addFriendLocal(this.snap, r.friend));
        return {
          kind: "accepted",
          name: r.friend.username,
        } satisfies AddResult;
      case "ambiguous":
        return {
          kind: "ambiguous",
          name,
          candidates: r.candidates,
        } satisfies AddResult;
    }
  }

  async accept(publicId: string): Promise<boolean> {
    const generation = this.generation;
    const r = await acceptFriend(publicId);
    if (generation !== this.generation) return false;
    if ("error" in r) {
      void this.refresh();
      return false;
    }
    this.set(addFriendLocal(this.snap, r.friend));
    return true;
  }

  /** Declines an incoming request or withdraws an outgoing one. */
  async decline(publicId: string): Promise<boolean> {
    const generation = this.generation;
    const r = await deleteFriendRequest(publicId);
    if (generation !== this.generation) return false;
    // 404: already gone on the server; drop it here too.
    if (r !== true && r !== "not_found") return false;
    this.set(removeRequestLocal(this.snap, publicId));
    return true;
  }

  withdraw(publicId: string): Promise<boolean> {
    return this.decline(publicId);
  }

  async remove(publicId: string): Promise<boolean> {
    const generation = this.generation;
    const r = await removeFriend(publicId);
    if (generation !== this.generation) return false;
    if (r !== true && r !== "not_found") return false;
    this.marks.delete(publicId);
    this.set(removeFriendLocal(this.snap, publicId));
    return true;
  }

  /** Blocks a friend or a requester: gone from every list here. */
  async block(publicId: string): Promise<boolean> {
    const generation = this.generation;
    const r = await blockPlayer(publicId);
    if (generation !== this.generation) return false;
    if (r !== true && r !== "not_found") return false;
    this.marks.delete(publicId);
    this.set(
      removeRequestLocal(removeFriendLocal(this.snap, publicId), publicId),
    );
    return true;
  }

  /** One click: invites now, or creates the party and invites on its first state. */
  inviteToParty(publicId: string): boolean {
    const ok = partyClient.inviteFriend(publicId);
    if (ok && !this.invitesAwaiting.includes(publicId)) {
      this.invitesAwaiting.push(publicId);
    }
    return ok;
  }

  // ---- Output -------------------------------------------------------------

  private set(next: FriendsSnapshot): void {
    if (next === this.snap) return;
    this.snap = next;
    this.publishRequests();
    this.emit();
  }

  private emit(): void {
    document.dispatchEvent(
      new CustomEvent<FriendsSnapshot>(FRIENDS_CHANGED_EVENT, {
        detail: this.snap,
      }),
    );
  }

  /** Keeps the nav bell (and the legacy listeners) on the same requests. */
  private publishRequests(): void {
    if (!this.snap.loaded) return;
    const legacy = toLegacyRequests(this.snap);
    const key = `${this.selfId}|${legacy.incoming.map((r) => r.publicId).join(",")}|${legacy.outgoing.map((r) => r.publicId).join(",")}`;
    if (key === this.lastRequestsKey) return;
    this.lastRequestsKey = key;
    publishFriendRequests(legacy, nextFriendRequestsSeq());
  }

  /** The bell's view of the current requests (late subscribers). */
  legacyRequests() {
    return toLegacyRequests(this.snap);
  }
}

export const friendsStore = new FriendsStore();
