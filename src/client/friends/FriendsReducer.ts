import type { FriendEntry } from "@openfront/shared/ApiSchemas";
import {
  type FriendEvent,
  type FriendRequestView,
  type FriendsOverviewResponse,
  type FriendView,
  PRESENCE_OFFLINE_DEBOUNCE_MS,
  type PresenceUpdate,
  sortFriends,
} from "@openfront/shared/friends/FriendsSchemas";
import type { InviteDelivery } from "@openfront/shared/party/PartySchemas";
import type { FriendRelation, FriendsSnapshot } from "./FriendsContract";

// The friends state as pure functions of (state, input, now): FriendsStore.ts
// holds the one instance and the timers, everything it decides is here so
// edge/test/node/friendsReducer.test.ts can check it without a DOM.

export const EMPTY_FRIENDS: FriendsSnapshot = {
  loaded: false,
  friends: [],
  incoming: [],
  outgoing: [],
};

/** "Invited" shows this long after an invite that was shown at once. */
export const INVITE_SENT_MARK_MS = 10_000;
/** "Invite waiting" shows at most this long (the inbox holds it 10 min). */
export const INVITE_WAITING_MARK_MS = 600_000;

function newestFirst(list: FriendRequestView[]): FriendRequestView[] {
  return [...list].sort((a, b) => b.at - a.at);
}

function without<T extends { publicId: string }>(
  list: readonly T[],
  publicId: string,
): T[] {
  return list.filter((e) => e.publicId !== publicId);
}

/** A fresh overview from the server replaces everything. */
export function fromOverview(o: FriendsOverviewResponse): FriendsSnapshot {
  return {
    loaded: true,
    friends: sortFriends(o.friends),
    incoming: newestFirst(o.incoming),
    outgoing: newestFirst(o.outgoing),
  };
}

/** A push applied while an overview request was in flight. */
export type FriendsReplay =
  | { kind: "friend"; event: FriendEvent }
  | { kind: "presence"; update: PresenceUpdate };

/**
 * An overview answer, plus the pushes applied while it was in flight: the
 * server may have read D1 before them, and replacing the snapshot would undo
 * them. Friend events are idempotent; presence keeps its `at` guard, so a
 * push older than what the overview read is dropped.
 */
export function mergeOverview(
  o: FriendsOverviewResponse,
  replay: readonly FriendsReplay[],
): FriendsSnapshot {
  let s = fromOverview(o);
  for (const r of replay) {
    s =
      r.kind === "friend"
        ? applyFriendEvent(s, r.event)
        : applyPresence(s, r.update);
  }
  return s;
}

/** Drops the parked offline updates that were already parked in `before`. */
export function pendingSince(
  pending: PendingOffline,
  before: PendingOffline,
): PendingOffline {
  const rest: Record<string, { update: PresenceUpdate; dueAt: number }> = {};
  for (const [id, p] of Object.entries(pending)) {
    if (before[id] !== p) rest[id] = p;
  }
  return rest;
}

/** One pushed friend event (someone else acted on a relation with you). */
export function applyFriendEvent(
  s: FriendsSnapshot,
  ev: FriendEvent,
): FriendsSnapshot {
  switch (ev.kind) {
    case "request":
      if (s.friends.some((f) => f.publicId === ev.from.publicId)) return s;
      return {
        ...s,
        incoming: newestFirst([
          ...without(s.incoming, ev.from.publicId),
          ev.from,
        ]),
        outgoing: without(s.outgoing, ev.from.publicId),
      };
    case "accepted":
      return {
        ...s,
        friends: sortFriends([
          ...without(s.friends, ev.friend.publicId),
          ev.friend,
        ]),
        incoming: without(s.incoming, ev.friend.publicId),
        outgoing: without(s.outgoing, ev.friend.publicId),
      };
    case "request_removed":
      return {
        ...s,
        incoming: without(s.incoming, ev.publicId),
        outgoing: without(s.outgoing, ev.publicId),
      };
    case "removed":
      return { ...s, friends: without(s.friends, ev.publicId) };
  }
}

/**
 * A friend's presence changed. Updates older than what is shown are dropped
 * (pushes and the overview can cross); unknown publicIds are ignored.
 */
export function applyPresence(
  s: FriendsSnapshot,
  u: PresenceUpdate,
): FriendsSnapshot {
  const cur = s.friends.find((f) => f.publicId === u.publicId);
  if (cur === undefined) return s;
  if (cur.presenceAt !== null && u.at < cur.presenceAt) return s;
  if (cur.presence === u.status && cur.presenceAt === u.at) return s;
  const next: FriendView = { ...cur, presence: u.status, presenceAt: u.at };
  return {
    ...s,
    friends: sortFriends([...without(s.friends, u.publicId), next]),
  };
}

