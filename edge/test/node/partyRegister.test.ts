// GameServer.registerParty, the party seat hold and the party team pins at
// start (party spec §3 steps 4-7), on a real GameServer with fake sockets.

import { Duos, GameMode, GameType } from "@openfront/engine-api/game/GameTypes";
import type { GameConfig } from "@openfront/engine-api/Schemas";
import { GameEnv } from "@openfront/shared/configuration/Env";
import {
  PARTY_JOIN_MIN_LEAD_MS,
  PARTY_RESERVATION_MS,
} from "@openfront/shared/party/PartySchemas";
import { Client } from "src/server/Client";
import { createGameConfig } from "src/server/GameLifecycle";
import { GameServer, type GameServerDeps } from "src/server/GameServer";
import { noopGatekeeper } from "src/server/GatekeeperTypes";
import { afterEach, describe, expect, it, vi } from "vitest";

type Listener = (...a: unknown[]) => void;

class FakeWs {
  readonly OPEN = 1;
  readyState = 1;
  sent = 0;
  closed: { code?: number; reason?: string } | null = null;
  private listeners = new Map<string, Listener[]>();
  on(e: string, l: Listener) {
    this.listeners.set(e, [...(this.listeners.get(e) ?? []), l]);
    return this;
  }
  removeAllListeners(e?: string) {
    if (e === undefined) this.listeners.clear();
    else this.listeners.delete(e);
    return this;
  }
  emit(e: string, ...a: unknown[]) {
    for (const l of this.listeners.get(e) ?? []) l(...a);
  }
  send() {
    this.sent++;
  }
  close(code?: number, reason?: string) {
    if (this.closed !== null) return;
    this.closed = { code, reason };
    this.readyState = 3;
    this.emit("close", code, Buffer.from(reason ?? ""));
  }
}

const silent = {
  info() {},
  warn() {},
  error() {},
  debug() {},
  child() {
    return silent;
  },
} as never;

const games: GameServer[] = [];

afterEach(() => {
  for (const gs of games.splice(0)) {
    clearInterval(
      (gs as unknown as { endTurnIntervalID?: ReturnType<typeof setInterval> })
        .endTurnIntervalID,
    );
  }
  vi.useRealTimers();
});

function makeGame(
  config: Partial<GameConfig>,
  opts: { startsAt?: number; matchmakingTeams?: string[][] } = {},
) {
  const deps: GameServerDeps = {
    archive: async () => {},
    replayWinner: async () => null,
    replayPending: () => 0,
    fetchTribes: async () => [],
    env: () => GameEnv.Dev,
    turnIntervalMs: () => 100_000,
    gatekeeper: noopGatekeeper,
    mintGroupToken: () => "group-token-1234",
  };
  const gs = new GameServer(
    {
      id: "aPARTYgam1",
      log: silent,
      createdAt: Date.now(),
      gameConfig: createGameConfig({
        bots: 0,
        nations: "disabled",
        gameType: GameType.Public,
        gameMode: GameMode.Team,
        playerTeams: Duos,
        maxPlayers: 8,
        ...config,
      }),
      startsAt: opts.startsAt,
      matchmakingTeams: opts.matchmakingTeams,
    },
    deps,
  );
  games.push(gs);
  return gs;
}

const pub = (n: number) => `pub${String(n).padStart(4, "0")}`;

function client(n: number) {
  const hex = String(n).padStart(2, "0");
  return new Client(
    `client${hex}`,
    `${hex}${hex}${hex}${hex}-1111-4111-8111-111111111111`,
    null,
    null,
    undefined,
    `198.51.100.${n}`,
    `player${n}`,
    null,
    new FakeWs() as never,
    undefined,
    pub(n),
    [],
  );
}

const join = (gs: GameServer, n: number) => gs.joinClient(client(n));

