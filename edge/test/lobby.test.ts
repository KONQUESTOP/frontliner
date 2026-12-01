// WP5: the LobbyDirectory (virtual public lobbies, the /lobbies feed, the
// live-room registry) and the Matchmaking queues.

import { RankedType } from "@openfront/engine-api/game/GameTypes";
import { CloseCode, CloseReason } from "@openfront/shared/CloseCodes";
import { env, listDurableObjectIds, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  gameRoomStub,
  lobbyDirectoryStub,
  matchmakingStub,
} from "../src/core/contracts";
import type { GameRoom } from "../src/game/GameRoom";
import { UNJOINED_MS } from "../src/game/GameRoom";
import {
  type LobbyDirectory,
  MAX_MATERIALIZE_PER_IP,
  QUEUED_LOBBIES_PER_TYPE,
} from "../src/lobby/LobbyDirectory";
import {
  canEverMatch,
  findMatch,
  KEEPALIVE_ALARM_MS,
  PAIR_ALARM_MS,
  pairIntervalMs,
  pairKey,
  samePartyPairs,
} from "../src/lobby/Matchmaking";
import {
  GameSocket,
  LobbySocket,
  MatchSocket,
  sleep,
  waitUntil,
} from "./gameClient";
import { createUser, tokenFor } from "./helpers";

vi.setConfig({ testTimeout: 60_000 });

const closers: { close(): void }[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) c.close();
  await sleep(100);
});

async function roomIds(): Promise<Set<string>> {
  const ids = await listDurableObjectIds(env.GAME_ROOM);
  return new Set(ids.map((id) => id.toString()));
}

function directoryState() {
  return runInDurableObject(
    lobbyDirectoryStub(env),
    async (_d: LobbyDirectory, state) => ({
      lobbies: state.storage.sql
        .exec(`SELECT game_id, materialized, starts_at FROM lobbies`)
        .toArray(),
      alarm: await state.storage.getAlarm(),
    }),
  );
}

