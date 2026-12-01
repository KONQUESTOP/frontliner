// WP5: the GameRoom Durable Object running the reused GameServer, driven
// through the Worker's /w0 socket with the real binary wire.

import { CloseCode, CloseReason } from "@openfront/shared/CloseCodes";
import type { GameInfo } from "@openfront/shared/WireSchemas";
import {
  env,
  listDurableObjectIds,
  runInDurableObject,
  SELF,
} from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { gameRoomStub, lobbyDirectoryStub } from "../src/core/contracts";
import type { GameRoom } from "../src/game/GameRoom";
import {
  gunzipText,
  MAX_LOBBY_MS,
  MAX_PENDING_PER_IP,
  MAX_PRE_JOIN_FRAMES,
  MAX_SOLO_GAME_MS,
  PRE_JOIN_TIMEOUT_MS,
  UNJOINED_MS,
} from "../src/game/GameRoom";
import {
  DAILY_ROOM_SECONDS_BUDGET,
  type LobbyDirectory,
} from "../src/lobby/LobbyDirectory";
import { BASE, GameSocket, sleep, waitUntil } from "./gameClient";
import { authHeaders, createUser, tokenFor, type TestUser } from "./helpers";

vi.setConfig({ testTimeout: 60_000 });

const open: GameSocket[] = [];
let createIp = 0;
const rooms: string[] = [];

async function socket(gameID: string, ip: string): Promise<GameSocket> {
  const s = await GameSocket.open(gameID, ip);
  open.push(s);
  return s;
}

async function createPrivateGame(
  token: string,
  body: unknown = {},
): Promise<GameInfo & { workerPath: string }> {
  const res = await SELF.fetch(`${BASE}/api/create_game`, {
    method: "POST",
    headers: {
      ...authHeaders(token),
      "content-type": "application/json",
      // create_game is limited to 10 a minute per IP.
      "cf-connecting-ip": `10.9.${++createIp}.1`,
    },
    body: JSON.stringify(body),
  });
  expect(res.status).toBe(200);
  const info = (await res.json()) as GameInfo & { workerPath: string };
  rooms.push(info.gameID);
  return info;
}

/** Ends the room's game the way GameManager's tick would and waits for the end. */
async function endRoom(gameID: string): Promise<void> {
  const stub = gameRoomStub(env, gameID);
  await runInDurableObject(stub, async (room: GameRoom) => {
    const gs = (room as unknown as { gs: { end(): Promise<void> } | null }).gs;
    await gs?.end();
  });
  await waitUntil(async () => !(await stub.exists()), 5000, "room end").catch(
    () => undefined,
  );
}

async function startGame(host: GameSocket, players: GameSocket[]) {
  await Promise.all(players.map((p) => p.waitFor("lobby_info")));
  host.send({ type: "intent", intent: { type: "toggle_game_start_timer" } });
  return Promise.all(players.map((p) => p.waitFor("start", 15_000)));
}

afterEach(async () => {
  for (const s of open.splice(0)) s.close();
  for (const id of rooms.splice(0)) await endRoom(id);
});

let alice: TestUser;
let bob: TestUser;
let carol: TestUser;
beforeAll(async () => {
  alice = await createUser({ username: "alice" });
  bob = await createUser({ username: "bob" });
  carol = await createUser({ username: "carol" });
});

