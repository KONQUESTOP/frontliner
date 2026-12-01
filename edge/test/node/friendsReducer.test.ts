// friends-client: the pure friends state (src/client/friends/FriendsReducer.ts)
// that FriendsStore drives from the overview and the inbox pushes.

import {
  type FriendRequestView,
  type FriendView,
  PRESENCE_OFFLINE_DEBOUNCE_MS,
} from "@openfront/shared/friends/FriendsSchemas";
import { describe, expect, it } from "vitest";
import {
  activeInviteMark,
  addFriendLocal,
  addOutgoingLocal,
  applyFriendEvent,
  applyPresence,
  EMPTY_FRIENDS,
  fromOverview,
  INVITE_SENT_MARK_MS,
  INVITE_WAITING_MARK_MS,
  inviteMarkFor,
  mergeOverview,
  nextPresenceDue,
  pendingSince,
  onlineCount,
  relationOf,
  removeFriendLocal,
  removeRequestLocal,
  schedulePresence,
  takeDuePresence,
  toLegacyRequests,
} from "../../../src/client/friends/FriendsReducer";

function friend(
  publicId: string,
  username: string,
  presence: FriendView["presence"] = "offline",
  presenceAt: number | null = null,
): FriendView {
  return { publicId, username, presence, presenceAt, since: 1 };
}

function req(publicId: string, username: string, at = 1): FriendRequestView {
  return { publicId, username, at };
}

const base = fromOverview({
  friends: [
    friend("p_zed", "zed", "offline"),
    friend("p_amy", "Amy", "in_game", 100),
    friend("p_bob", "bob", "online", 100),
    friend("p_cat", "Cat", "online", 100),
  ],
  incoming: [req("p_in1", "in1", 5), req("p_in2", "in2", 9)],
  outgoing: [req("p_out", "out", 3)],
});

const names = (s: { friends: FriendView[] }) =>
  s.friends.map((f) => f.username);

describe("mergeOverview", () => {
  const overview = {
    friends: [friend("p_bob", "bob", "online", 100)],
    incoming: [],
    outgoing: [],
  };

  it("keeps the pushes applied while the overview was in flight", () => {
    const s = mergeOverview(overview, [
      {
        kind: "presence",
        update: { publicId: "p_bob", status: "in_game", at: 200 },
      },
      {
        kind: "friend",
        event: { kind: "request", from: req("p_new", "new", 150) },
      },
    ]);
    expect(s.friends[0]).toMatchObject({
      presence: "in_game",
      presenceAt: 200,
    });
    expect(s.incoming.map((r) => r.publicId)).toEqual(["p_new"]);
  });

  it("drops a push older than what the overview read", () => {
    const s = mergeOverview(
      { ...overview, friends: [friend("p_bob", "bob", "in_game", 300)] },
      [
        {
          kind: "presence",
          update: { publicId: "p_bob", status: "online", at: 200 },
        },
      ],
    );
    expect(s.friends[0]).toMatchObject({
      presence: "in_game",
      presenceAt: 300,
    });
  });
});

describe("pendingSince", () => {
  it("keeps only the offline updates parked after `before`", () => {
    const old = schedulePresence(
      {},
      { publicId: "p_a", status: "offline", at: 1 },
      0,
    ).pending;
    const both = schedulePresence(
      old,
      { publicId: "p_b", status: "offline", at: 2 },
      0,
    ).pending;
    expect(Object.keys(pendingSince(both, old))).toEqual(["p_b"]);
  });
});

describe("fromOverview", () => {
  it("marks loaded and sorts online, in game, offline, then by name", () => {
    expect(base.loaded).toBe(true);
    expect(names(base)).toEqual(["bob", "Cat", "Amy", "zed"]);
  });
  it("lists requests newest first", () => {
    expect(base.incoming.map((r) => r.publicId)).toEqual(["p_in2", "p_in1"]);
  });
  it("starts unloaded and empty", () => {
    expect(EMPTY_FRIENDS.loaded).toBe(false);
    expect(EMPTY_FRIENDS.friends).toEqual([]);
  });
});