describe("LobbyDirectory", () => {
  it("keeps four lobbies per public mode: one counting down and three queued", async () => {
    expect(QUEUED_LOBBIES_PER_TYPE).toBe(4);
    const feed = await LobbySocket.open("/lobbies");
    closers.push(feed);
    const full = await waitUntil(
      () => {
        const f = feed.lastFull();
        return f &&
          (["ffa", "team", "special"] as const).every(
            (t) => (f.games[t]?.length ?? 0) === QUEUED_LOBBIES_PER_TYPE,
          )
          ? f
          : undefined;
      },
      10_000,
      "four lobbies per mode",
    );
    for (const type of ["ffa", "team", "special"] as const) {
      const list = full.games[type] ?? [];
      // Exactly one is at the front with a countdown; the rest wait.
      expect(list.filter((l) => l.startsAt !== undefined)).toHaveLength(1);
    }
  });

  it("lists virtual lobbies, makes no room before a join, and the countdown starts the game", async () => {
    const before = await roomIds();
    const feed = await LobbySocket.open("/lobbies");
    closers.push(feed);
    const full = await waitUntil(() => feed.lastFull(), 10_000, "full frame");
    const ffa = full.games.ffa ?? [];
    expect(ffa.length).toBeGreaterThanOrEqual(1);
    expect(full.games.team?.length).toBeGreaterThanOrEqual(1);
    expect(full.games.special?.length).toBeGreaterThanOrEqual(1);
    const front = ffa.find((l) => l.startsAt !== undefined)!;
    expect(front.startsAt).toBeGreaterThan(Date.now());
    expect(front.gameConfig?.gameType).toBe("Public");

    // Virtual: no GameRoom exists for any listed lobby yet.
    const listed = Object.values(full.games)
      .flat()
      .map((l) => env.GAME_ROOM.idFromName(l.gameID).toString());
    const after = await roomIds();
    for (const id of listed) {
      expect(before.has(id) || !after.has(id)).toBe(true);
    }

    // The first join materializes the room and the feed counts the player.
    const user = await createUser();
    const s = await GameSocket.open(front.gameID, "198.51.100.200");
    closers.push(s);
    s.join(front.gameID, await tokenFor(user), "joiner");
    await s.waitFor("lobby_info");
    expect(await gameRoomStub(env, front.gameID).exists()).toBe(true);
    await waitUntil(
      () =>
        feed.messages.some(
          (m) =>
            (m.type === "counts" && m.counts[front.gameID] === 1) ||
            (m.type === "full" &&
              m.games.ffa?.some(
                (l) => l.gameID === front.gameID && l.numClients === 1,
              )),
        ),
      10_000,
      "count update",
    );

    // The countdown (5 s in dev) starts the game with no host.
    const start = await s.waitFor("start", 20_000);
    expect(start.gameStartInfo.players.length).toBe(1);
    // The started lobby leaves the list and a new one takes the front.
    await waitUntil(
      () => {
        const f = feed.lastFull();
        return (
          f !== undefined &&
          !(f.games.ffa ?? []).some((l) => l.gameID === front.gameID) &&
          (f.games.ffa ?? []).some((l) => l.startsAt !== undefined)
        );
      },
      15_000,
      "next ffa lobby",
    );

    const live = await lobbyDirectoryStub(env).live();
    expect(live.rooms.some((r) => r.gameId === front.gameID)).toBe(true);
    const budget = await lobbyDirectoryStub(env).budget();
    expect(budget.roomsCreated).toBeGreaterThanOrEqual(1);

    await runInDurableObject(
      gameRoomStub(env, front.gameID),
      async (room: GameRoom) => {
        await (room as unknown as { gs: { end(): Promise<void> } }).gs.end();
      },
    );
    await waitUntil(
      async () => !(await gameRoomStub(env, front.gameID).exists()),
      10_000,
      "room ended",
    );
    await waitUntil(
      async () =>
        !(await lobbyDirectoryStub(env).live()).rooms.some(
          (r) => r.gameId === front.gameID,
        ),
      10_000,
      "room deregistered",
    );
  });

  it("keeps queued lobbies but idles the alarm when the last subscriber leaves", async () => {
    const feed = await LobbySocket.open("/w0/lobbies");
    const full = await waitUntil(() => feed.lastFull(), 10_000, "full frame");
    const watching = await directoryState();
    expect(watching.lobbies.length).toBeGreaterThan(0);
    expect(watching.alarm).not.toBeNull();
    feed.close();
    await waitUntil(
      async () => (await directoryState()).alarm === null,
      10_000,
      "directory idle",
    );
    // The same lobbies are still there (no delete + re-create per visit), so
    // a lobby picked just before the feed closed can still be joined.
    const idle = await directoryState();
    expect(idle.lobbies.length).toBe(watching.lobbies.length);
    const queued = Object.values(full.games)
      .flat()
      .find((g) => g.startsAt === undefined);
    expect(queued).toBeDefined();
    expect(
      await lobbyDirectoryStub(env).lobbyInfo(queued!.gameID),
    ).not.toBeNull();
    // An id that never existed is still a miss (no room is created for it).
    const miss = await lobbyDirectoryStub(env).materialize("aNOPE00000");
    expect(miss).toEqual({ ok: false, reason: "unknown" });
  });
});

