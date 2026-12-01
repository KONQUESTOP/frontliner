// Friends (round 2): the /papi/friends* routes (core/friends.ts), the
// overview with presence, the legacy shapes, userMe.player.friends and the
// push of friend events to the other account's inbox.

import {
  FriendRequestsResponseSchema,
  FriendsListResponseSchema,
  SendFriendRequestResponseSchema,
  UserMeResponseSchema,
} from "@openfront/shared/ApiSchemas";
import {
  AcceptFriendResponseSchema,
  AddFriendResponseSchema,
  FRIEND_DECLINE_COOLDOWN_MS,
  FRIEND_OUTGOING_MAX,
  FRIEND_PAIR_REQUESTS_PER_WINDOW,
  FRIEND_REQUESTS_PER_WINDOW,
  FriendErrorResponseSchema,
  FriendsOverviewResponseSchema,
  FRIENDS_MAX,
  PRESENCE_TTL_MS,
} from "@openfront/shared/friends/FriendsSchemas";
import { env, listDurableObjectIds } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { newPublicId, newUserId } from "../src/core/db";
import {
  befriend,
  callAs,
  closeInboxes,
  inboxReady,
  openInbox,
  setPresence,
} from "./friendsHelpers";
import { sleep } from "./gameClient";
import { createUser, type TestUser } from "./helpers";

vi.setConfig({ testTimeout: 60_000 });

afterEach(async () => {
  closeInboxes();
  await sleep(50);
});

let n = 0;
const uniq = (p: string) => `${p}${Date.now() % 100000}${++n}`;

async function add(u: TestUser, body: Record<string, unknown>) {
  const res = await callAs(u, "/papi/friends/requests", {
    method: "POST",
    body,
  });
  return { status: res.status, body: (await res.json()) as unknown };
}

async function overview(u: TestUser) {
  const res = await callAs(u, "/papi/friends/overview");
  expect(res.status).toBe(200);
  return FriendsOverviewResponseSchema.parse(await res.json());
}

async function errorCode(res: Response): Promise<string> {
  return FriendErrorResponseSchema.parse(await res.json()).code;
}

/** `count` accounts, inserted in one statement (for the limits). */
async function bulkUsers(count: number): Promise<string[]> {
  const ids = Array.from({ length: count }, () => newUserId());
  const stmts = ids.map((id) =>
    env.DB.prepare(
      `INSERT INTO users (id, public_id, username, created_at) VALUES (?, ?, ?, ?)`,
    ).bind(id, newPublicId(), uniq("bulk"), Date.now()),
  );
  await env.DB.batch(stmts);
  return ids;
}

async function rowCount(sql: string, ...args: unknown[]): Promise<number> {
  const r = await env.DB.prepare(sql)
    .bind(...args)
    .first<{ n: number }>();
  return r?.n ?? 0;
}

async function inboxExists(u: TestUser): Promise<boolean> {
  const id = env.USER_INBOX.idFromName(u.publicId).toString();
  return (await listDurableObjectIds(env.USER_INBOX)).some(
    (i) => i.toString() === id,
  );
}

