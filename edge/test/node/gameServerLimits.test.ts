// WP5 (security audit #2, #3, #4, #10): the limits the GameRoom injects into
// the reused GameServer, checked on a real GameServer under plain Node with
// fake sockets. The defaults (Node: nothing injected) are covered by the
// edge e2e tests; these pin what each limit does.

import { GameEnv } from "@openfront/shared/configuration/Env";
import type { ClientMessage } from "@openfront/shared/WireSchemas";
import { encodeClientMessage } from "@openfront/shared/ZbinWire";
import { Client } from "src/server/Client";
import { createGameConfig } from "src/server/GameLifecycle";
import {
  GamePhase,
  GameServer,
  type GameServerDeps,
  HASH_WINDOW_TURNS,
} from "src/server/GameServer";
import { noopGatekeeper } from "src/server/GatekeeperTypes";
import { describe, expect, it } from "vitest";
import {
  ALL_FRAMES_BUDGET,
  EdgeMsgRateLimiter,
  FRAME_BUDGETS,
  MAX_CLIENT_BYTES,
  MAX_SEATS_PER_IP,
  roomIp,
} from "../../src/game/limits";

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

function makeGame(extra: Partial<GameServerDeps> = {}) {
  const deps: GameServerDeps = {
    archive: async () => {},
    replayWinner: async () => null,
    replayPending: () => 0,
    fetchTribes: async () => [],
    env: () => GameEnv.Dev,
    turnIntervalMs: () => 100,
    gatekeeper: noopGatekeeper,
    mintGroupToken: () => "group-token-1234",
    ...extra,
  };
  return new GameServer(
    {
      id: "aTESTgame1",
      log: silent,
      createdAt: Date.now(),
      gameConfig: createGameConfig({ bots: 0, nations: "disabled" } as never),
      creatorPersistentID: "11111111-1111-4111-8111-111111111111",
    },
    deps,
  );
}

function seat(gs: GameServer, n: number) {
  const ws = new FakeWs();
  const client = new Client(
    `client0${n}`,
    `${n}${n}${n}${n}${n}${n}${n}${n}-1111-4111-8111-111111111111`,
    null,
    null,
    undefined,
    `198.51.100.${n}`,
    `player${n}`,
    null,
    ws as never,
    undefined,
    undefined,
    [],
  );
  expect(gs.joinClient(client)).toBe("joined");
  return { ws, client };
}

function send(gs: GameServer, ws: FakeWs, msg: ClientMessage) {
  const ctx = (gs as unknown as { zbinCtx: never }).zbinCtx;
  ws.emit("message", Buffer.from(encodeClientMessage(msg, ctx)));
}

function setTurns(gs: GameServer, n: number) {
  (gs as unknown as { turns: unknown[] }).turns = Array.from(
    { length: n },
    (_, i) => ({ turnNumber: i, intents: [] }),
  );
  (gs as unknown as { stage: string }).stage = "started";
}

describe("GameServer hash window (audit #2)", () => {
  it("keeps only hashes for recent turns the server has sent, and drops them on leave", () => {
    const gs = makeGame();
    const { ws, client } = seat(gs, 1);
    setTurns(gs, 500);
    send(gs, ws, { type: "hash", turnNumber: 600, hash: 1 }); // ahead
    send(gs, ws, { type: "hash", turnNumber: 100, hash: 2 }); // too old
    send(gs, ws, { type: "hash", turnNumber: 490, hash: 3 });
    expect([...client.hashes.entries()]).toEqual([[490, 3]]);
    // Many in-window hashes stay bounded as the server moves on.
    for (let t = 201; t <= 500; t++) client.hashes.set(t, t);
    setTurns(gs, 900);
    send(gs, ws, { type: "hash", turnNumber: 899, hash: 4 });
    expect(client.hashes.size).toBeLessThanOrEqual(HASH_WINDOW_TURNS);
    expect(client.hashes.has(201)).toBe(false);
    ws.close(1000, "bye");
    expect(client.hashes.size).toBe(0);
  });
});