describe("LobbyDirectory materialization limits", () => {
  it("limits materializations per IP, and an unjoined room goes back to virtual uncharged", async () => {
    const feed = await LobbySocket.open("/lobbies");
    closers.push(feed);
    const full = await waitUntil(() => feed.lastFull(), 10_000, "full frame");
    // A queued lobby (no countdown yet), so it cannot start mid-test.
    const lobby = Object.values(full.games)
      .flat()
      .find((l) => l.startsAt === undefined)!;
    expect(lobby).toBeDefined();
    const dir = lobbyDirectoryStub(env);
    const ip = "203.0.113.250";
    await runInDurableObject(dir, async (_d: LobbyDirectory, state) => {
      for (let i = 0; i < MAX_MATERIALIZE_PER_IP; i++) {
        state.storage.sql.exec(
          `INSERT INTO materializers (ip, at) VALUES (?, ?)`,
          ip,
          Date.now(),
        );
      }
    });
    const roomId = env.GAME_ROOM.idFromName(lobby.gameID).toString();
    try {
      // The IP's window is full: no room is made for its upgrade.
      expect(await dir.route(lobby.gameID, ip)).toBe(false);
      expect(await roomIds()).not.toContain(roomId);

      const budgetOf = () =>
        runInDurableObject(dir, async (d: LobbyDirectory, state) => {
          // Requests are counted in memory and written in batches.
          (d as unknown as { flushOtherRequests(): void }).flushOtherRequests();
          return state.storage.sql
            .exec<{ rooms_created: number; other_requests: number }>(
              `SELECT rooms_created, other_requests FROM budget ORDER BY day DESC LIMIT 1`,
            )
            .one();
        });
      const before = await budgetOf();
      const listedBefore = new Set(
        (await directoryState()).lobbies.map((l) => l.game_id as string),
      );
      const createdAtOf = (id: string) =>
        runInDurableObject(
          dir,
          async (_d: LobbyDirectory, st) =>
            st.storage.sql
              .exec<{ created_at: number }>(
                `SELECT created_at FROM lobbies WHERE game_id = ?`,
                id,
              )
              .toArray()[0]?.created_at,
        );
      const originalCreatedAt = await createdAtOf(lobby.gameID);
      expect(await dir.route(lobby.gameID, "203.0.113.251")).toBe(true);
      const room = gameRoomStub(env, lobby.gameID);
      expect(await room.exists()).toBe(true);
      // Nobody joins: the room ends, and the lobby stays listed (virtual,
      // under a new id) instead of vanishing.
      await runInDurableObject(room, async (r: GameRoom) => {
        const x = r as unknown as { initAt: number; tick(): void };
        x.initAt -= UNJOINED_MS + 1;
        x.tick();
      });
      const state = await waitUntil(
        async () => {
          const s = await directoryState();
          const ids = s.lobbies.map((l) => l.game_id);
          return !ids.includes(lobby.gameID) &&
            !(await dir.hasRoom(lobby.gameID))
            ? s
            : null;
        },
        10_000,
        "lobby recycled",
      );
      const fresh = state.lobbies.filter(
        (l) => !listedBefore.has(l.game_id as string),
      );
      expect(state.lobbies.length).toBe(listedBefore.size);
      expect(fresh).toHaveLength(1);
      expect(fresh[0].materialized).toBe(0);
      // The same lobby (its place in the queue), not a top-up.
      expect(await createdAtOf(fresh[0].game_id as string)).toBe(
        originalCreatedAt,
      );
      // Charged as a few requests, not as a room.
      const after = await budgetOf();
      expect(after.rooms_created).toBe(before.rooms_created);
      expect(after.other_requests).toBeGreaterThan(before.other_requests);
    } finally {
      await runInDurableObject(dir, async (_d: LobbyDirectory, state) => {
        state.storage.sql.exec(`DELETE FROM materializers WHERE ip = ?`, ip);
      });
    }
  });
});

describe("findMatch", () => {
  const now = 100_000;
  it("pairs 1v1 by Elo within a window that widens with the wait", () => {
    const q = [
      { publicId: "a", elo: 1000, joinedAt: now },
      { publicId: "b", elo: 1500, joinedAt: now },
    ];
    expect(findMatch("1v1", q, now)).toBeNull();
    // After 60 s the window is 100 + 600 = 700 wide.
    expect(findMatch("1v1", q, now + 60_000)).toEqual({
      teams: [["a"], ["b"]],
    });
    const close = [...q, { publicId: "c", elo: 1050, joinedAt: now + 1 }];
    expect(findMatch("1v1", close, now)).toEqual({ teams: [["a"], ["c"]] });
  });

  it("never pairs two players from one network (audit #4)", () => {
    const q = [
      { publicId: "a", elo: 1000, joinedAt: now, ipGroup: "g1" },
      { publicId: "b", elo: 1000, joinedAt: now, ipGroup: "g1" },
    ];
    expect(findMatch("1v1", q, now + 600_000)).toBeNull();
    const withC = [
      ...q,
      { publicId: "c", elo: 1400, joinedAt: now, ipGroup: "g2" },
    ];
    expect(findMatch("1v1", withC, now + 60_000)).toEqual({
      teams: [["a"], ["c"]],
    });
  });

  it("balances 2v2 and groups clan wars by clan", () => {
    const q = [1400, 1000, 1100, 1300].map((elo, i) => ({
      publicId: `p${i}`,
      elo,
      joinedAt: now + i,
    }));
    expect(findMatch("2v2", q, now + 120_000)).toEqual({
      teams: [
        ["p0", "p1"],
        ["p3", "p2"],
      ],
    });
    const cw = [
      { publicId: "w1", elo: 1000, joinedAt: now, clanTag: "WOLF" },
      { publicId: "b1", elo: 1000, joinedAt: now + 1, clanTag: "BEAR" },
      { publicId: "w2", elo: 1000, joinedAt: now + 2, clanTag: "WOLF" },
    ];
    expect(findMatch("clanwars", cw, now)).toBeNull();
    const cw2 = [
      ...cw,
      { publicId: "b2", elo: 1000, joinedAt: now + 3, clanTag: "BEAR" },
    ];
    expect(findMatch("clanwars", cw2, now)).toEqual({
      teams: [
        ["w1", "w2"],
        ["b1", "b2"],
      ],
      clanTags: ["WOLF", "BEAR"],
    });
  });
});

