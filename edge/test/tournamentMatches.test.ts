// Tournament matches (core/tournamentMatches.ts): the host's games inside a
// tournament, real GameRoom lobbies listed only on the tournament page.

import { CloseCode, CloseReason } from "@openfront/shared/CloseCodes";
import { env, runInDurableObject, SELF } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { gameRoomStub, lobbyDirectoryStub } from "../src/core/contracts";
import { newPublicId } from "../src/core/db";
import { winnerOf } from "../src/core/tournamentMatches";
import type { GameRoom } from "../src/game/GameRoom";
import type { LobbyDirectory } from "../src/lobby/LobbyDirectory";
import { BASE, GameSocket, sleep, waitUntil } from "./gameClient";
import {
  authHeaders,
  createUser,
  hostCookieFor,
  tokenFor,
  type TestUser,
} from "./helpers";

vi.setConfig({ testTimeout: 60_000 });

const KON = "kon-quest-duos-2026";

interface Who extends TestUser {
  token: string;
  /** Admins: a Cookie header with an open host-panel session. */
  host?: string;
}

async function who(role?: "admin" | "user", username?: string): Promise<Who> {
  const u = await createUser({ role, username, verified: true });
  const host = role === "admin" ? await hostCookieFor(u) : undefined;
  return { ...u, token: await tokenFor(u), host };
}

interface Res {
  status: number;
  body: any;
  text: string;
}