describe("GameServer injected limits", () => {
  it("ignores winner votes before minWinnerVoteTurn (audit #4)", () => {
    const gs = makeGame({ minWinnerVoteTurn: 1800 });
    const { ws, client } = seat(gs, 1);
    setTurns(gs, 100);
    const vote = {
      type: "winner",
      winner: ["player", "client01"],
      allPlayersStats: {},
    } as unknown as ClientMessage;
    send(gs, ws, vote);
    expect(client.reportedVote).toBeNull();
    setTurns(gs, 1800);
    send(gs, ws, vote);
    expect(client.reportedVote).not.toBeNull();
  });

  it("ends the game once its intent history passes maxRetainedIntentBytes (audit #10)", () => {
    const gs = makeGame({ maxRetainedIntentBytes: 300 });
    seat(gs, 1);
    expect(gs.phase()).toBe(GamePhase.Lobby);
    // Each join stamps a mark_disconnected intent into the history.
    for (let n = 2; n <= 6; n++) seat(gs, n);
    expect(gs.phase()).toBe(GamePhase.Finished);
  });

  it("closes a socket that floods pings when the edge limiter is injected (audit #3)", () => {
    const gs = makeGame({ msgRateLimiter: () => new EdgeMsgRateLimiter() });
    const { ws } = seat(gs, 1);
    for (let i = 0; i < FRAME_BUDGETS.ping.burst; i++) {
      send(gs, ws, { type: "ping", sentAt: i });
    }
    expect(ws.closed).toBeNull();
    send(gs, ws, { type: "ping", sentAt: 99 });
    expect(ws.closed).not.toBeNull();
  });

  it("caps seats per IP in a private game when maxSeatsPerIp is injected (audit #10)", () => {
    const join = (gs: GameServer, n: number) =>
      gs.joinClient(
        new Client(
          `client0${n}`,
          `${n}${n}${n}${n}${n}${n}${n}${n}-1111-4111-8111-111111111111`,
          null,
          null,
          undefined,
          "198.51.100.9",
          `player${n}`,
          null,
          new FakeWs() as never,
          undefined,
          undefined,
          [],
        ),
      );
    const capped = makeGame({
      env: () => GameEnv.Prod,
      maxSeatsPerIp: MAX_SEATS_PER_IP,
    });
    for (let n = 1; n <= MAX_SEATS_PER_IP; n++) {
      expect(join(capped, n)).toBe("joined");
    }
    expect(join(capped, MAX_SEATS_PER_IP + 1)).toBe("rejected");
    // Node injects nothing: a private game keeps no per-IP cap.
    const open = makeGame({ env: () => GameEnv.Prod });
    for (let n = 1; n <= MAX_SEATS_PER_IP + 1; n++) {
      expect(join(open, n)).toBe("joined");
    }
  });

  it("seatExempt clients (bot accounts) are neither capped nor counted", () => {
    const pid = (n: number) =>
      `${n}${n}${n}${n}${n}${n}${n}${n}-1111-4111-8111-111111111111`;
    const join = (gs: GameServer, n: number) =>
      gs.joinClient(
        new Client(
          `client0${n}`,
          pid(n),
          null,
          null,
          undefined,
          "198.51.100.9",
          `player${n}`,
          null,
          new FakeWs() as never,
          undefined,
          undefined,
          [],
        ),
      );
    // Seats 1-5 are bots, 6-9 humans, all on one IP.
    const bots = new Set([1, 2, 3, 4, 5].map(pid));
    const gs = makeGame({
      env: () => GameEnv.Prod,
      maxSeatsPerIp: MAX_SEATS_PER_IP,
      seatExempt: (c) => bots.has(c.persistentID),
    });
    for (let n = 1; n <= 5; n++) expect(join(gs, n)).toBe("joined");
    for (let n = 6; n < 6 + MAX_SEATS_PER_IP; n++) {
      expect(join(gs, n)).toBe("joined");
    }
    expect(join(gs, 6 + MAX_SEATS_PER_IP)).toBe("rejected");
  });

  it("without injected limits keeps the Node behaviour (pings are not limited)", () => {
    const gs = makeGame();
    const { ws } = seat(gs, 1);
    for (let i = 0; i < 200; i++) send(gs, ws, { type: "ping", sentAt: i });
    expect(ws.closed).toBeNull();
  });
});

describe("EdgeMsgRateLimiter", () => {
  it("refills over time, caps all frames and bytes", () => {
    let now = 0;
    const l = new EdgeMsgRateLimiter(() => now);
    for (let i = 0; i < FRAME_BUDGETS.ping.burst; i++) {
      expect(l.check("c1", "ping", 10)).toBe("ok");
    }
    expect(l.check("c1", "ping", 10)).toBe("kick");
    now += 5_000;
    expect(l.check("c2", "ping", 10)).toBe("ok");

    const all = new EdgeMsgRateLimiter(() => now);
    let result = "ok";
    for (let i = 0; i <= ALL_FRAMES_BUDGET.burst && result === "ok"; i++) {
      result = all.check("c3", "hash", 10);
    }
    expect(result).toBe("kick");

    const bytes = new EdgeMsgRateLimiter(() => now);
    expect(bytes.check("c4", "intent", MAX_CLIENT_BYTES + 1)).toBe("kick");
    // Oversized intents are still kicked by the Node rule.
    expect(new EdgeMsgRateLimiter(() => now).check("c5", "intent", 2001)).toBe(
      "kick",
    );
  });
});

describe("roomIp (audit #16)", () => {
  it("keeps IPv4 and cuts IPv6 to its /56", () => {
    expect(roomIp("203.0.113.9")).toBe("203.0.113.9");
    expect(roomIp("2001:db8:aa:bb12:1::5")).toBe("2001:db8:aa:bb00::");
    expect(roomIp("2001:db8:aa:bbff:ffff::1")).toBe("2001:db8:aa:bb00::");
    expect(roomIp("::1")).toBe("0:0:0:0::");
    expect(roomIp("unknown")).toBe("unknown");
  });
});