describe("findMatch networks and cadence", () => {
  const now = 100_000;
  const p = (
    publicId: string,
    ipGroup?: string,
    clanTag?: string,
    elo = 1000,
    at = 0,
  ) => ({ publicId, elo, joinedAt: now + at, ipGroup, clanTag });

  it("never puts two players of one network in a 2v2, on either side", () => {
    // b and c share a network; neither is a's.
    const q = [p("a", "g1"), p("b", "g2"), p("c", "g2"), p("d", "g3")];
    expect(findMatch("2v2", q, now + 60_000)).toBeNull();
    const withE = [...q, p("e", "g4", undefined, 1000, 5)];
    const match = findMatch("2v2", withE, now + 60_000);
    expect(match).not.toBeNull();
    const four = match!.teams.flat();
    expect(four).toHaveLength(4);
    expect(four.includes("b") && four.includes("c")).toBe(false);
  });

  it("skips a clan pair that shares a network across the two clans", () => {
    const cw = [
      p("w1", "home", "WOLF"),
      p("w2", "g2", "WOLF"),
      p("b1", "home", "BEAR"),
      p("b2", "g3", "BEAR"),
    ];
    // One person on "home" in both clans: no match.
    expect(findMatch("clanwars", cw, now)).toBeNull();
    // A third BEAR member lets BEAR field a team without the shared network.
    const cw2 = [...cw, p("b3", "g4", "BEAR", 1000, 3)];
    expect(findMatch("clanwars", cw2, now)).toEqual({
      teams: [
        ["w1", "w2"],
        ["b2", "b3"],
      ],
      clanTags: ["WOLF", "BEAR"],
    });
    // Or a third clan, paired with WOLF instead.
    const cw3 = [...cw, p("f1", "g5", "FOX", 1000, 4), p("f2", "g6", "FOX")];
    expect(findMatch("clanwars", cw3, now)?.clanTags).toEqual(["WOLF", "FOX"]);
  });

  it("only runs a pairing alarm when a match is possible, backing off", () => {
    expect(canEverMatch("1v1", [p("a")])).toBe(false);
    expect(canEverMatch("1v1", [p("a"), p("b")])).toBe(true);
    expect(canEverMatch("2v2", [p("a"), p("b"), p("c")])).toBe(false);
    expect(canEverMatch("2v2", [p("a"), p("b"), p("c"), p("d")])).toBe(true);
    const oneClan = [p("w1", undefined, "WOLF"), p("w2", undefined, "WOLF")];
    expect(canEverMatch("clanwars", oneClan)).toBe(false);
    expect(
      canEverMatch("clanwars", [
        ...oneClan,
        p("b1", undefined, "BEAR"),
        p("b2", undefined, "BEAR"),
      ]),
    ).toBe(true);
    expect(pairIntervalMs(0)).toBe(PAIR_ALARM_MS);
    expect(pairIntervalMs(60_000)).toBe(PAIR_ALARM_MS + 3_000);
    expect(pairIntervalMs(10 * 60_000)).toBe(KEEPALIVE_ALARM_MS);
    // Under the client's 15 s silence watchdog.
    expect(KEEPALIVE_ALARM_MS).toBeLessThan(15_000);
  });
});