describe("create_game", () => {
  it("needs a token, refuses public games, and returns the w0 path", async () => {
    let res = await SELF.fetch(`${BASE}/api/create_game`, { method: "POST" });
    expect(res.status).toBe(400);
    res = await SELF.fetch(`${BASE}/api/create_game`, {
      method: "POST",
      headers: authHeaders("not-a-token"),
    });
    expect(res.status).toBe(401);
    const tok = await tokenFor(alice);
    res = await SELF.fetch(`${BASE}/w0/api/create_game`, {
      method: "POST",
      headers: authHeaders(tok),
      body: JSON.stringify({ gameType: "Public", gameMap: "World" }),
    });
    expect(res.status).toBe(400);

    const info = await createPrivateGame(tok);
    expect(info.workerPath).toBe("w0");
    expect(info.gameID).toMatch(/^a/);
    const exists = await SELF.fetch(
      `${BASE}/w0/api/game/${info.gameID}/exists`,
    );
    expect(await exists.json()).toEqual({ exists: true });
    const got = await SELF.fetch(`${BASE}/api/game/${info.gameID}`);
    expect(((await got.json()) as GameInfo).gameID).toBe(info.gameID);
    const missing = await SELF.fetch(`${BASE}/api/game/aZZZZZZZZZ`);
    expect(missing.status).toBe(404);
    const hb = await SELF.fetch(
      `${BASE}/api/singleplayer/abcdefghi/heartbeat`,
      {
        method: "POST",
      },
    );
    expect(hb.status).toBe(204);
  });

  it("strips rankedType from a private game (only the matchmaker makes ranked games)", async () => {
    const tok = await tokenFor(carol);
    const base = await createPrivateGame(tok);
    await endRoom(base.gameID);
    expect(base.gameConfig).toBeDefined();
    const ranked = await createPrivateGame(tok, {
      ...base.gameConfig,
      rankedType: "1v1",
    });
    expect(ranked.gameConfig?.gameType).toBe("Private");
    expect(ranked.gameConfig?.rankedType).toBeUndefined();
  });

  it("closes a socket without gameID, and one for an unknown game", async () => {
    const noId = await GameSocket.openRaw("/w0");
    open.push(noId);
    expect((await noId.waitClosed()).code).toBe(1008);
    const unknown = await socket("aQQQQQQQQQ", "198.51.100.3");
    expect((await unknown.waitClosed()).code).toBe(CloseCode.GameNotFound);
    // Neither the socket nor the lookups woke a GameRoom for it (audit #7).
    const exists = await SELF.fetch(`${BASE}/api/game/aQQQQQQQQQ/exists`);
    expect(await exists.json()).toEqual({ exists: false });
    const ids = (await listDurableObjectIds(env.GAME_ROOM)).map((id) =>
      id.toString(),
    );
    expect(ids).not.toContain(
      env.GAME_ROOM.idFromName("aQQQQQQQQQ").toString(),
    );
  });

  it("allows one open private lobby per account (audit #7)", async () => {
    const tok = await tokenFor(carol);
    const first = await createPrivateGame(tok);
    const again = await SELF.fetch(`${BASE}/api/create_game`, {
      method: "POST",
      headers: { ...authHeaders(tok), "cf-connecting-ip": "10.8.0.1" },
      body: "{}",
    });
    expect(again.status).toBe(409);
    // Once the first lobby is gone, the account may open another.
    await endRoom(first.gameID);
    await createPrivateGame(tok);
  });

  it("ends a room nobody joins within 30 s (audit #7)", async () => {
    const tok = await tokenFor(bob);
    const { gameID } = await createPrivateGame(tok);
    const stub = gameRoomStub(env, gameID);
    await runInDurableObject(stub, async (room: GameRoom) => {
      const r = room as unknown as { initAt: number; tick(): void };
      r.tick();
      expect(await room.exists()).toBe(true);
      r.initAt -= UNJOINED_MS + 1;
      r.tick();
    });
    expect(await stub.exists()).toBe(false);
  });
});