describe("applyFriendEvent", () => {
  it("request: adds an incoming request (deduped, newest first)", () => {
    const s1 = applyFriendEvent(base, {
      kind: "request",
      from: req("p_new", "new", 20),
    });
    expect(s1.incoming.map((r) => r.publicId)).toEqual([
      "p_new",
      "p_in2",
      "p_in1",
    ]);
    const s2 = applyFriendEvent(s1, {
      kind: "request",
      from: req("p_new", "new", 30),
    });
    expect(s2.incoming.filter((r) => r.publicId === "p_new")).toHaveLength(1);
    expect(s2.incoming[0].at).toBe(30);
  });

  it("request: ignored from someone who is already a friend", () => {
    const s = applyFriendEvent(base, {
      kind: "request",
      from: req("p_bob", "bob"),
    });
    expect(s).toBe(base);
  });

  it("accepted: adds the friend in sorted place and clears both requests", () => {
    const s = applyFriendEvent(base, {
      kind: "accepted",
      friend: friend("p_out", "aaron", "online", 200),
    });
    expect(names(s)).toEqual(["aaron", "bob", "Cat", "Amy", "zed"]);
    expect(s.outgoing).toEqual([]);
    const s2 = applyFriendEvent(base, {
      kind: "accepted",
      friend: friend("p_in1", "in1", "offline"),
    });
    expect(s2.incoming.map((r) => r.publicId)).toEqual(["p_in2"]);
    expect(names(s2)).toEqual(["bob", "Cat", "Amy", "in1", "zed"]);
  });

  it("accepted: replaces an existing row instead of duplicating it", () => {
    const s = applyFriendEvent(base, {
      kind: "accepted",
      friend: friend("p_bob", "bob", "offline"),
    });
    expect(s.friends.filter((f) => f.publicId === "p_bob")).toHaveLength(1);
  });

  it("request_removed: drops the request in either direction", () => {
    const a = applyFriendEvent(base, {
      kind: "request_removed",
      publicId: "p_in1",
    });
    expect(a.incoming.map((r) => r.publicId)).toEqual(["p_in2"]);
    const b = applyFriendEvent(base, {
      kind: "request_removed",
      publicId: "p_out",
    });
    expect(b.outgoing).toEqual([]);
  });

  it("removed: drops the friend", () => {
    const s = applyFriendEvent(base, { kind: "removed", publicId: "p_amy" });
    expect(names(s)).toEqual(["bob", "Cat", "zed"]);
  });

  it("never mutates its input", () => {
    const before = JSON.stringify(base);
    applyFriendEvent(base, { kind: "removed", publicId: "p_bob" });
    applyFriendEvent(base, { kind: "request", from: req("x", "x") });
    expect(JSON.stringify(base)).toBe(before);
  });
});

describe("local action results", () => {
  it("add / accept / decline / withdraw / remove", () => {
    let s = addOutgoingLocal(base, req("p_x", "x", 50));
    expect(s.outgoing[0].publicId).toBe("p_x");
    expect(addOutgoingLocal(base, req("p_bob", "bob"))).toBe(base);
    s = addFriendLocal(s, friend("p_x", "x", "online", 1));
    expect(s.outgoing.map((r) => r.publicId)).toEqual(["p_out"]);
    expect(relationOf(s, "p_x", "me")).toBe("friend");
    s = removeRequestLocal(s, "p_out");
    expect(s.outgoing).toEqual([]);
    s = removeFriendLocal(s, "p_x");
    expect(relationOf(s, "p_x", "me")).toBe("none");
  });
});

describe("applyPresence", () => {
  it("moves a friend between groups and re-sorts", () => {
    const s = applyPresence(base, {
      publicId: "p_zed",
      status: "online",
      at: 200,
    });
    expect(names(s)).toEqual(["bob", "Cat", "zed", "Amy"]);
    const s2 = applyPresence(s, {
      publicId: "p_bob",
      status: "in_game",
      at: 201,
    });
    expect(names(s2)).toEqual(["Cat", "zed", "Amy", "bob"]);
    expect(s2.friends.find((f) => f.publicId === "p_bob")?.presenceAt).toBe(
      201,
    );
  });

  it("drops an update older than the one shown", () => {
    const s = applyPresence(base, {
      publicId: "p_bob",
      status: "offline",
      at: 50,
    });
    expect(s).toBe(base);
  });

  it("ignores strangers and no-op updates", () => {
    expect(
      applyPresence(base, { publicId: "nobody", status: "online", at: 1 }),
    ).toBe(base);
    expect(
      applyPresence(base, { publicId: "p_bob", status: "online", at: 100 }),
    ).toBe(base);
  });

  it("counts online and in-game friends as reachable", () => {
    expect(onlineCount(base)).toBe(3);
  });
});

