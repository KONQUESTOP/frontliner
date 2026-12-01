// Parties: the PartyRoom (membership, profile, invites, go) and the UserInbox
// (invite delivery), through the Worker's /papi/party and /papi/inbox routes.

import {
  GameMode,
  GameType,
  Quads,
} from "@openfront/engine-api/game/GameTypes";
import {
  newPartyId,
  type PartyClientFrame,
  PartyCloseCode,
  type PartyServerFrame,
} from "@openfront/shared/party/PartySchemas";
import {
  env,
  listDurableObjectIds,
  runInDurableObject,
  SELF,
} from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  lobbyDirectoryStub,
  partyRoomStub,
  userInboxStub,
} from "../src/core/contracts";
import type { LobbyDirectory } from "../src/lobby/LobbyDirectory";
import {
  CREATES_PER_WINDOW,
  INVITES_PER_WINDOW,
  TARGET_INVITES_PER_MINUTE,
} from "../src/party/UserInbox";
import { befriend } from "./friendsHelpers";
import { BASE, sleep, waitUntil } from "./gameClient";
import { createUser, type TestUser, tokenFor } from "./helpers";

vi.setConfig({ testTimeout: 60_000 });

const closers: { close(): void }[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) c.close();
  await sleep(50);
});

async function upgrade(path: string): Promise<Response> {
  return SELF.fetch(BASE + path, {
    headers: { Upgrade: "websocket", "cf-connecting-ip": "198.51.100.30" },
  });
}

type StateFrame = Extract<PartyServerFrame, { type: "state" }>;

/** A party client speaking the JSON frames of PartySchemas. */
class PartySocket {
  readonly messages: PartyServerFrame[] = [];
  closed: { code: number; reason: string } | null = null;
  private constructor(readonly ws: WebSocket) {
    ws.addEventListener("message", (e) => {
      const data = e.data as string;
      if (data === "pong") return;
      this.messages.push(JSON.parse(data) as PartyServerFrame);
    });
    ws.addEventListener("close", (e) => {
      this.closed = { code: e.code, reason: e.reason };
    });
  }

  static async open(partyId: string): Promise<PartySocket> {
    const res = await upgrade(`/papi/party/${partyId}/ws`);
    const ws = res.webSocket;
    if (ws === null) {
      throw new Error(`no websocket: ${res.status} ${await res.text()}`);
    }
    ws.accept();
    const s = new PartySocket(ws);
    closers.push(s);
    return s;
  }

  /** Opens and says hello as the user. */
  static async as(
    u: TestUser,
    partyId: string,
    intent: "create" | "join",
    extra: Partial<Extract<PartyClientFrame, { type: "hello" }>> = {},
  ): Promise<PartySocket> {
    const s = await PartySocket.open(partyId);
    s.send({
      type: "hello",
      jwt: await tokenFor(u),
      intent,
      username: u.username,
      skin: null,
      ...extra,
    });
    return s;
  }

  send(frame: PartyClientFrame | Record<string, unknown>): void {
    this.ws.send(JSON.stringify(frame));
  }

  of<T extends PartyServerFrame["type"]>(
    type: T,
  ): Extract<PartyServerFrame, { type: T }>[] {
    return this.messages.filter((m) => m.type === type) as never;
  }

  /** The latest state frame matching `pred`. */
  waitState(
    pred: (s: StateFrame) => boolean = () => true,
    what = "state",
  ): Promise<StateFrame> {
    return waitUntil(
      () => [...this.of("state")].reverse().find(pred),
      10_000,
      what,
    );
  }

  waitFor<T extends PartyServerFrame["type"]>(
    type: T,
    pred: (m: Extract<PartyServerFrame, { type: T }>) => boolean = () => true,
  ): Promise<Extract<PartyServerFrame, { type: T }>> {
    return waitUntil(() => this.of(type).find(pred), 10_000, `${type} frame`);
  }

  waitClosed() {
    return waitUntil(() => this.closed, 10_000, "socket close");
  }

  close(): void {
    try {
      this.ws.close(1000, "bye");
    } catch {
      // already closed
    }
  }
}