describe("Matchmaking", () => {
  it("matches two accounts queuing 1v1 into a ranked room", async () => {
    const [u1, u2] = await Promise.all([
      createUser({ verified: true }),
      createUser({ verified: true }),
    ]);
    const m1 = await MatchSocket.open("1v1", "198.51.100.210");
    const m2 = await MatchSocket.open("1v1", "203.0.113.211");
    closers.push(m1, m2);
    m1.join(await tokenFor(u1));
    await waitUntil(
      () => m1.messages.find((m) => m.type === "queue-size"),
      10_000,
      "queue-size",
    );
    expect(await matchmakingStub(env, "1v1").queueSize()).toEqual({
      count: 1,
      clanCount: 0,
    });
    m2.join(await tokenFor(u2));
    const a1 = await waitUntil(() => m1.assignment(), 10_000, "assignment 1");
    const a2 = await waitUntil(() => m2.assignment(), 10_000, "assignment 2");
    expect(a1.gameId).toBe(a2.gameId);

    const room = gameRoomStub(env, a1.gameId);
    const info = await room.info();
    expect(info?.gameConfig?.rankedType).toBe(RankedType.OneVOne);
    const summary = await room.summary();
    expect(summary?.origin).toBe("matchmaking");
    const allowed = await runInDurableObject(room, async (r: GameRoom) => {
      const gs = (
        r as unknown as {
          gs: { gameConfig: { allowedPublicIds?: string[] } };
        }
      ).gs;
      return gs.gameConfig.allowedPublicIds;
    });
    expect(new Set(allowed)).toEqual(new Set([u1.publicId, u2.publicId]));
    expect(await matchmakingStub(env, "1v1").queueSize()).toEqual({
      count: 0,
      clanCount: 0,
    });

    // Both players join the room within the deadline and the match starts.
    const s1 = await GameSocket.open(a1.gameId, "198.51.100.210");
    const s2 = await GameSocket.open(a1.gameId, "203.0.113.211");
    closers.push(s1, s2);
    s1.join(a1.gameId, await tokenFor(u1), "ranked1");
    s2.join(a1.gameId, await tokenFor(u2), "ranked2");
    const start = await s1.waitFor("start", 20_000);
    expect(start.gameStartInfo.config.rankedType).toBe(RankedType.OneVOne);
    await runInDurableObject(room, async (r: GameRoom) => {
      await (r as unknown as { gs: { end(): Promise<void> } }).gs.end();
    });
  });

  it("refuses a guest and closes it", async () => {
    const m = await MatchSocket.open("2v2");
    closers.push(m);
    m.join(crypto.randomUUID());
    const closed = await waitUntil(() => m.closed, 10_000, "close");
    expect(closed.code).toBe(CloseCode.Unauthorized);
  });

  it("refuses a signed-in Member that is not Verified (4103 NotTrusted)", async () => {
    for (const mode of ["1v1", "2v2", "clanwars"]) {
      const u = await createUser();
      const m = await MatchSocket.open(mode, "198.51.100.230");
      closers.push(m);
      m.join(await tokenFor(u));
      const closed = await waitUntil(() => m.closed, 10_000, "close");
      expect(closed.code).toBe(CloseCode.NotTrusted);
      expect(closed.reason).toBe(CloseReason.NotTrusted);
    }
    expect(await matchmakingStub(env, "1v1").queueSize()).toMatchObject({
      count: 0,
    });
  });

  it("refuses a Verified account that was later flagged", async () => {
    const u = await createUser({ verified: true });
    await env.DB.prepare(`UPDATE users SET role = 'flagged' WHERE id = ?`)
      .bind(u.id)
      .run();
    const m = await MatchSocket.open("1v1", "198.51.100.231");
    closers.push(m);
    m.join(await tokenFor(u));
    const closed = await waitUntil(() => m.closed, 10_000, "close");
    expect(closed.code).toBe(CloseCode.NotTrusted);
  });
});