describe("a private game end to end", () => {
  it("joins, starts, ticks at ~100 ms, settles the vote and stores the game", async () => {
    const tokA = await tokenFor(alice);
    const tokB = await tokenFor(bob);
    const { gameID } = await createPrivateGame(tokA);
    const a = await socket(gameID, "198.51.100.11");
    const b = await socket(gameID, "203.0.113.12");
    a.join(gameID, tokA, "alice");
    b.join(gameID, tokB, "bob");
    const [startA, startB] = await startGame(a, [a, b]);
    expect(startA.gameStartInfo.players.length).toBe(2);
    expect(startB.myClientID).toBeDefined();

    // Turns at ~100 ms.
    await waitUntil(() => a.of("turn").length >= 25, 15_000, "25 turns");
    const times = a.of("turn").map((t) => t.at);
    const gaps = times.slice(1).map((t, i) => t - times[i]);
    gaps.sort((x, y) => x - y);
    const median = gaps[Math.floor(gaps.length / 2)];
    expect(median).toBeGreaterThanOrEqual(60);
    expect(median).toBeLessThanOrEqual(160);

    // Both IPs vote the same winner: the vote is agreed and archived.
    const winner = ["player", startA.myClientID!] as ["player", string];
    a.send({ type: "winner", winner, allPlayersStats: {} });
    b.send({ type: "winner", winner, allPlayersStats: {} });
    const row = await waitUntil(
      async () =>
        env.DB.prepare(`SELECT * FROM games WHERE game_id = ?`)
          .bind(gameID)
          .first<{ stats_agreed: number; bucket: string }>(),
      10_000,
      "games row",
    ).catch(() => null);
    const pending = await runInDurableObject(
      gameRoomStub(env, gameID),
      async (_room, state) =>
        state.storage.sql.exec(`SELECT count(*) AS n FROM archive_chunks`).one()
          .n as number,
    );
    // Either WP3's ingest stored the game, or (stub ingest) the room kept
    // the record for its alarm retries; never neither.
    expect(row !== null || pending > 0).toBe(true);
    if (row !== null) {
      const players = await env.DB.prepare(
        `SELECT user_id FROM game_players WHERE game_id = ? ORDER BY user_id`,
      )
        .bind(gameID)
        .all<{ user_id: string | null }>();
      expect(players.results.map((p) => p.user_id).sort()).toEqual(
        [alice.id, bob.id].sort(),
      );
    }

    await endRoom(gameID);
    const closedA = await a.waitClosed();
    expect(closedA.reason).toBe(CloseReason.GameEnded);
    rooms.splice(rooms.indexOf(gameID), 1);
  });

  it("lets a dropped socket rejoin and catches it up", async () => {
    const tokA = await tokenFor(alice);
    const tokB = await tokenFor(bob);
    const { gameID } = await createPrivateGame(tokA);
    const a = await socket(gameID, "198.51.100.21");
    const b = await socket(gameID, "203.0.113.22");
    a.join(gameID, tokA, "alice");
    b.join(gameID, tokB, "bob");
    const [startA] = await startGame(a, [a, b]);
    await waitUntil(() => a.of("turn").length >= 5, 10_000, "turns");
    a.close();
    await sleep(300);
    const a2 = await socket(gameID, "198.51.100.21");
    a2.send({
      type: "rejoin",
      gameID,
      lastTurn: 0,
      token: tokA,
      gitCommit: "DEV",
    });
    const again = await a2.waitFor("start");
    expect(again.myClientID).toBe(startA.myClientID);
    expect(again.turns.length).toBeGreaterThan(0);
    await waitUntil(
      () => a2.of("turn").length >= 3,
      10_000,
      "turns after rejoin",
    );
  });

  it("tells the odd client out that it desynced", async () => {
    const tokens = await Promise.all(
      [alice, bob, carol].map((u) => tokenFor(u)),
    );
    const { gameID } = await createPrivateGame(tokens[0]);
    const s = await Promise.all(
      ["198.51.100.31", "203.0.113.32", "192.0.2.33"].map((ip) =>
        socket(gameID, ip),
      ),
    );
    s.forEach((c, i) => c.join(gameID, tokens[i], `p${i}x`));
    await startGame(s[0], s);
    // A hash is for a turn the server has already sent (no future turns).
    await waitUntil(() => s[0].of("turn").length >= 11, 15_000, "11 turns");
    s[0].send({ type: "hash", turnNumber: 10, hash: 111 });
    s[1].send({ type: "hash", turnNumber: 10, hash: 111 });
    s[2].send({ type: "hash", turnNumber: 10, hash: 222 });
    const desync = await s[2].waitFor("desync", 10_000);
    expect(desync.turn).toBe(10);
    expect(desync.correctHash).toBe(111);
    expect(s[0].of("desync")).toHaveLength(0);
  });
});