/** An inbox socket that said hello; resolves once the inbox accepted it. */
async function openInbox(u: TestUser) {
  const res = await upgrade(`/papi/inbox/${u.publicId}/ws`);
  const ws = res.webSocket!;
  ws.accept();
  const invites: { type: string; invite: Record<string, unknown> }[] = [];
  let closed: number | null = null;
  ws.addEventListener("message", (e) => {
    invites.push(JSON.parse(e.data as string));
  });
  ws.addEventListener("close", (e) => {
    closed = e.code;
  });
  const sock = {
    invites,
    closed: () => closed,
    close: () => {
      try {
        ws.close(1000, "bye");
      } catch {
        // already closed
      }
    },
  };
  closers.push(sock);
  ws.send(JSON.stringify({ type: "hello", jwt: await tokenFor(u) }));
  return sock;
}

async function inboxReady(u: TestUser): Promise<void> {
  await waitUntil(
    () =>
      runInDurableObject(userInboxStub(env, u.publicId), async (_i, state) =>
        state
          .getWebSockets()
          .some(
            (ws) =>
              (ws.deserializeAttachment() as { state?: string } | null)
                ?.state === "ready",
          ),
      ),
    10_000,
    "inbox ready",
  );
}

let n = 0;
const uniq = (p: string) => `${p}${Date.now() % 100000}${++n}`;

/** A party of the given users, the first one leader; resolves once all are in. */
async function party(users: TestUser[]) {
  const id = newPartyId();
  const sockets: PartySocket[] = [];
  for (let i = 0; i < users.length; i++) {
    const s = await PartySocket.as(users[i], id, i === 0 ? "create" : "join");
    sockets.push(s);
    await s.waitState((st) => st.members.length === i + 1, `member ${i + 1}`);
  }
  await sockets[0].waitState((st) => st.members.length === users.length);
  return { id, sockets };
}

async function setReady(s: PartySocket, publicId: string) {
  s.send({ type: "ready", ready: true });
  await s.waitState(
    (st) => st.members.find((m) => m.publicId === publicId)?.ready === true,
    "ready",
  );
}

describe("PartyRoom connection and auth", () => {
  it("refuses a malformed party id with 400 and creates no room", async () => {
    const bad = "not-a-party!";
    const res = await upgrade(`/papi/party/${bad}/ws`);
    expect(res.status).toBe(400);
    const short = await upgrade(`/papi/party/abc/ws`);
    expect(short.status).toBe(400);
    const ids = (await listDurableObjectIds(env.PARTY_ROOM)).map((i) =>
      i.toString(),
    );
    expect(ids).not.toContain(env.PARTY_ROOM.idFromName(bad).toString());
    expect(ids).not.toContain(env.PARTY_ROOM.idFromName("abc").toString());
    expect(ids).toHaveLength(0);
  });

  it("creates a party, lets others join, and closes a 5th member with 4409", async () => {
    const users = await Promise.all([0, 1, 2, 3, 4].map(() => createUser()));
    const { id, sockets } = await party(users.slice(0, 4));
    const st = await sockets[0].waitState((s) => s.members.length === 4);
    expect(st.partyId).toBe(id);
    expect(st.you).toBe(users[0].publicId);
    expect(st.members.map((m) => m.publicId)).toEqual(
      users.slice(0, 4).map((u) => u.publicId),
    );
    expect(st.members.map((m) => m.leader)).toEqual([
      true,
      false,
      false,
      false,
    ]);
    expect(st.members.every((m) => m.online)).toBe(true);
    const fifth = await PartySocket.as(users[4], id, "join");
    expect((await fifth.waitClosed()).code).toBe(PartyCloseCode.Full);
  });

  it("closes a bad token and a guest UUID with 4401", async () => {
    const u = await createUser();
    const { id } = await party([u]);
    const bad = await PartySocket.open(id);
    bad.send({
      type: "hello",
      jwt: "not.a.jwt",
      intent: "join",
      username: "x",
      skin: null,
    });
    expect((await bad.waitClosed()).code).toBe(PartyCloseCode.Unauthorized);
    const guest = await PartySocket.open(id);
    guest.send({
      type: "hello",
      jwt: crypto.randomUUID(),
      intent: "join",
      username: "guest",
      skin: null,
    });
    expect((await guest.waitClosed()).code).toBe(PartyCloseCode.Unauthorized);
  });

  it("closes a first frame that is not hello, or bad JSON, with 4400", async () => {
    const u = await createUser();
    const { id } = await party([u]);
    const a = await PartySocket.open(id);
    a.send({ type: "ready", ready: true });
    expect((await a.waitClosed()).code).toBe(PartyCloseCode.BadRequest);
    const b = await PartySocket.open(id);
    b.ws.send("{nope");
    expect((await b.waitClosed()).code).toBe(PartyCloseCode.BadRequest);
  });

  it("refuses join on an empty party (4404) and create on a taken one (4400)", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    const lonely = await PartySocket.as(a, newPartyId(), "join");
    expect((await lonely.waitClosed()).code).toBe(PartyCloseCode.NotFound);
    const { id } = await party([a]);
    const again = await PartySocket.as(b, id, "create");
    expect((await again.waitClosed()).code).toBe(PartyCloseCode.BadRequest);
  });

  it("closes the old socket with 4410 when the same account connects again", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    const { id, sockets } = await party([a, b]);
    const second = await PartySocket.as(b, id, "join");
    await second.waitState((s) => s.you === b.publicId);
    expect((await sockets[1].waitClosed()).code).toBe(PartyCloseCode.Replaced);
    const st = await sockets[0].waitState();
    expect(st.members).toHaveLength(2);
    expect(st.members[1].online).toBe(true);
  });

  it("refuses a different git commit with 4426", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    const id = newPartyId();
    const lead = await PartySocket.as(a, id, "create", { gitCommit: "aaa" });
    await lead.waitState();
    const other = await PartySocket.as(b, id, "join", { gitCommit: "bbb" });
    expect((await other.waitClosed()).code).toBe(
      PartyCloseCode.VersionMismatch,
    );
  });

  it("marks a member offline when their socket closes", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    const { sockets } = await party([a, b]);
    sockets[1].close();
    const st = await sockets[0].waitState(
      (s) => s.members[1]?.online === false,
      "offline",
    );
    expect(st.members).toHaveLength(2);
  });
});