function startInfo(gs: GameServer) {
  gs.start();
  const info = (
    gs as unknown as {
      gameStartInfo?: {
        players: { clientID: string; teamIndex?: number | null }[];
      };
    }
  ).gameStartInfo;
  expect(info).toBeDefined();
  return new Map(info!.players.map((p) => [p.clientID, p.teamIndex]));
}

const cid = (n: number) => `client${String(n).padStart(2, "0")}`;

describe("GameServer.registerParty refusals", () => {
  const party = [pub(90), pub(91)];

  it("started", () => {
    const gs = makeGame({});
    join(gs, 1);
    gs.start();
    expect(gs.registerParty("p1", party, Date.now())).toEqual({
      ok: false,
      reason: "started",
    });
  });

  it("not_public", () => {
    const gs = makeGame({ gameType: GameType.Private });
    expect(gs.registerParty("p1", party, Date.now())).toEqual({
      ok: false,
      reason: "not_public",
    });
  });

  it("not_team_game for a matchmade game and for FFA", () => {
    const mm = makeGame({}, { matchmakingTeams: [[pub(1)], [pub(2)]] });
    expect(mm.registerParty("p1", party, Date.now())).toEqual({
      ok: false,
      reason: "not_team_game",
    });
    const ffa = makeGame({ gameMode: GameMode.FFA, playerTeams: undefined });
    expect(ffa.registerParty("p1", party, Date.now())).toEqual({
      ok: false,
      reason: "not_team_game",
    });
  });

  it("starting when the lobby starts within PARTY_JOIN_MIN_LEAD_MS", () => {
    const now = Date.now();
    const gs = makeGame({}, { startsAt: now + PARTY_JOIN_MIN_LEAD_MS - 1 });
    expect(gs.registerParty("p1", party, now)).toEqual({
      ok: false,
      reason: "starting",
    });
    const later = makeGame({}, { startsAt: now + PARTY_JOIN_MIN_LEAD_MS + 1 });
    expect(later.registerParty("p1", party, now)).toEqual({ ok: true });
  });

  it("team_too_small for a party bigger than the teams", () => {
    const gs = makeGame({ playerTeams: Duos });
    expect(
      gs.registerParty("p1", [pub(90), pub(91), pub(92)], Date.now()),
    ).toEqual({ ok: false, reason: "team_too_small" });
  });

  it("full when the free seats can't take the members not yet here", () => {
    const gs = makeGame({ maxPlayers: 4 });
    for (let n = 1; n <= 3; n++) expect(join(gs, n)).toBe("joined");
    expect(gs.registerParty("p1", party, Date.now())).toEqual({
      ok: false,
      reason: "full",
    });
    // A member already seated needs no seat.
    expect(gs.registerParty("p1", [pub(3), pub(91)], Date.now())).toEqual({
      ok: true,
    });
    // Another party can't take the seat held for pub(91).
    expect(gs.registerParty("p2", [pub(80), pub(81)], Date.now())).toEqual({
      ok: false,
      reason: "full",
    });
  });
});