describe("findMatch premade 2v2 parties", () => {
  const now = 100_000;
  const solo = (publicId: string, elo = 1000, at = 0, ipGroup?: string) => ({
    publicId,
    elo,
    joinedAt: now + at,
    ipGroup,
  });
  const member = (
    publicId: string,
    partyId: string,
    partyMembers: string[],
    elo = 1000,
    at = 0,
    ipGroup?: string,
  ) => ({
    ...solo(publicId, elo, at, ipGroup),
    partyId,
    partyMembers,
  });
  const duo = (
    a: string,
    b: string,
    id: string,
    at = 0,
    elos: [number, number] = [1000, 1000],
    ipGroup?: string,
  ) => [
    member(a, id, [a, b], elos[0], at, ipGroup),
    member(b, id, [a, b], elos[1], at + 1, ipGroup),
  ];

  it("keeps a party together against another party", () => {
    // The two strongest and the two weakest would be split by Elo balance.
    const q = [
      ...duo("a", "b", "P1", 0, [1300, 900]),
      ...duo("c", "d", "P2", 5, [1150, 1050]),
    ];
    expect(findMatch("2v2", q, now + 60_000)).toEqual({
      teams: [
        ["a", "b"],
        ["c", "d"],
      ],
    });
  });

  it("keeps a party together against the two nearest solos", () => {
    const q = [
      ...duo("a", "b", "P1", 0, [1100, 1100]),
      solo("far", 600, 1),
      solo("s1", 1090, 2),
      solo("s2", 1120, 3),
      solo("s3", 1300, 4),
    ];
    expect(findMatch("2v2", q, now)).toEqual({
      teams: [
        ["a", "b"],
        ["s1", "s2"],
      ],
    });
  });

  it("does not pair an incomplete party", () => {
    const q = [
      member("a", "P1", ["a", "b"]),
      solo("c", 1000, 1),
      solo("d", 1000, 2),
      solo("e", 1000, 3),
    ];
    expect(findMatch("2v2", q, now + 60_000)).toBeNull();
    expect(canEverMatch("2v2", q)).toBe(false);
    // Its partner arrives: now a match.
    const full = [...q, member("b", "P1", ["a", "b"], 1000, 4)];
    expect(findMatch("2v2", full, now + 60_000)?.teams[0]).toEqual(["a", "b"]);
  });

  it("lets one party share a network, but not across teams", () => {
    const q = [
      ...duo("a", "b", "P1", 0, [1000, 1000], "home"),
      solo("c", 1000, 2, "g2"),
      solo("d", 1000, 3, "g3"),
    ];
    expect(findMatch("2v2", q, now)).toEqual({
      teams: [
        ["a", "b"],
        ["c", "d"],
      ],
    });
    // An opponent on the party's network is never paired with it.
    const cross = [
      ...duo("a", "b", "P1", 0, [1000, 1000], "home"),
      solo("c", 1000, 2, "home"),
      solo("d", 1000, 3, "g3"),
    ];
    expect(findMatch("2v2", cross, now + 600_000)).toBeNull();
    const withE = [...cross, solo("e", 1000, 4, "g4")];
    expect(findMatch("2v2", withE, now)).toEqual({
      teams: [
        ["a", "b"],
        ["d", "e"],
      ],
    });
    // Party against party: a shared network across the two is refused.
    const twoParties = [
      ...duo("a", "b", "P1", 0, [1000, 1000], "home"),
      ...duo("c", "d", "P2", 2, [1000, 1000], "home"),
    ];
    expect(findMatch("2v2", twoParties, now + 600_000)).toBeNull();
  });

  it("ignores the rematch cooldown inside a party, not across teams", () => {
    const q = [...duo("a", "b", "P1"), solo("c", 1000, 2), solo("d", 1000, 3)];
    expect(findMatch("2v2", q, now, new Set([pairKey("a", "b")]))).toEqual({
      teams: [
        ["a", "b"],
        ["c", "d"],
      ],
    });
    expect(findMatch("2v2", q, now, new Set([pairKey("a", "c")]))).toBeNull();
    // Teammates from one party are not remembered as a pairing.
    expect(samePartyPairs(q, ["a", "b", "c", "d"])).toEqual(
      new Set([pairKey("a", "b")]),
    );
  });

  it("canEverMatch counts solos and complete parties as units", () => {
    const party = duo("a", "b", "P1");
    const party2 = duo("c", "d", "P2", 5);
    expect(canEverMatch("2v2", party)).toBe(false);
    expect(canEverMatch("2v2", [...party, solo("x")])).toBe(false);
    expect(canEverMatch("2v2", [...party, solo("x"), solo("y")])).toBe(true);
    expect(canEverMatch("2v2", [...party, ...party2])).toBe(true);
    expect(
      canEverMatch("2v2", [party[0], solo("x"), solo("y"), solo("z")]),
    ).toBe(false);
  });
});