describe("PartyRoom membership", () => {
  it("kicks with 4403 and refuses the kicked account's rejoin with 4403", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    const { id, sockets } = await party([a, b]);
    sockets[1].send({ type: "kick", publicId: a.publicId });
    expect((await sockets[1].waitFor("error")).code).toBe("not_leader");
    sockets[0].send({ type: "kick", publicId: b.publicId });
    expect((await sockets[1].waitClosed()).code).toBe(PartyCloseCode.Kicked);
    await sockets[0].waitState((s) => s.members.length === 1);
    const back = await PartySocket.as(b, id, "join");
    expect((await back.waitClosed()).code).toBe(PartyCloseCode.Kicked);
  });

  it("promotes a member to leader", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    const { sockets } = await party([a, b]);
    sockets[0].send({ type: "promote", publicId: b.publicId });
    const st = await sockets[1].waitState((s) => s.members[1]?.leader === true);
    expect(st.members[0].leader).toBe(false);
  });

  it("passes the lead to the next member by ord when the leader leaves", async () => {
    const users = await Promise.all([0, 1, 2].map(() => createUser()));
    const { sockets } = await party(users);
    sockets[0].send({ type: "leave" });
    expect((await sockets[0].waitClosed()).code).toBe(PartyCloseCode.Left);
    const st = await sockets[2].waitState((s) => s.members.length === 2);
    expect(st.members.map((m) => [m.publicId, m.leader])).toEqual([
      [users[1].publicId, true],
      [users[2].publicId, false],
    ]);
  });

  it("wipes the room's tables when the last member leaves", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    const { id, sockets } = await party([a, b]);
    sockets[1].send({ type: "leave" });
    await sockets[1].waitClosed();
    sockets[0].send({ type: "leave" });
    await sockets[0].waitClosed();
    await sleep(50);
    const rows = await runInDurableObject(
      partyRoomStub(env, id),
      async (_r, state) => {
        const sql = state.storage.sql;
        return {
          members: sql.exec(`SELECT * FROM members`).toArray().length,
          meta: sql.exec(`SELECT * FROM meta`).toArray().length,
          kicked: sql.exec(`SELECT * FROM kicked`).toArray().length,
        };
      },
    );
    expect(rows).toEqual({ members: 0, meta: 0, kicked: 0 });
  });
});