describe("party seat hold", () => {
  it("refuses outsiders while seats are held, admits them after PARTY_RESERVATION_MS", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000_000);
    const gs = makeGame({ maxPlayers: 4 });
    expect(gs.registerParty("p1", [pub(10), pub(11)], Date.now())).toEqual({
      ok: true,
    });
    expect(gs.pendingPartySeats(Date.now())).toBe(2);
    expect(gs.isPartyMember(pub(10))).toBe(true);
    expect(gs.isPartyMember(pub(1))).toBe(false);
    expect(join(gs, 1)).toBe("joined");
    expect(join(gs, 2)).toBe("joined");
    expect(join(gs, 3)).toBe("rejected");
    // The party's own members still get in.
    expect(join(gs, 10)).toBe("joined");
    expect(gs.pendingPartySeats(Date.now())).toBe(1);
    expect(join(gs, 11)).toBe("joined");
    expect(gs.pendingPartySeats(Date.now())).toBe(0);

    const late = makeGame({ maxPlayers: 4 });
    late.registerParty("p1", [pub(10), pub(11)], Date.now());
    join(late, 1);
    join(late, 2);
    expect(join(late, 3)).toBe("rejected");
    vi.setSystemTime(1_000_000 + PARTY_RESERVATION_MS + 1);
    expect(late.pendingPartySeats(Date.now())).toBe(0);
    expect(join(late, 3)).toBe("joined");
  });

  it("holds an account's seat once per lobby: a repeated go never extends it", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(2_000_000);
    const gs = makeGame({ maxPlayers: 4 });
    expect(gs.registerParty("p1", [pub(10), pub(11)], Date.now())).toEqual({
      ok: true,
    });
    // Cycling `go` just before the hold runs out keeps nothing held longer.
    vi.setSystemTime(2_000_000 + PARTY_RESERVATION_MS - 1_000);
    gs.registerParty("p1", [pub(10), pub(11)], Date.now());
    vi.setSystemTime(2_000_000 + PARTY_RESERVATION_MS + 1);
    expect(gs.pendingPartySeats(Date.now())).toBe(0);
    // Nor does registering again after it expired, under another party id.
    expect(gs.registerParty("p9", [pub(10), pub(11)], Date.now())).toEqual({
      ok: true,
    });
    expect(gs.pendingPartySeats(Date.now())).toBe(0);
    for (let n = 1; n <= 4; n++) expect(join(gs, n)).toBe("joined");
    // Another lobby holds them afresh.
    const other = makeGame({ maxPlayers: 4 });
    other.registerParty("p1", [pub(10), pub(11)], Date.now());
    expect(other.pendingPartySeats(Date.now())).toBe(2);
  });

  it("moves a player out of their previous party on re-registration", () => {
    const gs = makeGame({});
    gs.registerParty("p1", [pub(10), pub(11)], Date.now());
    gs.registerParty("p2", [pub(11), pub(12)], Date.now());
    expect(gs.pendingPartySeats(Date.now())).toBe(3);
    expect(gs.pendingPartySeats(Date.now(), "p2")).toBe(1);
  });
});

describe("party pins at start", () => {
  it("stamps one teamIndex on all party members and pins every human", () => {
    const gs = makeGame({ maxPlayers: 8 });
    // The party members join far apart, strangers in between.
    expect(gs.registerParty("p1", [pub(1), pub(6)], Date.now())).toEqual({
      ok: true,
    });
    for (let n = 1; n <= 6; n++) expect(join(gs, n)).toBe("joined");
    const teams = startInfo(gs);
    expect(teams.size).toBe(6);
    expect(teams.get(cid(1))).toBe(teams.get(cid(6)));
    for (const t of teams.values()) expect(typeof t).toBe("number");
  });

  it("without a party of 2 present no pins are set", () => {
    const gs = makeGame({ maxPlayers: 8 });
    gs.registerParty("p1", [pub(1), pub(99)], Date.now());
    for (let n = 1; n <= 4; n++) join(gs, n);
    const teams = startInfo(gs);
    for (const t of teams.values()) expect(t ?? null).toBeNull();
  });

  it("matchmade games ignore parties", () => {
    const gs = makeGame(
      { maxPlayers: 4 },
      {
        matchmakingTeams: [
          [pub(1), pub(3)],
          [pub(2), pub(4)],
        ],
      },
    );
    // Forced in past registerParty's refusal: still no effect.
    (
      gs as unknown as {
        parties: Map<string, { publicIds: string[]; reservedUntil: number }>;
      }
    ).parties.set("p1", {
      publicIds: [pub(1), pub(2)],
      reservedUntil: Date.now() + PARTY_RESERVATION_MS,
    });
    for (let n = 1; n <= 4; n++) join(gs, n);
    const teams = startInfo(gs);
    expect(teams.get(cid(1))).toBe(0);
    expect(teams.get(cid(3))).toBe(0);
    expect(teams.get(cid(2))).toBe(1);
    expect(teams.get(cid(4))).toBe(1);
  });
});