async function api(
  as: Who | string | null,
  method: string,
  path: string,
  body?: unknown,
): Promise<Res> {
  const token = typeof as === "string" ? as : as?.token;
  const headers: Record<string, string> = token ? authHeaders(token) : {};
  if (typeof as === "object" && as?.host) headers.cookie = as.host;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await SELF.fetch(`${BASE}/papi/tournaments${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, text };
}

const duos = {
  gameMap: "World",
  gameMode: "Team",
  playerTeams: "Duos",
  maxPlayers: 8,
  nations: "disabled",
  bots: 0,
};

function matchBody(over: Record<string, unknown> = {}) {
  return {
    tournament: KON,
    label: "Grand Final",
    bracket: "grand_final",
    config: duos,
    ...over,
  };
}

const open: GameSocket[] = [];
const rooms: string[] = [];
let ipN = 0;

async function socket(gameID: string): Promise<GameSocket> {
  const s = await GameSocket.open(
    gameID,
    `198.51.${100 + (++ipN % 50)}.${ipN % 250}`,
  );
  open.push(s);
  return s;
}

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

afterEach(async () => {
  for (const s of open.splice(0)) s.close();
  for (const id of rooms.splice(0)) await endRoom(id).catch(() => undefined);
});

async function hostMatch(
  over: Record<string, unknown> = {},
): Promise<{ id: string; gameID: string; body: any }> {
  const res = await api(
    await who("admin"),
    "POST",
    "/admin/matches",
    matchBody(over),
  );
  expect(res.status).toBe(201);
  if (res.body.gameID) rooms.push(res.body.gameID);
  return { id: res.body.id, gameID: res.body.gameID, body: res.body };
}

/** A sign-up tournament with approved teams of accepted members. */
async function signupTournament(teams: Who[][]) {
  const now = Date.now();
  const id = newPublicId();
  await env.DB.prepare(
    `INSERT INTO tournaments (id, name, format, team_size, subs_allowed, max_teams, reg_closes_at, status, created_at, updated_at)
     VALUES (?, 'Duo Cup', 'duos', 2, 0, 8, ?, 'live', ?, ?)`,
  )
    .bind(id, now - 1000, now, now)
    .run();
  const teamIds: string[] = [];
  for (const [i, members] of teams.entries()) {
    const teamId = newPublicId();
    teamIds.push(teamId);
    await env.DB.prepare(
      `INSERT INTO tournament_teams (id, tournament_id, name, tag, captain_id, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'approved', ?, ?)`,
    )
      .bind(teamId, id, `Team ${i}x`, `TM${i}`, members[0].id, now, now)
      .run();
    for (const m of members) {
      await env.DB.prepare(
        `INSERT INTO tournament_members (team_id, tournament_id, user_id, role, state, invited_at, responded_at)
         VALUES (?, ?, ?, 'player', 'accepted', ?, ?)`,
      )
        .bind(teamId, id, m.id, now, now)
        .run();
    }
  }
  return { id, teamIds };
}

describe("tournament match authz", () => {
  it("only admins create, edit, open, start and cancel", async () => {
    const user = await who();
    expect(
      (await api(null, "POST", "/admin/matches", matchBody())).status,
    ).toBe(401);
    expect(
      (await api(user, "POST", "/admin/matches", matchBody())).status,
    ).toBe(403);
    const m = await hostMatch({ scheduledAt: Date.now() + 86_400_000 });
    expect(m.body.status).toBe("scheduled");
    for (const [method, path, body] of [
      ["PATCH", `/admin/matches/${m.id}`, { label: "Nope" }],
      ["POST", `/admin/matches/${m.id}/open`, undefined],
      ["POST", `/admin/matches/${m.id}/start`, undefined],
      ["POST", `/admin/matches/${m.id}/cancel`, undefined],
      ["GET", `/admin/matches/${m.id}/roster`, undefined],
      ["GET", `/admin/matches?tournament=${KON}`, undefined],
    ] as const) {
      expect((await api(user, method, path, body)).status).toBe(403);
      expect((await api(null, method, path, body)).status).toBe(401);
    }
    // The admin API key works too (scripts).
    const viaKey = await api(
      "test-admin-api-key",
      "PATCH",
      `/admin/matches/${m.id}`,
      {
        label: "Contender Final",
      },
    );
    expect(viaKey.status).toBe(200);
    expect(viaKey.body.label).toBe("Contender Final");
    const cancelled = await api(
      await who("admin"),
      "POST",
      `/admin/matches/${m.id}/cancel`,
    );
    expect(cancelled.body.status).toBe("cancelled");
    // Cancelled matches leave the public list; the host still sees them.
    const pub = await api(null, "GET", `/matches?tournament=${KON}`);
    expect(pub.body.matches.some((x: any) => x.id === m.id)).toBe(false);
    const host = await api(
      await who("admin"),
      "GET",
      `/admin/matches?tournament=${KON}`,
    );
    expect(host.body.matches.some((x: any) => x.id === m.id)).toBe(true);
  });

  it("rejects an unknown tournament, bad config and registered entry on a static tournament", async () => {
    const a = await who("admin");
    expect(
      (
        await api(
          a,
          "POST",
          "/admin/matches",
          matchBody({ tournament: "nope" }),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await api(
          a,
          "POST",
          "/admin/matches",
          matchBody({ config: { ...duos, gameMap: "Atlantis9" } }),
        )
      ).status,
    ).toBe(400);
    const reg = await api(
      a,
      "POST",
      "/admin/matches",
      matchBody({ entry: "registered" }),
    );
    expect(reg.status).toBe(400);
    expect(reg.body.code).toBe("no_registered_teams");
  });
});

describe("open tournament match", () => {
  it("opens a host-started lobby anyone can join, lists it, and starts on Start", async () => {
    const m = await hostMatch();
    expect(m.body.status).toBe("lobby");
    expect(m.gameID).toMatch(/^[A-Za-z0-9]{8,12}$/);

    const p1 = await who("user", "kq_one");
    const p2 = await who("user", "kq_two");
    const a = await socket(m.gameID);
    const b = await socket(m.gameID);
    a.join(m.gameID, p1.token, "kq_one");
    b.join(m.gameID, p2.token, "kq_two");
    await Promise.all([a.waitFor("lobby_info"), b.waitFor("lobby_info")]);

    const list = await waitUntil(
      async () => {
        const r = await api(null, "GET", `/matches?tournament=${KON}`);
        const x = r.body.matches.find((y: any) => y.id === m.id);
        return x?.players === 2 ? r : null;
      },
      10_000,
      "two players listed",
    );
    // No private data: no creator, no account ids, no allowlist.
    expect(list.text).not.toMatch(/created_?by/i);
    expect(list.text).not.toContain("api_key");
    expect(list.text).not.toContain(p1.publicId);
    expect(list.text).not.toContain(p1.id);
    expect(list.text).not.toContain("allowedPublicIds");

    const host = await who("admin");
    const roster = await api(host, "GET", `/admin/matches/${m.id}/roster`);
    expect(roster.body.clients.map((c: any) => c.username).sort()).toEqual([
      "kq_one",
      "kq_two",
    ]);
    expect(roster.text).not.toContain(p1.publicId);

    const started = await api(host, "POST", `/admin/matches/${m.id}/start`);
    expect(started.status).toBe(200);
    const [sa] = await Promise.all([
      a.waitFor("start", 15_000),
      b.waitFor("start", 15_000),
    ]);
    expect(sa.gameStartInfo.players.length).toBe(2);
    await waitUntil(
      async () =>
        (await api(null, "GET", `/matches/${m.id}`)).body.status === "live",
      10_000,
      "live status",
    );

    // Both vote the same winner: the result lands on the match.
    const winner = ["player", sa.myClientID!] as ["player", string];
    a.send({ type: "winner", winner, allPlayersStats: {} });
    b.send({ type: "winner", winner, allPlayersStats: {} });
    await endRoom(m.gameID);
    const done = await waitUntil(
      async () => {
        const r = await api(null, "GET", `/matches/${m.id}`);
        return r.body.status === "finished" && r.body.winner ? r.body : null;
      },
      15_000,
      "winner recorded",
    );
    expect(done.winner.kind).toBe("player");
    expect(["kq_one", "kq_two"]).toContain(done.winner.name);
    expect(done.gameID).toBeNull();
    rooms.splice(rooms.indexOf(m.gameID), 1);
  });

  it("saves the match even when its lobby cannot open, and Open works once rooms are back", async () => {
    const dir = lobbyDirectoryStub(env);
    const day = Math.floor(Date.now() / 86_400_000);
    const setSeconds = (n: number) =>
      runInDurableObject(dir, async (_d: LobbyDirectory, state) => {
        state.storage.sql.exec(
          `INSERT OR IGNORE INTO budget (day) VALUES (?)`,
          day,
        );
        state.storage.sql.exec(
          `UPDATE budget SET room_seconds = ? WHERE day = ?`,
          n,
          day,
        );
      });
    await setSeconds(1e12);
    try {
      const m = await hostMatch();
      expect(m.body.status).toBe("scheduled");
      expect(m.gameID).toBeNull();
      await setSeconds(0);
      const opened = await api(
        await who("admin"),
        "POST",
        `/admin/matches/${m.id}/open`,
      );
      expect(opened.status).toBe(200);
      expect(opened.body.status).toBe("lobby");
      rooms.push(opened.body.gameID);
    } finally {
      await setSeconds(0);
    }
  });

  it("refuses Start on an empty lobby, and a lobby nobody started goes back to scheduled", async () => {
    const m = await hostMatch();
    const host = await who("admin");
    const res = await api(host, "POST", `/admin/matches/${m.id}/start`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("match_empty");
    await endRoom(m.gameID);
    rooms.splice(rooms.indexOf(m.gameID), 1);
    const back = await waitUntil(
      async () => {
        const r = await api(null, "GET", `/matches/${m.id}`);
        return r.body.status === "scheduled" ? r.body : null;
      },
      10_000,
      "back to scheduled",
    );
    expect(back.gameID).toBeNull();
    // The host can open it again.
    const again = await api(host, "POST", `/admin/matches/${m.id}/open`);
    expect(again.status).toBe(200);
    expect(again.body.status).toBe("lobby");
    rooms.push(again.body.gameID);
  });

  // A tournament room has no lobby creator, but filling up must not start
  // it the way it starts a host-less public game: only Start does.
  async function hasStarted(gameID: string): Promise<boolean> {
    return runInDurableObject(
      gameRoomStub(env, gameID),
      async (room: GameRoom) =>
        (
          room as unknown as { gs: { hasStarted(): boolean } | null }
        ).gs?.hasStarted() ?? false,
    );
  }
  const ffa = (maxPlayers: number) => ({
    gameMap: "World",
    gameMode: "Free For All",
    maxPlayers,
    nations: "disabled",
    bots: 0,
  });

  it("a full lobby waits for Start", async () => {
    const m = await hostMatch({ config: ffa(2) });
    const s = await Promise.all([socket(m.gameID), socket(m.gameID)]);
    const ps = await Promise.all([who(), who()]);
    s.forEach((x, i) => x.join(m.gameID, ps[i].token, `kq_full${i}`));
    await Promise.all(s.map((x) => x.waitFor("lobby_info")));
    await sleep(3000);
    expect(s.some((x) => x.of("start").length > 0)).toBe(false);
    expect(await hasStarted(m.gameID)).toBe(false);
    expect((await api(null, "GET", `/matches/${m.id}`)).body.status).toBe(
      "lobby",
    );
    const host = await who("admin");
    expect(
      (await api(host, "POST", `/admin/matches/${m.id}/start`)).status,
    ).toBe(200);
    await Promise.all(s.map((x) => x.waitFor("start", 15_000)));
  });

  it("lowering max players to the current count does not start it", async () => {
    const m = await hostMatch({ config: ffa(4) });
    const s = await Promise.all([socket(m.gameID), socket(m.gameID)]);
    const ps = await Promise.all([who(), who()]);
    s.forEach((x, i) => x.join(m.gameID, ps[i].token, `kq_low${i}`));
    await Promise.all(s.map((x) => x.waitFor("lobby_info")));
    const host = await who("admin");
    const edit = await api(host, "PATCH", `/admin/matches/${m.id}`, {
      config: ffa(2),
    });
    expect(edit.status).toBe(200);
    await sleep(3000);
    expect(s.some((x) => x.of("start").length > 0)).toBe(false);
    expect(await hasStarted(m.gameID)).toBe(false);
    expect(
      (await api(host, "POST", `/admin/matches/${m.id}/start`)).status,
    ).toBe(200);
    await Promise.all(s.map((x) => x.waitFor("start", 15_000)));
  });

  it("cancel closes the open lobby", async () => {
    const m = await hostMatch();
    const p = await who();
    const s = await socket(m.gameID);
    s.join(m.gameID, p.token, "watcher");
    await s.waitFor("lobby_info");
    await api(await who("admin"), "POST", `/admin/matches/${m.id}/cancel`);
    await s.waitClosed();
    expect((await api(null, "GET", `/matches/${m.id}`)).status).toBe(404);
    rooms.splice(rooms.indexOf(m.gameID), 1);
  });
});

describe("match game settings (Create Lobby's)", () => {
  async function roomConfigOf(gameID: string): Promise<any> {
    return runInDurableObject(
      gameRoomStub(env, gameID),
      async (room: GameRoom) =>
        (room as unknown as { gs: { gameConfig: unknown } | null }).gs
          ?.gameConfig,
    );
  }

  it("carries game length, overtime and anonymous names into the room", async () => {
    const caster = await who();
    const m = await hostMatch({
      config: {
        ...duos,
        maxTimerValue: 30,
        overtime: { enabled: true, startMinutes: 25 },
        anonymizeNames: true,
        nameRevealPublicIds: [caster.publicId],
        winThresholdTenths: 755,
        startDelay: 10,
        spawnImmunityDuration: 3000,
        customAllianceDuration: 5,
        goldMultiplier: 1.5,
        startingGold: 2_000_000,
        waterNukes: true,
        gameMapSize: "Compact",
      },
    });
    expect(m.body.status).toBe("lobby");
    const c = await roomConfigOf(m.gameID);
    expect(c.maxTimerValue).toBe(30);
    expect(c.overtime).toEqual({ enabled: true, startMinutes: 25 });
    expect(c.anonymizeNames).toBe(true);
    expect(c.nameRevealPublicIds).toEqual([caster.publicId]);
    expect(c.winThresholdTenths).toBe(755);
    expect(c.startDelay).toBe(10);
    expect(c.spawnImmunityDuration).toBe(3000);
    expect(c.customAllianceDuration).toBe(5);
    expect(c.goldMultiplier).toBe(1.5);
    expect(c.startingGold).toBe(2_000_000);
    expect(c.waterNukes).toBe(true);
    expect(c.gameMapSize).toBe("Compact");
    expect(c.doomsdayClock).toBeUndefined();

    // The host reads them back to edit; the public never sees account ids.
    const host = await who("admin");
    const mine = await api(host, "GET", `/admin/matches?tournament=${KON}`);
    const saved = mine.body.matches.find((x: any) => x.id === m.id);
    expect(saved.config.maxTimerValue).toBe(30);
    expect(saved.config.overtime).toEqual({ enabled: true, startMinutes: 25 });
    expect(saved.config.anonymizeNames).toBe(true);
    expect(saved.config.nameRevealPublicIds).toEqual([caster.publicId]);
    const pub = await api(null, "GET", `/matches/${m.id}`);
    expect(pub.body.config.maxTimerValue).toBe(30);
    expect(pub.text).not.toContain(caster.publicId);

    // Editing the open lobby turns settings off in the room too.
    const edit = await api(host, "PATCH", `/admin/matches/${m.id}`, {
      config: { ...duos, maxTimerValue: 45 },
    });
    expect(edit.status).toBe(200);
    const after = await roomConfigOf(m.gameID);
    expect(after.maxTimerValue).toBe(45);
    expect(after.overtime?.enabled).toBe(false);
    expect(after.anonymizeNames).toBe(false);
    expect(after.winThresholdTenths).toBeUndefined();
    expect(after.startDelay).toBeUndefined();
    expect(after.waterNukes).toBeUndefined();
  });

  it("refuses the doomsday clock and out-of-range settings", async () => {
    const a = await who("admin");
    for (const bad of [
      { doomsdayClock: { enabled: true, speed: "fast" } },
      { maxTimerValue: 0 },
      { maxTimerValue: 121 },
      { overtime: { enabled: true, startMinutes: 0 } },
      { winThresholdTenths: 1000 },
      { startDelay: 601 },
      { customAllianceDuration: 16 },
      { goldMultiplier: 0 },
    ]) {
      const res = await api(
        a,
        "POST",
        "/admin/matches",
        matchBody({ config: { ...duos, ...bad } }),
      );
      expect(res.status, JSON.stringify(bad)).toBe(400);
    }
  });

  it("leaves the room's defaults alone when the settings are omitted", async () => {
    const m = await hostMatch();
    const c = await roomConfigOf(m.gameID);
    expect(c.maxTimerValue).toBeUndefined();
    expect(c.overtime).toBeUndefined();
    expect(c.anonymizeNames).toBeUndefined();
    expect(c.winThresholdTenths).toBeUndefined();
    expect(c.startDelay).toBeUndefined();
    expect(c.spawnImmunityDuration).toBeUndefined();
    expect(c.allowedPublicIds).toBeUndefined();
    expect(c.doomsdayClock).toBeUndefined();
    expect(c.gameMapSize).toBe("Normal");
  });

  it("an open match's whitelist lets only those accounts play", async () => {
    const ok = await who("user", "kq_listed");
    const m = await hostMatch({
      config: { ...duos, allowedPublicIds: [ok.publicId] },
    });
    const c = await roomConfigOf(m.gameID);
    expect(c.allowedPublicIds).toEqual([ok.publicId]);
    const pub = await api(null, "GET", `/matches?tournament=${KON}`);
    expect(pub.text).not.toContain(ok.publicId);
  });
});

describe("registered-teams match", () => {
  it("lets only approved team members play, pins teams, and lets anyone spectate", async () => {
    const a1 = await who("user", "reg_a1");
    const a2 = await who("user", "reg_a2");
    const b1 = await who("user", "reg_b1");
    const b2 = await who("user", "reg_b2");
    const t = await signupTournament([
      [a1, a2],
      [b1, b2],
    ]);
    const m = await hostMatch({
      tournament: t.id,
      entry: "registered",
      teams: t.teamIds,
    });
    expect(m.body.entry).toBe("registered");
    expect(m.body.teams.map((x: any) => x.tag)).toEqual(["TM0", "TM1"]);

    // An outsider cannot take a seat...
    const outsider = await who("user", "reg_out");
    const o = await socket(m.gameID);
    o.join(m.gameID, outsider.token, "reg_out");
    const closed = await o.waitClosed();
    expect(closed.code).toBe(CloseCode.Forbidden);
    expect(closed.reason).toBe(CloseReason.NotAllowlisted);
    // ...but may watch.
    const w = await socket(m.gameID);
    w.join(m.gameID, outsider.token, "reg_out", { spectator: true } as never);
    await w.waitFor("lobby_info");

    const socks = [];
    for (const [u, name] of [
      [a1, "reg_a1"],
      [b1, "reg_b1"],
      [a2, "reg_a2"],
      [b2, "reg_b2"],
    ] as const) {
      const s = await socket(m.gameID);
      s.join(m.gameID, u.token, name);
      socks.push(s);
    }
    await Promise.all(socks.map((s) => s.waitFor("lobby_info")));
    const roster = await api(
      await who("admin"),
      "GET",
      `/admin/matches/${m.id}/roster`,
    );
    const team = Object.fromEntries(
      roster.body.clients.map((c: any) => [c.username, c.team]),
    );
    expect(team).toMatchObject({
      reg_a1: "TM0",
      reg_a2: "TM0",
      reg_b1: "TM1",
      reg_b2: "TM1",
      reg_out: null,
    });

    await api(await who("admin"), "POST", `/admin/matches/${m.id}/start`);
    const start = await socks[0].waitFor("start", 15_000);
    const idx = Object.fromEntries(
      start.gameStartInfo.players.map((p: any) => [p.username, p.teamIndex]),
    );
    expect(idx.reg_a1).toBe(idx.reg_a2);
    expect(idx.reg_b1).toBe(idx.reg_b2);
    expect(idx.reg_a1).not.toBe(idx.reg_b1);
    expect(idx.reg_out).toBeUndefined();
  });

  it("refuses teams that are not approved in that tournament", async () => {
    const t = await signupTournament([[await who()]]);
    await env.DB.prepare(
      `UPDATE tournament_teams SET status = 'pending' WHERE id = ?`,
    )
      .bind(t.teamIds[0])
      .run();
    const res = await api(
      await who("admin"),
      "POST",
      "/admin/matches",
      matchBody({
        tournament: t.id,
        entry: "registered",
        teams: t.teamIds,
        config: { ...duos, gameMode: "Free For All", playerTeams: undefined },
      }),
    );
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("team_not_approved");
  });
});

describe("winnerOf", () => {
  const record = (winner: any, players: any[]) =>
    ({ info: { winner, players } }) as never;

  it("names the winning team and its tournament team", () => {
    const w = winnerOf(
      record(
        ["team", "Red", "c1", "c2"],
        [
          { clientID: "c1", username: "ann" },
          { clientID: "c2", username: "bea" },
          { clientID: "c3", username: "cy" },
        ],
      ),
      (id) => ({ c1: "P1", c2: "P2", c3: "P3" })[id],
      [
        { tag: "AAA", name: "Alpha", publicIds: ["P3"] },
        { tag: "BBB", name: "Beta", publicIds: ["P1", "P2"] },
      ],
    );
    expect(w).toEqual({
      kind: "team",
      name: "Red",
      players: ["ann", "bea"],
      teamTag: "BBB",
      teamName: "Beta",
    });
  });

  it("handles a solo winner and no winner", () => {
    expect(
      winnerOf(
        record(["player", "c1"], [{ clientID: "c1", username: "ann" }]),
        () => undefined,
      ),
    ).toEqual({ kind: "player", name: "ann", players: ["ann"] });
    expect(winnerOf(record(undefined, []), () => undefined)).toBeNull();
  });
});

describe("admin role (scripts/frontliner/makeAdmin.ts)", () => {
  async function role(token: string | null, body: unknown) {
    const res = await SELF.fetch(`${BASE}/papi/admin/role`, {
      method: "POST",
      headers: {
        ...(token ? authHeaders(token) : {}),
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  }

  it("only the admin API key sets roles, and the new admin can host", async () => {
    const u = await who("user", "future_host");
    const admin = await who("admin");
    expect(
      (await role(null, { username: "future_host", role: "admin" })).status,
    ).toBe(401);
    expect(
      (await role(u.token, { username: "future_host", role: "admin" })).status,
    ).toBe(403);
    // An admin account cannot make admins either.
    expect(
      (await role(admin.token, { username: "future_host", role: "admin" }))
        .status,
    ).toBe(403);
    expect(
      (
        await api(
          u,
          "POST",
          "/admin/matches",
          matchBody({ scheduledAt: Date.now() + 86_400_000 }),
        )
      ).status,
    ).toBe(403);
    const ok = await role("test-admin-api-key", {
      username: "FUTURE_HOST",
      role: "admin",
    });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({
      publicId: u.publicId,
      username: "future_host",
      role: "admin",
    });
    // The current D1 role counts at once (the JWT is not reissued), but an
    // admin account also has to unlock the host panel (hostSession.test.ts).
    const locked = await api(
      u,
      "POST",
      "/admin/matches",
      matchBody({ scheduledAt: Date.now() + 86_400_000 }),
    );
    expect(locked.status).toBe(403);
    expect(locked.body.code).toBe("host_locked");
    expect(
      (
        await api(
          { ...u, host: await hostCookieFor(u) },
          "POST",
          "/admin/matches",
          matchBody({ scheduledAt: Date.now() + 86_400_000 }),
        )
      ).status,
    ).toBe(201);
    const byId = await role("test-admin-api-key", {
      publicId: u.publicId,
      role: "user",
    });
    expect(byId.body.role).toBe("user");
    expect(
      (
        await role("test-admin-api-key", {
          username: "nobody_here",
          role: "admin",
        })
      ).status,
    ).toBe(404);
  });
});