describe("PartyRoom profile and invites", () => {
  it("broadcasts a profile skin and turns an unknown skin into null", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    const { sockets } = await party([a, b]);
    sockets[1].send({ type: "profile", skin: "arctic_grid" });
    await sockets[0].waitState((s) => s.members[1]?.skin === "arctic_grid");
    sockets[1].send({ type: "profile", skin: "no_such_skin" });
    await sockets[0].waitState((s) => s.members[1]?.skin === null);
    sockets[1].send({ type: "profile", username: "Renamed" });
    await sockets[0].waitState((s) => s.members[1]?.username === "Renamed");
  });

  it("broadcasts the hello land, maps an unknown land to null, and changes it by profile", async () => {
    const [a, b, c] = await Promise.all([
      createUser(),
      createUser(),
      createUser(),
    ]);
    const id = newPartyId();
    const lead = await PartySocket.as(a, id, "create", { land: "iceland" });
    await lead.waitState();
    const bs = await PartySocket.as(b, id, "join", { land: "atlantis" });
    let st = await lead.waitState((x) => x.members.length === 2);
    expect(st.members.map((m) => m.land)).toEqual(["iceland", null]);
    // A profile with land changes it; one without keeps it; null clears it.
    bs.send({ type: "profile", land: "hawaii" });
    await lead.waitState((x) => x.members[1]?.land === "hawaii");
    bs.send({ type: "profile", username: "Landless" });
    st = await lead.waitState((x) => x.members[1]?.username === "Landless");
    expect(st.members[1].land).toBe("hawaii");
    bs.send({ type: "profile", land: "no_such_land" });
    await lead.waitState((x) => x.members[1]?.land === null);
    bs.send({ type: "profile", land: "australia" });
    await lead.waitState((x) => x.members[1]?.land === "australia");
    bs.send({ type: "profile", land: null });
    await lead.waitState((x) => x.members[1]?.land === null);
    // A client without land (round 1): null.
    await PartySocket.as(c, id, "join");
    st = await lead.waitState((x) => x.members.length === 3);
    expect(st.members[2].land).toBeNull();
  });

  it("adds the land column to a members table from before round 2", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    const id = newPartyId();
    const stub = partyRoomStub(env, id);
    await runInDurableObject(stub, async (room, state) => {
      const sql = state.storage.sql;
      sql.exec(`DROP TABLE members`);
      sql.exec(`CREATE TABLE members (
        public_id TEXT PRIMARY KEY, user_id TEXT NOT NULL, username TEXT NOT NULL,
        skin TEXT, ready INTEGER NOT NULL DEFAULT 0, ord INTEGER NOT NULL,
        offline_since INTEGER)`);
      sql.exec(
        `INSERT INTO members (public_id, user_id, username, skin, ready, ord, offline_since)
         VALUES (?, ?, ?, NULL, 0, 1, NULL)`,
        a.publicId,
        a.id,
        a.username,
      );
      sql.exec(`INSERT INTO meta (k, v) VALUES ('leader', ?)`, a.publicId);
      // What a fresh instance's constructor does (as after a deploy).
      (room as unknown as { ensureSchema(): void }).ensureSchema();
    });
    const bs = await PartySocket.as(b, id, "join", { land: "madagascar" });
    const st = await bs.waitState((x) => x.members.length === 2);
    expect(st.members.map((m) => [m.publicId, m.land ?? null])).toEqual([
      [a.publicId, null],
      [b.publicId, "madagascar"],
    ]);
    const cols = await runInDurableObject(stub, async (_r, state) =>
      state.storage.sql
        .exec<{ name: string }>(`PRAGMA table_info(members)`)
        .toArray()
        .map((c) => c.name),
    );
    expect(cols).toContain("land");
  });

  it("delivers an invite by unique username to the target's inbox", async () => {
    const a = await createUser();
    const b = await createUser({ username: uniq("Bobby") });
    await befriend(a, b);
    const inbox = await openInbox(b);
    await inboxReady(b);
    const { id, sockets } = await party([a]);
    sockets[0].send({ type: "invite", username: b.username.toLowerCase() });
    const res = await sockets[0].waitFor("inviteResult");
    expect(res).toMatchObject({
      ok: true,
      username: b.username,
      delivery: "sent",
    });
    const got = await waitUntil(() => inbox.invites[0], 10_000, "invite");
    expect(got.type).toBe("invite");
    expect(got.invite).toMatchObject({
      partyId: id,
      fromPublicId: a.publicId,
      fromName: a.username,
    });
  });

  it("refuses an inbox socket of another account with 4401", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    const res = await upgrade(`/papi/inbox/${b.publicId}/ws`);
    const ws = res.webSocket!;
    ws.accept();
    let code: number | null = null;
    ws.addEventListener("close", (e) => {
      code = e.code;
    });
    ws.send(JSON.stringify({ type: "hello", jwt: await tokenFor(a) }));
    await waitUntil(() => code, 10_000, "close");
    expect(code).toBe(PartyCloseCode.Unauthorized);
  });

  it("answers ambiguous, not_found, held_offline, self and already_member", async () => {
    const name = uniq("Twin");
    const a = await createUser();
    const [t1, t2] = await Promise.all([
      createUser({ username: name }),
      createUser({ username: name.toUpperCase() }),
    ]);
    const off = await createUser({ username: uniq("Away") });
    const mate = await createUser();
    await befriend(a, off);
    const { sockets } = await party([a, mate]);
    const s = sockets[0];
    s.send({ type: "invite", username: name });
    const amb = await s.waitFor(
      "inviteResult",
      (m) => m.reason === "ambiguous",
    );
    expect(amb.candidates?.map((c) => c.publicId).sort()).toEqual(
      [t1.publicId, t2.publicId].sort(),
    );
    s.send({ type: "invite", username: uniq("Nobody") });
    await s.waitFor("inviteResult", (m) => m.reason === "not_found");
    // Round 2: an offline target is never refused; the invite waits in
    // their inbox until they are back on the menu.
    s.send({ type: "invite", username: off.username });
    const offline = await s.waitFor(
      "inviteResult",
      (m) => m.username === off.username,
    );
    expect(offline).toMatchObject({ ok: true, delivery: "held_offline" });
    expect(offline.reason).toBeUndefined();
    s.send({ type: "invite", publicId: a.publicId });
    await s.waitFor("inviteResult", (m) => m.reason === "self");
    s.send({ type: "invite", publicId: mate.publicId });
    await s.waitFor("inviteResult", (m) => m.reason === "already_member");
  });

  it("tells only a friend where the invite went (no presence for strangers)", async () => {
    const a = await createUser();
    const stranger = await createUser({ username: uniq("Strange") });
    const friend = await createUser({ username: uniq("Pal") });
    await befriend(a, friend);
    const inbox = await openInbox(stranger);
    await inboxReady(stranger);
    const { id, sockets } = await party([a]);
    const s = sockets[0];
    s.send({ type: "invite", username: stranger.username });
    const toStranger = await s.waitFor(
      "inviteResult",
      (m) => m.username === stranger.username,
    );
    expect(toStranger.ok).toBe(true);
    expect(toStranger.delivery).toBeUndefined();
    // Still delivered to the stranger's menu tab.
    const got = await waitUntil(() => inbox.invites[0], 10_000, "invite");
    expect(got.invite).toMatchObject({ partyId: id });
    s.send({ type: "invite", publicId: friend.publicId });
    const toFriend = await s.waitFor(
      "inviteResult",
      (m) => m.username === friend.username,
    );
    expect(toFriend).toMatchObject({ ok: true, delivery: "held_offline" });
  });

  it("drops an invite from a blocked account without telling it", async () => {
    const a = await createUser();
    const b = await createUser({ username: uniq("Blocker") });
    await env.DB.prepare(
      `INSERT INTO friend_blocks (user_id, blocked_id, created_at) VALUES (?, ?, ?)`,
    )
      .bind(b.id, a.id, Date.now())
      .run();
    const inbox = await openInbox(b);
    await inboxReady(b);
    const { sockets } = await party([a]);
    sockets[0].send({ type: "invite", username: b.username });
    const res = await sockets[0].waitFor("inviteResult");
    expect(res.ok).toBe(true);
    expect(res.delivery).toBeUndefined();
    await sleep(300);
    expect(inbox.invites).toHaveLength(0);
  });
});