describe("Matchmaking premade 2v2 parties", () => {
  const partyFrame = (jwt: string, party: string) =>
    JSON.stringify({ type: "join", jwt, party });

  it("registerParty refuses a wrong size or queue", async () => {
    const [u1, u2, u3] = await Promise.all([
      createUser({ verified: true }),
      createUser({ verified: true }),
      createUser({ verified: true }),
    ]);
    const partyId = "SizeParty0000001";
    expect(
      await matchmakingStub(env, "2v2").registerParty({
        partyId,
        publicIds: [u1.publicId, u2.publicId, u3.publicId],
        mode: "2v2",
      }),
    ).toEqual({ ok: false, reason: "size" });
    expect(
      await matchmakingStub(env, "1v1").registerParty({
        partyId,
        publicIds: [u1.publicId, u2.publicId],
        mode: "2v2",
      }),
    ).toEqual({ ok: false, reason: "mode" });
  });

  it("closes a join frame with an unregistered party, or a party outside 2v2", async () => {
    const u = await createUser({ verified: true });
    const m = await MatchSocket.open("2v2", "198.51.100.240");
    closers.push(m);
    m.ws.send(partyFrame(await tokenFor(u), "NoSuchParty00001"));
    const closed = await waitUntil(() => m.closed, 10_000, "close");
    expect(closed.code).toBe(CloseCode.BadRequest);

    const m1 = await MatchSocket.open("1v1", "198.51.100.241");
    closers.push(m1);
    m1.ws.send(partyFrame(await tokenFor(u), "NoSuchParty00001"));
    const closed1 = await waitUntil(() => m1.closed, 10_000, "close 1v1");
    expect(closed1.code).toBe(CloseCode.BadRequest);
  });

  it("matches a registered party against two solos, on one team", async () => {
    const [a, b, c, d] = await Promise.all([
      createUser({ verified: true }),
      createUser({ verified: true }),
      createUser({ verified: true }),
      createUser({ verified: true }),
    ]);
    const partyId = "DuoParty00000001";
    expect(
      await matchmakingStub(env, "2v2").registerParty({
        partyId,
        publicIds: [a.publicId, b.publicId],
        mode: "2v2",
      }),
    ).toEqual({ ok: true });
    // One network for the party: allowed inside a party.
    const ma = await MatchSocket.open("2v2", "198.51.100.250");
    const mb = await MatchSocket.open("2v2", "198.51.100.250");
    const mc = await MatchSocket.open("2v2", "203.0.113.251");
    const md = await MatchSocket.open("2v2", "192.0.2.252");
    closers.push(ma, mb, mc, md);
    ma.ws.send(partyFrame(await tokenFor(a), partyId));
    mc.join(await tokenFor(c));
    md.join(await tokenFor(d));
    await waitUntil(
      async () =>
        (await matchmakingStub(env, "2v2").queueSize()).count === 3
          ? true
          : undefined,
      10_000,
      "three queued",
    );
    // a's partner isn't queued yet: no match.
    await sleep(200);
    expect(ma.assignment()).toBeUndefined();
    expect(mc.assignment()).toBeUndefined();
    mb.ws.send(partyFrame(await tokenFor(b), partyId));
    const assigned = await Promise.all(
      [ma, mb, mc, md].map((m, i) =>
        waitUntil(() => m.assignment(), 10_000, `assignment ${i}`),
      ),
    );
    const gameId = assigned[0].gameId;
    for (const x of assigned) expect(x.gameId).toBe(gameId);
    const room = gameRoomStub(env, gameId);
    const teams = await runInDurableObject(room, async (r: GameRoom) => {
      const gs = (
        r as unknown as {
          gs: { matchmakingTeams: string[][]; end(): Promise<void> };
        }
      ).gs;
      const t = gs.matchmakingTeams.map((team) => [...team].sort());
      await gs.end();
      return t;
    });
    expect(teams).toContainEqual([a.publicId, b.publicId].sort());
    expect(teams).toContainEqual([c.publicId, d.publicId].sort());
  });

  it("GameRoom.registerParty is not_found for a room that isn't live", async () => {
    expect(
      await gameRoomStub(env, "NoRoomHere").registerParty({
        partyId: "NoRoomParty00001",
        publicIds: ["aaaaaa", "bbbbbb"],
      }),
    ).toEqual({ ok: false, reason: "not_found" });
  });
});