describe("POST /papi/friends/requests", () => {
  it("answers 401 without a token", async () => {
    expect((await callAs(null, "/papi/friends/overview")).status).toBe(401);
    const res = await callAs(null, "/papi/friends/requests", {
      method: "POST",
      body: { username: "x" },
    });
    expect(res.status).toBe(401);
  });

  it("requests a friend by unique name, any case", async () => {
    const a = await createUser();
    const b = await createUser({ username: uniq("Bertha") });
    const r = await add(a, { username: b.username.toUpperCase() });
    expect(r.status).toBe(200);
    const body = AddFriendResponseSchema.parse(r.body);
    expect(body).toMatchObject({
      status: "requested",
      to: { publicId: b.publicId, username: b.username },
    });
    const oa = await overview(a);
    expect(oa.outgoing.map((o) => o.publicId)).toEqual([b.publicId]);
    const ob = await overview(b);
    expect(ob.incoming).toMatchObject([
      { publicId: a.publicId, username: a.username },
    ]);
  });

  it("lists candidates with their clan tag when a name is ambiguous", async () => {
    const name = uniq("Twin");
    const a = await createUser();
    const t1 = await createUser({ username: name });
    const t2 = await createUser({ username: name.toLowerCase() });
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO clans (tag, name, created_by, created_at) VALUES ('TWN', 'Twins', ?, ?)`,
      ).bind(t1.id, Date.now()),
      env.DB.prepare(
        `INSERT INTO clan_members (user_id, tag, role, joined_at) VALUES (?, 'TWN', 'leader', ?)`,
      ).bind(t1.id, Date.now()),
    ]);
    const r = await add(a, { username: name });
    const body = AddFriendResponseSchema.parse(r.body);
    if (body.status !== "ambiguous") throw new Error("not ambiguous");
    const byId = new Map(body.candidates.map((c) => [c.publicId, c]));
    expect(byId.get(t1.publicId)?.clanTag).toBe("TWN");
    expect(byId.get(t2.publicId)?.clanTag).toBeNull();
    // One click on a candidate: by publicId.
    const pick = await add(a, { publicId: t2.publicId });
    expect(AddFriendResponseSchema.parse(pick.body).status).toBe("requested");
  });

  it("answers not_found for an unknown name, a bot and a deleted account", async () => {
    const a = await createUser();
    const r = await add(a, { username: uniq("Nobody") });
    expect(r).toEqual({ status: 404, body: { code: "not_found" } });
    const bot = await createUser({ username: uniq("Botty") });
    await env.DB.prepare(`UPDATE users SET is_bot = 1 WHERE id = ?`)
      .bind(bot.id)
      .run();
    expect((await add(a, { username: bot.username })).status).toBe(404);
    expect((await add(a, { publicId: bot.publicId })).status).toBe(404);
    const gone = await createUser({ username: uniq("Gone") });
    await env.DB.prepare(`UPDATE users SET deleted_at = ? WHERE id = ?`)
      .bind(Date.now(), gone.id)
      .run();
    expect((await add(a, { username: gone.username })).status).toBe(404);
  });

  it("refuses self, a bad body, already_requested and already_friends", async () => {
    const a = await createUser({ username: uniq("Selfie") });
    const b = await createUser();
    const c = await createUser();
    expect(await add(a, { username: a.username })).toEqual({
      status: 400,
      body: { code: "self" },
    });
    expect((await add(a, {})).status).toBe(400);
    expect((await add(a, { publicId: b.publicId })).status).toBe(200);
    expect(await add(a, { publicId: b.publicId })).toEqual({
      status: 409,
      body: { code: "already_requested" },
    });
    await befriend(a, c);
    expect(await add(a, { publicId: c.publicId })).toEqual({
      status: 409,
      body: { code: "already_friends" },
    });
  });

  it("auto-accepts when the other side had already asked", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    expect((await add(a, { publicId: b.publicId })).status).toBe(200);
    const r = await add(b, { publicId: a.publicId });
    const body = AddFriendResponseSchema.parse(r.body);
    expect(body).toMatchObject({
      status: "accepted",
      friend: { publicId: a.publicId, username: a.username },
    });
    expect(
      await rowCount(
        `SELECT count(*) AS n FROM friendships WHERE (user_id = ?1 AND friend_id = ?2) OR (user_id = ?2 AND friend_id = ?1)`,
        a.id,
        b.id,
      ),
    ).toBe(2);
    expect(
      await rowCount(
        `SELECT count(*) AS n FROM friend_requests WHERE from_id IN (?1, ?2)`,
        a.id,
        b.id,
      ),
    ).toBe(0);
  });

  it("enforces friend_limit on either side", async () => {
    const [a, b, c] = await Promise.all([
      createUser(),
      createUser(),
      createUser(),
    ]);
    const ids = await bulkUsers(FRIENDS_MAX);
    const now = Date.now();
    await env.DB.batch(
      ids.map((id) =>
        env.DB.prepare(
          `INSERT INTO friendships (user_id, friend_id, created_at) VALUES (?, ?, ?)`,
        ).bind(b.id, id, now),
      ),
    );
    // b is full: a can't ask b, and b can't ask c.
    expect(await add(a, { publicId: b.publicId })).toEqual({
      status: 409,
      body: { code: "friend_limit" },
    });
    expect((await add(b, { publicId: c.publicId })).status).toBe(409);
    // An accept checks both sides too.
    await env.DB.prepare(
      `INSERT INTO friend_requests (from_id, to_id, created_at) VALUES (?, ?, ?)`,
    )
      .bind(a.id, b.id, now)
      .run();
    const acc = await callAs(b, `/papi/friends/requests/${a.publicId}/accept`, {
      method: "POST",
    });
    expect(acc.status).toBe(409);
    expect(await errorCode(acc)).toBe("friend_limit");
  });

  it("enforces request_limit: pending outgoing and requests per window", async () => {
    const a = await createUser();
    const ids = await bulkUsers(FRIEND_OUTGOING_MAX);
    // Old requests: they count as pending but not in the window.
    const old = Date.now() - 2 * 3_600_000;
    await env.DB.batch(
      ids.map((id) =>
        env.DB.prepare(
          `INSERT INTO friend_requests (from_id, to_id, created_at) VALUES (?, ?, ?)`,
        ).bind(a.id, id, old),
      ),
    );
    const b = await createUser();
    expect(await add(a, { publicId: b.publicId })).toEqual({
      status: 429,
      body: { code: "request_limit" },
    });
    // The window counts requests sent (the log), pending or not.
    const c = await createUser();
    const fresh = await bulkUsers(FRIEND_REQUESTS_PER_WINDOW);
    await env.DB.batch(
      fresh.map((id) =>
        env.DB.prepare(
          `INSERT INTO friend_request_log (from_id, to_id, created_at) VALUES (?, ?, ?)`,
        ).bind(c.id, id, Date.now()),
      ),
    );
    expect((await add(c, { publicId: b.publicId })).status).toBe(429);
  });

  it("counts withdrawn requests: withdraw-and-resend hits the per-pair cap", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    for (let i = 0; i < FRIEND_PAIR_REQUESTS_PER_WINDOW; i++) {
      expect((await add(a, { publicId: b.publicId })).status).toBe(200);
      const wd = await callAs(a, `/papi/friends/requests/${b.publicId}`, {
        method: "DELETE",
      });
      expect(wd.status).toBe(204);
    }
    expect(await add(a, { publicId: b.publicId })).toEqual({
      status: 429,
      body: { code: "request_limit" },
    });
    expect(
      await rowCount(
        `SELECT count(*) AS n FROM friend_request_log WHERE from_id = ?`,
        a.id,
      ),
    ).toBe(FRIEND_PAIR_REQUESTS_PER_WINDOW);
    // Another account is still fine.
    const c = await createUser();
    expect((await add(a, { publicId: c.publicId })).status).toBe(200);
  });

  it("keeps a declined sender out for the cooldown (not the other way)", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    await add(a, { publicId: b.publicId });
    const dec = await callAs(b, `/papi/friends/requests/${a.publicId}`, {
      method: "DELETE",
    });
    expect(dec.status).toBe(204);
    expect(await add(a, { publicId: b.publicId })).toEqual({
      status: 429,
      body: { code: "request_limit" },
    });
    // After the cooldown a may ask again.
    await env.DB.prepare(
      `UPDATE friend_declines SET at = ? WHERE from_id = ? AND to_id = ?`,
    )
      .bind(Date.now() - FRIEND_DECLINE_COOLDOWN_MS - 1, a.id, b.id)
      .run();
    expect((await add(a, { publicId: b.publicId })).status).toBe(200);
    // A withdraw leaves no cooldown.
    const [c, d] = await Promise.all([createUser(), createUser()]);
    await add(c, { publicId: d.publicId });
    await callAs(c, `/papi/friends/requests/${d.publicId}`, {
      method: "DELETE",
    });
    expect((await add(c, { publicId: d.publicId })).status).toBe(200);
  });
});

describe("accept, decline, withdraw, remove", () => {
  it("accepts an incoming request (404 without one)", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    const none = await callAs(
      b,
      `/papi/friends/requests/${a.publicId}/accept`,
      {
        method: "POST",
      },
    );
    expect(none.status).toBe(404);
    await add(a, { publicId: b.publicId });
    // a can't accept its own request.
    expect(
      (
        await callAs(a, `/papi/friends/requests/${b.publicId}/accept`, {
          method: "POST",
        })
      ).status,
    ).toBe(404);
    const res = await callAs(b, `/papi/friends/requests/${a.publicId}/accept`, {
      method: "POST",
    });
    expect(res.status).toBe(200);
    const body = AcceptFriendResponseSchema.parse(await res.json());
    expect(body.friend.publicId).toBe(a.publicId);
    expect((await overview(a)).friends.map((f) => f.publicId)).toEqual([
      b.publicId,
    ]);
    expect((await overview(b)).incoming).toEqual([]);
  });

  it("declines and withdraws (404 when nothing is pending)", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    await add(a, { publicId: b.publicId });
    // Decline (b's side).
    const dec = await callAs(b, `/papi/friends/requests/${a.publicId}`, {
      method: "DELETE",
    });
    expect(dec.status).toBe(204);
    expect((await overview(a)).outgoing).toEqual([]);
    expect(
      (
        await callAs(b, `/papi/friends/requests/${a.publicId}`, {
          method: "DELETE",
        })
      ).status,
    ).toBe(404);
    // Withdraw (the sender's side; a is in b's decline cooldown).
    const c = await createUser();
    await add(c, { publicId: b.publicId });
    const wd = await callAs(c, `/papi/friends/requests/${b.publicId}`, {
      method: "DELETE",
    });
    expect(wd.status).toBe(204);
    expect((await overview(b)).incoming).toEqual([]);
  });

  it("removes a friend (both rows; 404 when not friends)", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    await befriend(a, b);
    const res = await callAs(a, `/papi/friends/${b.publicId}`, {
      method: "DELETE",
    });
    expect(res.status).toBe(204);
    expect(
      await rowCount(
        `SELECT count(*) AS n FROM friendships WHERE user_id IN (?1, ?2)`,
        a.id,
        b.id,
      ),
    ).toBe(0);
    expect(
      (await callAs(a, `/papi/friends/${b.publicId}`, { method: "DELETE" }))
        .status,
    ).toBe(404);
  });
});

describe("blocks", () => {
  it("unfriends, drops requests, hides the blocker; adding them unblocks", async () => {
    const [a, b, c] = await Promise.all([
      createUser(),
      createUser(),
      createUser(),
    ]);
    await befriend(a, b);
    await add(c, { publicId: b.publicId });
    const sa = await openInbox(a, "menu");
    await inboxReady(a);
    await setPresence(a, "online");
    // b blocks a friend and a requester.
    const blk = await callAs(b, `/papi/friends/blocks/${a.publicId}`, {
      method: "POST",
    });
    expect(blk.status).toBe(204);
    const ev = await sa.waitFor("friend");
    expect(ev.event).toEqual({ kind: "removed", publicId: b.publicId });
    expect(
      (
        await callAs(b, `/papi/friends/blocks/${c.publicId}`, {
          method: "POST",
        })
      ).status,
    ).toBe(204);
    const ob = await overview(b);
    expect(ob.friends).toEqual([]);
    expect(ob.incoming).toEqual([]);
    // The blocked accounts are answered like an unknown name.
    expect(await add(a, { publicId: b.publicId })).toEqual({
      status: 404,
      body: { code: "not_found" },
    });
    expect((await add(c, { username: b.username })).status).toBe(404);
    expect(
      (
        await callAs(b, `/papi/friends/blocks/${b.publicId}`, {
          method: "POST",
        })
      ).status,
    ).toBe(400);
    // Unblock: 204, then 404.
    const ub = await callAs(b, `/papi/friends/blocks/${c.publicId}`, {
      method: "DELETE",
    });
    expect(ub.status).toBe(204);
    expect(
      (
        await callAs(b, `/papi/friends/blocks/${c.publicId}`, {
          method: "DELETE",
        })
      ).status,
    ).toBe(404);
    // b adding a lifts b's block on a.
    expect((await add(b, { publicId: a.publicId })).status).toBe(200);
    expect(
      await rowCount(
        `SELECT count(*) AS n FROM friend_blocks WHERE user_id = ?`,
        b.id,
      ),
    ).toBe(0);
    const acc = await callAs(a, `/papi/friends/requests/${b.publicId}/accept`, {
      method: "POST",
    });
    expect(acc.status).toBe(200);
  });
});

describe("GET /papi/friends/overview", () => {
  it("sorts online, in game, offline; stale presence reads offline", async () => {
    const me = await createUser();
    const mk = (name: string) => createUser({ username: uniq(name) });
    const [zed, amy, bob, cat, dan] = await Promise.all([
      mk("zed"),
      mk("amy"),
      mk("bob"),
      mk("cat"),
      mk("dan"),
    ]);
    for (const f of [zed, amy, bob, cat, dan]) await befriend(me, f);
    const now = Date.now();
    await setPresence(zed, "online", now);
    await setPresence(bob, "online", now);
    await setPresence(amy, "in_game", now);
    await setPresence(cat, "online", now - PRESENCE_TTL_MS - 1000); // stale
    const o = await overview(me);
    expect(o.friends.map((f) => [f.publicId, f.presence])).toEqual([
      [bob.publicId, "online"],
      [zed.publicId, "online"],
      [amy.publicId, "in_game"],
      [cat.publicId, "offline"],
      [dan.publicId, "offline"],
    ]);
    expect(o.friends.find((f) => f.publicId === cat.publicId)?.presenceAt).toBe(
      null,
    );
    expect(o.friends[0].presenceAt).toBe(now);
  });
});

describe("legacy routes", () => {
  it("answer the ApiSchemas shapes", async () => {
    const [a, b, c, d] = await Promise.all([
      createUser(),
      createUser(),
      createUser(),
      createUser(),
    ]);
    const send = await callAs(a, `/papi/friends/requests/${b.publicId}`, {
      method: "POST",
    });
    expect(SendFriendRequestResponseSchema.parse(await send.json())).toEqual({
      status: "requested",
    });
    const back = await callAs(b, `/papi/friends/requests/${a.publicId}`, {
      method: "POST",
    });
    expect(SendFriendRequestResponseSchema.parse(await back.json())).toEqual({
      status: "accepted",
    });
    expect(
      (
        await callAs(a, `/papi/friends/requests/${b.publicId}`, {
          method: "POST",
        })
      ).status,
    ).toBe(409);
    expect(
      (await callAs(a, `/papi/friends/requests/nobody1234`, { method: "POST" }))
        .status,
    ).toBe(404);
    await befriend(a, c);
    await add(d, { publicId: a.publicId });

    const list = FriendsListResponseSchema.parse(
      await (await callAs(a, "/papi/friends?page=1&limit=1")).json(),
    );
    expect(list).toMatchObject({ total: 2, page: 1, limit: 1 });
    expect(list.results).toHaveLength(1);
    const page2 = FriendsListResponseSchema.parse(
      await (await callAs(a, "/papi/friends?page=2&limit=1")).json(),
    );
    expect(
      [...list.results, ...page2.results].map((r) => r.publicId).sort(),
    ).toEqual([b.publicId, c.publicId].sort());

    const reqs = FriendRequestsResponseSchema.parse(
      await (await callAs(a, "/papi/friends/requests")).json(),
    );
    expect(reqs.incoming.map((r) => r.publicId)).toEqual([d.publicId]);
    expect(reqs.outgoing).toEqual([]);
  });
});

describe("userMe and pushes", () => {
  it("lists the accepted friends' publicIds in userMe.player.friends", async () => {
    const [a, b, c, gone] = await Promise.all([
      createUser(),
      createUser(),
      createUser(),
      createUser(),
    ]);
    await befriend(a, b);
    await befriend(a, gone);
    await add(a, { publicId: c.publicId }); // pending: not a friend
    await env.DB.prepare(`UPDATE users SET deleted_at = ? WHERE id = ?`)
      .bind(Date.now(), gone.id)
      .run();
    const res = await callAs(a, "/papi/users/@me");
    const me = UserMeResponseSchema.parse(await res.json());
    expect(me.player.friends).toEqual([b.publicId]);
  });

  it("pushes a friend event to a connected inbox and never wakes an offline one", async () => {
    const [a, b, off] = await Promise.all([
      createUser(),
      createUser(),
      createUser(),
    ]);
    const inbox = await openInbox(b, "menu");
    await inboxReady(b);
    await add(a, { publicId: b.publicId });
    const req = await inbox.waitFor("friend");
    expect(req.event).toMatchObject({
      kind: "request",
      from: { publicId: a.publicId, username: a.username },
    });
    // b accepts: a is offline, so nothing reaches a's inbox.
    const acc = await callAs(b, `/papi/friends/requests/${a.publicId}/accept`, {
      method: "POST",
    });
    expect(acc.status).toBe(200);
    // a unfriends b: b hears it.
    await callAs(a, `/papi/friends/${b.publicId}`, { method: "DELETE" });
    const removed = await inbox.waitFor(
      "friend",
      (f) => f.event.kind === "removed",
    );
    expect(removed.event).toEqual({ kind: "removed", publicId: a.publicId });
    // Requests to an offline account: no inbox is ever created for it.
    await add(a, { publicId: off.publicId });
    await callAs(a, `/papi/friends/requests/${off.publicId}`, {
      method: "DELETE",
    });
    await sleep(200);
    expect(await inboxExists(off)).toBe(false);
    expect(await inboxExists(a)).toBe(false);
  });

  it("pushes accepted (with the acceptor's view) to the requester", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    const inbox = await openInbox(a, "menu");
    await inboxReady(a);
    await add(a, { publicId: b.publicId });
    await callAs(b, `/papi/friends/requests/${a.publicId}/accept`, {
      method: "POST",
    });
    const ev = await inbox.waitFor(
      "friend",
      (f) => f.event.kind === "accepted",
    );
    expect(ev.event).toMatchObject({
      kind: "accepted",
      friend: { publicId: b.publicId, username: b.username },
    });
    // A name over 40 characters is a bad body.
    expect((await add(b, { username: "x".repeat(41) })).status).toBe(400);
  });
});