describe("PartyRoom go", () => {
  it("refuses a go from a non-leader, with an unready member, and ranked at size 3", async () => {
    const users = await Promise.all([0, 1, 2].map(() => createUser()));
    const { sockets } = await party(users);
    const target = { kind: "lobby", gameID: "aNOPE00001" } as const;
    sockets[1].send({ type: "go", target });
    expect((await sockets[1].waitFor("error")).code).toBe("not_leader");
    sockets[0].send({ type: "go", target });
    expect((await sockets[0].waitFor("error")).code).toBe("not_ready");
    sockets[0].send({ type: "go", target: { kind: "ranked2v2" } });
    await sockets[0].waitFor("error", (e) => e.code === "ranked_size");
  });

  it("refuses ranked 2v2 with an unverified member", async () => {
    const a = await createUser({ verified: true });
    const b = await createUser();
    const { sockets } = await party([a, b]);
    await setReady(sockets[1], b.publicId);
    sockets[0].send({ type: "go", target: { kind: "ranked2v2" } });
    expect((await sockets[0].waitFor("error")).code).toBe("not_verified");
  });

  it("refuses an unknown lobby with lobby_not_found", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    const { sockets } = await party([a, b]);
    await setReady(sockets[1], b.publicId);
    sockets[0].send({
      type: "go",
      target: { kind: "lobby", gameID: "aNOPE00002" },
    });
    expect((await sockets[0].waitFor("error")).code).toBe("lobby_not_found");
    expect(sockets[1].of("go")).toHaveLength(0);
  });

  it("registers the party with a public team lobby and broadcasts go", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    const gameID = "aPARTY0001";
    const dir = lobbyDirectoryStub(env);
    await runInDurableObject(dir, async (_d: LobbyDirectory, state) => {
      state.storage.sql.exec(
        `INSERT INTO lobbies (game_id, type, config, created_at, starts_at) VALUES (?, 'team', ?, ?, ?)`,
        gameID,
        JSON.stringify({
          gameType: GameType.Public,
          gameMode: GameMode.Team,
          playerTeams: Quads,
          maxPlayers: 20,
        }),
        Date.now(),
        Date.now() + 60_000,
      );
    });
    const { sockets } = await party([a, b]);
    await setReady(sockets[1], b.publicId);
    sockets[0].send({ type: "go", target: { kind: "lobby", gameID } });
    for (const s of sockets) {
      const go = await s.waitFor("go");
      expect(go.target).toEqual({ kind: "lobby", gameID });
    }
    expect(sockets[0].of("go")[0].goId).toBe(sockets[1].of("go")[0].goId);
    expect(sockets[0].of("error")).toHaveLength(0);
    // Ready resets after a go.
    await sockets[0].waitState((s) => s.members.every((m) => !m.ready));
    // Another go right away is refused (each one costs RPCs and a seat hold).
    await setReady(sockets[1], b.publicId);
    sockets[0].send({ type: "go", target: { kind: "lobby", gameID } });
    expect((await sockets[0].waitFor("error")).code).toBe("rate_limited");
    expect(sockets[1].of("go")).toHaveLength(1);
  });
});