describe("join checks", () => {
  it("closes a banned account with Banned (JWT role and current D1 role)", async () => {
    const tokA = await tokenFor(alice);
    const { gameID } = await createPrivateGame(tokA);
    const banned = await createUser({ role: "banned" });
    const s1 = await socket(gameID, "198.51.100.41");
    s1.join(gameID, await tokenFor(banned), "banned1");
    expect((await s1.waitClosed()).code).toBe(CloseCode.Banned);

    const later = await createUser();
    const tok = await tokenFor(later); // minted while not banned
    await env.DB.prepare(`UPDATE users SET role = 'banned' WHERE id = ?`)
      .bind(later.id)
      .run();
    const s2 = await socket(gameID, "198.51.100.42");
    s2.join(gameID, tok, "banned2");
    expect((await s2.waitClosed()).code).toBe(CloseCode.Banned);
  });

  it("closes a join wearing a skin it may not wear with CosmeticsForbidden", async () => {
    const tokA = await tokenFor(alice);
    const { gameID } = await createPrivateGame(tokA);
    const s = await socket(gameID, "198.51.100.51");
    s.join(gameID, tokA, "alice", { cosmetics: { skinName: "no_such_skin" } });
    const closed = await s.waitClosed();
    expect(closed.code).toBe(CloseCode.Forbidden);
    expect(closed.reason).toBe(CloseReason.CosmeticsForbidden);
  });

  // GAME_ENV is "dev" in this suite, where the Node server lets everyone wear
  // the battle-pass test skins (devTestSkin in src/server/Privilege.ts). The
  // edge must never: a client can put any catalog id in its join message.
  it("refuses a real catalog skin the account does not own, even in dev", async () => {
    const owner = await createUser({ username: "skinless" });
    const tok = await tokenFor(owner);
    const { gameID } = await createPrivateGame(tok);
    const s = await socket(gameID, "198.51.100.52");
    s.join(gameID, tok, "skinless", {
      cosmetics: { skinName: "inferno_vanguard" },
    });
    const closed = await s.waitClosed();
    expect(closed.code).toBe(CloseCode.Forbidden);
    expect(closed.reason).toBe(CloseReason.CosmeticsForbidden);
  });

  it("lets an account wear a skin it owns", async () => {
    const owner = await createUser({ username: "skinful" });
    await env.DB.prepare(
      `INSERT INTO owned_skins (user_id, skin_id, count, source, first_at)
       VALUES (?, 'arctic_grid', 1, 'crate', ?)`,
    )
      .bind(owner.id, Date.now())
      .run();
    const tok = await tokenFor(owner);
    const { gameID } = await createPrivateGame(tok);
    const s = await socket(gameID, "198.51.100.53");
    s.join(gameID, tok, "skinful", { cosmetics: { skinName: "arctic_grid" } });
    await s.waitFor("lobby_info");
  });

  it("refuses a guest wearing any catalog skin", async () => {
    const tokA = await tokenFor(alice);
    const { gameID } = await createPrivateGame(tokA);
    const g = await socket(gameID, "203.0.113.55");
    g.join(gameID, crypto.randomUUID(), "guest", {
      cosmetics: { skinName: "arctic_grid" },
    });
    const closed = await g.waitClosed();
    expect(closed.code).toBe(CloseCode.Forbidden);
    expect(closed.reason).toBe(CloseReason.CosmeticsForbidden);
  });

  it("drops a registered clan tag from a non-member and keeps a member's", async () => {
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO clans (tag, name, created_by, created_at) VALUES ('WOLF', 'Wolves', ?, ?)`,
      ).bind(bob.id, now),
      env.DB.prepare(
        `INSERT INTO clan_members (user_id, tag, role, joined_at) VALUES (?, 'WOLF', 'leader', ?)`,
      ).bind(bob.id, now),
    ]);
    const { clearPrivilegeCache } = await import("../src/game/privilege");
    clearPrivilegeCache();
    const tokA = await tokenFor(alice);
    const { gameID } = await createPrivateGame(tokA);
    const a = await socket(gameID, "198.51.100.61");
    const b = await socket(gameID, "203.0.113.62");
    a.join(gameID, tokA, "alice", { clanTag: "WOLF" });
    b.join(gameID, await tokenFor(bob), "bob", { clanTag: "WOLF" });
    const info = await waitUntil(
      () =>
        a
          .of("lobby_info")
          .map((m) => m.lobby)
          .reverse()
          .find((l) => (l.clients ?? []).length === 2),
      10_000,
      "both in lobby",
    );
    const byName = new Map(info.clients!.map((c) => [c.username, c.clanTag]));
    expect(byName.get("alice")).toBeNull();
    expect(byName.get("bob")).toBe("WOLF");
  });

  it("keeps a guest anonymous: no user_id credited (dev accepts the UUID)", async () => {
    const tokA = await tokenFor(alice);
    const { gameID } = await createPrivateGame(tokA);
    const a = await socket(gameID, "198.51.100.71");
    const g = await socket(gameID, "203.0.113.72");
    a.join(gameID, tokA, "alice");
    g.join(gameID, crypto.randomUUID(), "guest");
    await startGame(a, [a, g]);
    const optsAuthed = await runInDurableObject(
      gameRoomStub(env, gameID),
      async (room: GameRoom) => {
        const clients = (
          room as unknown as {
            clients: Map<string, { claims: unknown; username: string }>;
          }
        ).clients;
        return [...clients.values()].map((c) => [
          c.username,
          c.claims !== null,
        ]);
      },
    );
    expect(new Map(optsAuthed as [string, boolean][])).toEqual(
      new Map([
        ["alice", true],
        ["guest", false],
      ]),
    );
  });
});

describe("tick cost", () => {
  it("keeps endTurn's p99 under 2 ms with 8 clients", async () => {
    const users = await Promise.all(
      Array.from({ length: 8 }, (_, i) => createUser({ username: `tick${i}` })),
    );
    const tokens = await Promise.all(users.map((u) => tokenFor(u)));
    const { gameID } = await createPrivateGame(tokens[0]);
    const s = await Promise.all(
      users.map((_, i) => socket(gameID, `198.51.100.${100 + i}`)),
    );
    s.forEach((c, i) => c.join(gameID, tokens[i], `tick${i}`));
    await startGame(s[0], s);
    // ~1.5 messages per second per client while it runs.
    const pinger = setInterval(() => {
      for (const c of s) c.send({ type: "ping", sentAt: Date.now() % 1e6 });
    }, 700);
    // Enough samples that p99 is not just the slowest one (workerd's clock
    // is in whole milliseconds).
    await waitUntil(() => s[0].of("turn").length >= 150, 30_000, "150 turns");
    clearInterval(pinger);
    const stats = await runInDurableObject(
      gameRoomStub(env, gameID),
      async (room: GameRoom) => room.tickStats(),
    );
    expect(stats.samples).toBeGreaterThanOrEqual(140);
    expect(stats.p99!).toBeLessThan(2);
  });
});

describe("verifier record", () => {
  it("round-trips gzip chunks", async () => {
    const tokA = await tokenFor(alice);
    const { gameID } = await createPrivateGame(tokA);
    const stub = gameRoomStub(env, gameID);
    expect(await stub.verifierRecord()).toBeNull();
    await runInDurableObject(stub, async (room: GameRoom) => {
      const r = room as unknown as {
        putChunks(t: string, b: Uint8Array): void;
      };
      const { gzipText } = await import("../src/game/GameRoom");
      // Random hex barely compresses, so this spans several 1 MB chunks.
      const bytes = new Uint8Array(1_250_000);
      for (let i = 0; i < bytes.length; i += 65_536) {
        crypto.getRandomValues(bytes.subarray(i, i + 65_536));
      }
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0"));
      r.putChunks("turn_chunks", await gzipText(hex.join("")));
    });
    const bytes = await stub.verifierRecord();
    expect(bytes).not.toBeNull();
    expect(bytes!.length).toBeGreaterThan(1_000_000);
    expect((await gunzipText(bytes!)).length).toBe(2_500_000);
    await stub.dropVerifierRecord();
    expect(await stub.verifierRecord()).toBeNull();
  });
});

describe("room limits (gameroom security fixes)", () => {
  it("keeps a started game's slot until it ends: at most a lobby and a game per account", async () => {
    const dave = await createUser({ username: "dave" });
    const tok = await tokenFor(dave);
    const g1 = await createPrivateGame(tok);
    const s1 = await socket(g1.gameID, "198.51.100.81");
    s1.join(g1.gameID, tok, "dave");
    await startGame(s1, [s1]);
    // A lobby beside the running game is fine (the play-again flow)...
    const g2 = await createPrivateGame(tok);
    const s2 = await socket(g2.gameID, "198.51.100.82");
    s2.join(g2.gameID, tok, "dave");
    await startGame(s2, [s2]);
    // ...but two started games hold both slots.
    const third = await SELF.fetch(`${BASE}/api/create_game`, {
      method: "POST",
      headers: { ...authHeaders(tok), "cf-connecting-ip": "10.7.0.1" },
      body: "{}",
    });
    expect(third.status).toBe(409);
    await endRoom(g1.gameID);
    await createPrivateGame(tok);
  });

  it("ends a game whose second player left once it passes the solo cap (audit #13)", async () => {
    const tokA = await tokenFor(alice);
    const { gameID } = await createPrivateGame(tokA);
    const a = await socket(gameID, "198.51.100.83");
    const b = await socket(gameID, "203.0.113.84");
    a.join(gameID, tokA, "alice");
    b.join(gameID, await tokenFor(bob), "bob");
    await startGame(a, [a, b]);
    b.close();
    const stub = gameRoomStub(env, gameID);
    type Internals = {
      startedAt: number | null;
      tick(): void;
      gs: { activeClients(): readonly unknown[] };
    };
    await waitUntil(
      () =>
        runInDurableObject(stub, async (room: GameRoom) => {
          const r = room as unknown as Internals;
          return r.startedAt !== null && r.gs.activeClients().length === 1;
        }),
      10_000,
      "second player gone",
    );
    await runInDurableObject(stub, async (room: GameRoom) => {
      const r = room as unknown as Internals;
      r.startedAt! -= MAX_SOLO_GAME_MS + 1;
      r.tick();
    });
    await waitUntil(async () => !(await stub.exists()), 5000, "room end");
  });

  it("ends a lobby that never starts (audit #13)", async () => {
    const tokA = await tokenFor(alice);
    const { gameID } = await createPrivateGame(tokA);
    const a = await socket(gameID, "198.51.100.85");
    a.join(gameID, tokA, "alice");
    await a.waitFor("lobby_info");
    const stub = gameRoomStub(env, gameID);
    await runInDurableObject(stub, async (room: GameRoom) => {
      const r = room as unknown as { createdAt: number; tick(): void };
      r.tick();
      expect(await room.exists()).toBe(true);
      r.createdAt -= MAX_LOBBY_MS + 1;
      r.tick();
    });
    await waitUntil(async () => !(await stub.exists()), 5000, "room end");
  });

  it("closes a socket that sends too many frames, or none, before joining (audit #14)", async () => {
    const tokA = await tokenFor(alice);
    const { gameID } = await createPrivateGame(tokA);
    const chatty = await socket(gameID, "198.51.100.86");
    for (let i = 0; i <= MAX_PRE_JOIN_FRAMES; i++) {
      chatty.send({ type: "ping", sentAt: i });
    }
    expect((await chatty.waitClosed()).code).toBe(CloseCode.BadRequest);
    const silent = await socket(gameID, "198.51.100.87");
    const closed = await silent.waitClosed(PRE_JOIN_TIMEOUT_MS + 5000);
    expect(closed.code).toBe(CloseCode.BadRequest);
  });

  it("limits sockets one IP holds before joining outside dev (audit #14)", async () => {
    const tokA = await tokenFor(alice);
    const { gameID } = await createPrivateGame(tokA);
    const stub = gameRoomStub(env, gameID);
    type WithEnv = { env: Record<string, unknown> };
    await runInDurableObject(stub, async (room: GameRoom) => {
      const r = room as unknown as WithEnv;
      r.env = { ...r.env, GAME_ENV: "prod" };
    });
    try {
      const held = [];
      for (let i = 0; i < MAX_PENDING_PER_IP; i++) {
        held.push(await socket(gameID, "198.51.100.88"));
      }
      const extra = await socket(gameID, "198.51.100.88");
      expect((await extra.waitClosed()).code).toBe(CloseCode.TryAgainLater);
      expect(held.every((h) => h.closed === null)).toBe(true);
    } finally {
      await runInDurableObject(stub, async (room: GameRoom) => {
        const r = room as unknown as WithEnv;
        r.env = { ...r.env, GAME_ENV: "dev" };
      });
    }
  });

  it("keeps the admitted clan tag when a pre-start rejoin names a registered clan", async () => {
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO clans (tag, name, created_by, created_at) VALUES ('BEAR', 'Bears', ?, ?)`,
      ).bind(carol.id, now),
      env.DB.prepare(
        `INSERT INTO clan_members (user_id, tag, role, joined_at) VALUES (?, 'BEAR', 'leader', ?)`,
      ).bind(carol.id, now),
    ]);
    const { clearPrivilegeCache } = await import("../src/game/privilege");
    clearPrivilegeCache();
    const tokA = await tokenFor(alice);
    const { gameID } = await createPrivateGame(tokA);
    const aliceTag = (s: GameSocket) =>
      s
        .of("lobby_info")
        .map((m) => m.lobby.clients ?? [])
        .reverse()
        .map((cs) => cs.find((c) => c.username === "alice"))
        .find((c) => c !== undefined)?.clanTag;
    const a = await socket(gameID, "198.51.100.89");
    a.join(gameID, tokA, "alice");
    await a.waitFor("lobby_info");
    expect(aliceTag(a)).toBeNull();
    // A refresh may still change to a tag no clan has registered...
    const a2 = await socket(gameID, "198.51.100.89");
    a2.join(gameID, tokA, "alice", { clanTag: "ZZZ" });
    await waitUntil(() => aliceTag(a2) === "ZZZ", 10_000, "ZZZ tag");
    // ...but not to a registered clan the account is not in.
    const a3 = await socket(gameID, "198.51.100.89");
    a3.join(gameID, tokA, "alice", { clanTag: "BEAR" });
    await a3.waitFor("lobby_info");
    await sleep(300);
    expect(aliceTag(a3)).toBe("ZZZ");
  });

  it("answers ?previous= for an unknown game with 404 and wakes no room (audit #7)", async () => {
    const tok = await tokenFor(alice);
    const res = await SELF.fetch(
      `${BASE}/api/create_game?previous=aPPPPPPPPP`,
      {
        method: "POST",
        headers: { ...authHeaders(tok), "cf-connecting-ip": "10.7.0.2" },
        body: "{}",
      },
    );
    expect(res.status).toBe(404);
    const ids = (await listDurableObjectIds(env.GAME_ROOM)).map((id) =>
      id.toString(),
    );
    expect(ids).not.toContain(
      env.GAME_ROOM.idFromName("aPPPPPPPPP").toString(),
    );
  });

  it("refuses new games once the day's room-seconds budget is spent", async () => {
    const tok = await tokenFor(alice);
    const { gameID } = await createPrivateGame(tok);
    const dir = lobbyDirectoryStub(env);
    const virtualId = "aBUDGETxyz";
    // A started game bills its wall-clock time (one room reports at most a
    // day of it); a full day's budget of room-seconds stops new rooms
    // although almost no messages were sent.
    await dir.roomMessages(gameID, 0, 86_400);
    await runInDurableObject(dir, async (_d: LobbyDirectory, state) => {
      state.storage.sql.exec(
        `UPDATE budget SET room_seconds = ?`,
        DAILY_ROOM_SECONDS_BUDGET,
      );
      state.storage.sql.exec(
        `INSERT INTO lobbies (game_id, type, config, created_at) VALUES (?, 'ffa', '{}', ?)`,
        virtualId,
        Date.now(),
      );
    });
    try {
      const res = await SELF.fetch(`${BASE}/api/create_game`, {
        method: "POST",
        headers: { ...authHeaders(tok), "cf-connecting-ip": "10.7.0.3" },
        body: "{}",
      });
      expect(res.status).toBe(503);
      expect(await dir.materialize(virtualId)).toEqual({
        ok: false,
        reason: "budget",
      });
    } finally {
      await runInDurableObject(dir, async (_d: LobbyDirectory, state) => {
        state.storage.sql.exec(
          `DELETE FROM lobbies WHERE game_id = ?`,
          virtualId,
        );
        state.storage.sql.exec(`UPDATE budget SET room_seconds = 0`);
      });
    }
  });
});