describe("relationOf", () => {
  it("covers every relation", () => {
    expect(relationOf(base, "p_bob", "me")).toBe("friend");
    expect(relationOf(base, "p_out", "me")).toBe("outgoing");
    expect(relationOf(base, "p_in1", "me")).toBe("incoming");
    expect(relationOf(base, "p_new", "me")).toBe("none");
    expect(relationOf(base, "me", "me")).toBe("self");
  });
  it("is unknown signed out or before the first overview", () => {
    expect(relationOf(base, "p_bob", null)).toBe("unknown");
    expect(relationOf(EMPTY_FRIENDS, "p_bob", "me")).toBe("unknown");
  });
});

describe("offline debounce (pure in time)", () => {
  const D = PRESENCE_OFFLINE_DEBOUNCE_MS;

  it("applies online / in_game at once", () => {
    const r = schedulePresence(
      {},
      { publicId: "a", status: "in_game", at: 1 },
      1000,
    );
    expect(r.apply?.status).toBe("in_game");
    expect(r.pending).toEqual({});
  });

  it("parks offline for the debounce, then releases it", () => {
    const u = { publicId: "a", status: "offline" as const, at: 1 };
    const r = schedulePresence({}, u, 1000);
    expect(r.apply).toBeNull();
    expect(nextPresenceDue(r.pending)).toBe(1000 + D);
    expect(takeDuePresence(r.pending, 1000 + D - 1).due).toEqual([]);
    const t = takeDuePresence(r.pending, 1000 + D);
    expect(t.due).toEqual([u]);
    expect(t.pending).toEqual({});
    expect(nextPresenceDue(t.pending)).toBeNull();
  });

  it("a reload flap (offline then online) never shows offline", () => {
    const off = schedulePresence(
      {},
      { publicId: "a", status: "offline", at: 1 },
      1000,
    );
    const on = schedulePresence(
      off.pending,
      { publicId: "a", status: "online", at: 2 },
      1500,
    );
    expect(on.apply?.status).toBe("online");
    expect(takeDuePresence(on.pending, 1000 + D + 1).due).toEqual([]);
  });

  it("keeps other friends' parked updates apart", () => {
    let p = schedulePresence(
      {},
      { publicId: "a", status: "offline", at: 1 },
      0,
    ).pending;
    p = schedulePresence(
      p,
      { publicId: "b", status: "offline", at: 1 },
      3000,
    ).pending;
    expect(nextPresenceDue(p)).toBe(D);
    const t = takeDuePresence(p, D);
    expect(t.due.map((u) => u.publicId)).toEqual(["a"]);
    expect(nextPresenceDue(t.pending)).toBe(3000 + D);
  });
});

describe("invite marks", () => {
  it("sent shows 'Invited' briefly; held shows 'waiting' for the hold", () => {
    expect(inviteMarkFor("sent", 0)).toEqual({
      kind: "sent",
      until: INVITE_SENT_MARK_MS,
    });
    expect(inviteMarkFor("held_in_game", 0).kind).toBe("waiting");
    expect(inviteMarkFor("held_offline", 0).until).toBe(INVITE_WAITING_MARK_MS);
    const m = inviteMarkFor("sent", 0);
    expect(activeInviteMark(m, INVITE_SENT_MARK_MS - 1)).toBe(m);
    expect(activeInviteMark(m, INVITE_SENT_MARK_MS)).toBeNull();
    expect(activeInviteMark(undefined, 0)).toBeNull();
  });
});

describe("toLegacyRequests", () => {
  it("maps to the bell's FriendEntry shape", () => {
    const l = toLegacyRequests(base);
    expect(l.incoming[0]).toEqual({
      publicId: "p_in2",
      username: "in2",
      createdAt: new Date(9).toISOString(),
    });
    expect(l.outgoing).toHaveLength(1);
  });
});