/** Your own action's result (add / accept answered by the server). */
export function addFriendLocal(
  s: FriendsSnapshot,
  friend: FriendView,
): FriendsSnapshot {
  return applyFriendEvent(s, { kind: "accepted", friend });
}

export function addOutgoingLocal(
  s: FriendsSnapshot,
  to: FriendRequestView,
): FriendsSnapshot {
  if (s.friends.some((f) => f.publicId === to.publicId)) return s;
  return {
    ...s,
    outgoing: newestFirst([...without(s.outgoing, to.publicId), to]),
  };
}

export function removeRequestLocal(
  s: FriendsSnapshot,
  publicId: string,
): FriendsSnapshot {
  return applyFriendEvent(s, { kind: "request_removed", publicId });
}

export function removeFriendLocal(
  s: FriendsSnapshot,
  publicId: string,
): FriendsSnapshot {
  return applyFriendEvent(s, { kind: "removed", publicId });
}

/** What <add-friend-chip> shows for a player. */
export function relationOf(
  s: FriendsSnapshot,
  publicId: string,
  selfId: string | null,
): FriendRelation {
  if (selfId === null || !s.loaded) return "unknown";
  if (publicId === selfId) return "self";
  if (s.friends.some((f) => f.publicId === publicId)) return "friend";
  if (s.outgoing.some((r) => r.publicId === publicId)) return "outgoing";
  if (s.incoming.some((r) => r.publicId === publicId)) return "incoming";
  return "none";
}

/** Friends you can reach now (on the menu or in a game). */
export function onlineCount(s: FriendsSnapshot): number {
  return s.friends.filter((f) => f.presence !== "offline").length;
}

/** The requests in the legacy shape the nav bell and FriendsList read. */
export function toLegacyRequests(s: FriendsSnapshot): {
  incoming: FriendEntry[];
  outgoing: FriendEntry[];
} {
  const entry = (r: FriendRequestView): FriendEntry => ({
    publicId: r.publicId,
    username: r.username,
    createdAt: new Date(r.at).toISOString(),
  });
  return {
    incoming: s.incoming.map(entry),
    outgoing: s.outgoing.map(entry),
  };
}

// ---- Offline debounce ----------------------------------------------------
// A reload closes the inbox and reopens it a second later: the friend would
// blink offline. An "offline" update is parked for
// PRESENCE_OFFLINE_DEBOUNCE_MS and dropped if any newer update for that
// friend arrives first.

export type PendingOffline = Readonly<
  Record<string, { update: PresenceUpdate; dueAt: number }>
>;

/** Feeds one update: returns what to apply now (or null) and the new parking. */
export function schedulePresence(
  pending: PendingOffline,
  u: PresenceUpdate,
  now: number,
): { pending: PendingOffline; apply: PresenceUpdate | null } {
  const rest: Record<string, { update: PresenceUpdate; dueAt: number }> = {
    ...pending,
  };
  delete rest[u.publicId];
  if (u.status === "offline") {
    rest[u.publicId] = {
      update: u,
      dueAt: now + PRESENCE_OFFLINE_DEBOUNCE_MS,
    };
    return { pending: rest, apply: null };
  }
  return { pending: rest, apply: u };
}

/** Takes the parked offline updates whose time has come. */
export function takeDuePresence(
  pending: PendingOffline,
  now: number,
): { pending: PendingOffline; due: PresenceUpdate[] } {
  const rest: Record<string, { update: PresenceUpdate; dueAt: number }> = {};
  const due: PresenceUpdate[] = [];
  for (const [id, p] of Object.entries(pending)) {
    if (p.dueAt <= now) due.push(p.update);
    else rest[id] = p;
  }
  return { pending: rest, due };
}

/** When the next parked update falls due, or null when none is parked. */
export function nextPresenceDue(pending: PendingOffline): number | null {
  let min: number | null = null;
  for (const p of Object.values(pending)) {
    if (min === null || p.dueAt < min) min = p.dueAt;
  }
  return min;
}

// ---- Per-friend invite marks ---------------------------------------------

export interface InviteMark {
  kind: "sent" | "waiting";
  until: number;
}

/** The mark an inviteResult's delivery leaves on the friend's row. */
export function inviteMarkFor(
  delivery: InviteDelivery | undefined,
  now: number,
): InviteMark {
  return delivery === "held_in_game" || delivery === "held_offline"
    ? { kind: "waiting", until: now + INVITE_WAITING_MARK_MS }
    : { kind: "sent", until: now + INVITE_SENT_MARK_MS };
}

/** The mark while it lasts, else null. */
export function activeInviteMark(
  mark: InviteMark | undefined,
  now: number,
): InviteMark | null {
  return mark !== undefined && mark.until > now ? mark : null;
}