describe("party abuse limits", () => {
  it("caps an account's invites across all its parties", async () => {
    const a = await createUser();
    const inbox = userInboxStub(env, a.publicId);
    for (let i = 0; i < INVITES_PER_WINDOW; i++) {
      expect(await inbox.spend("invite")).toBe(0);
    }
    expect(await inbox.spend("invite")).toBeGreaterThan(0);
    // A party the account opens now can't invite either.
    const { sockets } = await party([a]);
    const target = await createUser({ username: uniq("Target") });
    sockets[0].send({ type: "invite", username: target.username });
    expect((await sockets[0].waitFor("inviteResult")).reason).toBe(
      "rate_limited",
    );
  });

  it("caps an account's party creations", async () => {
    const a = await createUser();
    const inbox = userInboxStub(env, a.publicId);
    for (let i = 0; i < CREATES_PER_WINDOW; i++) {
      expect(await inbox.spend("create")).toBe(0);
    }
    const s = await PartySocket.as(a, newPartyId(), "create");
    expect((await s.waitClosed()).code).toBe(PartyCloseCode.RateLimited);
  });

  it("shows one invite per party and caps the toasts a target gets", async () => {
    const b = await createUser();
    const inbox = await openInbox(b);
    await inboxReady(b);
    const stub = userInboxStub(env, b.publicId);
    const invite = (partyId: string) => ({
      partyId,
      fromName: "x",
      fromPublicId: "abcdef",
      at: Date.now(),
    });
    const first = newPartyId();
    expect(await stub.notify(invite(first))).toBe(true);
    expect(await stub.notify(invite(first))).toBe(true);
    for (let i = 0; i < TARGET_INVITES_PER_MINUTE + 2; i++) {
      expect(await stub.notify(invite(newPartyId()))).toBe(true);
    }
    await sleep(100);
    expect(inbox.invites).toHaveLength(TARGET_INVITES_PER_MINUTE);
  });
});
