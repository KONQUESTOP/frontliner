// Ranked 1v1: pressing Leave (the client closes with CloseCode.PlayerQuit)
// forfeits at once. The server marks the quitter disconnected immediately,
// and the engine's ranked 1v1 win check (WinCheckExecution) gives the
// opponent the win. A dropped connection keeps the 30s reconnect grace, and
// ranked 2v2 and unranked games are unchanged.

import { RankedType } from "@openfront/engine-api/game/GameTypes";
import { CloseCode } from "@openfront/shared/CloseCodes";
import { GameEnv } from "@openfront/shared/configuration/Env";
import { Client } from "src/server/Client";
import { createGameConfig } from "src/server/GameLifecycle";
import { GameServer, type GameServerDeps } from "src/server/GameServer";
import { noopGatekeeper } from "src/server/GatekeeperTypes";
import { describe, expect, it } from "vitest";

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

function makeGame(
  rankedType: RankedType | undefined,
  extra: Partial<GameServerDeps> = {},
) {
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
      gameConfig: createGameConfig({
        bots: 0,
        nations: "disabled",
        ...(rankedType !== undefined ? { rankedType } : {}),
      } as never),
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

function start(gs: GameServer) {
  (gs as unknown as { stage: string }).stage = "started";
}

/** The mark_disconnected intents queued for the next turn. */
function marks(gs: GameServer) {
  return (
    gs as unknown as {
      intents: Array<{
        type: string;
        clientID: string;
        isDisconnected?: boolean;
      }>;
    }
  ).intents
    .filter((i) => i.type === "mark_disconnected" && i.isDisconnected === true)
    .map((i) => i.clientID);
}

describe("ranked 1v1 quit", () => {
  it("a quit forfeits at once: the quitter is marked disconnected", () => {
    const gs = makeGame(RankedType.OneVOne);
    const a = seat(gs, 1);
    seat(gs, 2);
    start(gs);
    a.ws.close(CloseCode.PlayerQuit);
    expect(marks(gs)).toEqual(["client01"]);
    expect(gs.isClientDisconnected("client01")).toBe(true);
  });

  it("the ping timeout does not undo a quit (the quitter's last ping is recent)", () => {
    const gs = makeGame(RankedType.OneVOne);
    const a = seat(gs, 1);
    seat(gs, 2);
    start(gs);
    a.client.lastPing = Date.now();
    a.ws.close(CloseCode.PlayerQuit);
    const g = gs as unknown as {
      turns: unknown[];
      intents: Array<{
        type: string;
        clientID: string;
        isDisconnected?: boolean;
      }>;
      checkDisconnectedStatus(): void;
    };
    g.turns = Array.from({ length: 10 }, (_, i) => ({
      turnNumber: i,
      intents: [],
    }));
    const before = g.intents.length;
    g.checkDisconnectedStatus();
    const unmarked = g.intents
      .slice(before)
      .filter(
        (i) =>
          i.type === "mark_disconnected" &&
          i.clientID === "client01" &&
          i.isDisconnected === false,
      );
    expect(unmarked).toEqual([]);
    expect(gs.isClientDisconnected("client01")).toBe(true);
  });

  it("a dropped connection keeps the grace", () => {
    const gs = makeGame(RankedType.OneVOne);
    const a = seat(gs, 1);
    seat(gs, 2);
    start(gs);
    a.ws.close(1006);
    expect(marks(gs)).toEqual([]);
  });

  it("a quit before the game started forfeits nothing", () => {
    const gs = makeGame(RankedType.OneVOne);
    const a = seat(gs, 1);
    seat(gs, 2);
    a.ws.close(CloseCode.PlayerQuit);
    expect(marks(gs)).toEqual([]);
  });

  it("ranked 2v2 and unranked games are unchanged", () => {
    for (const rt of [RankedType.TwoVTwo, undefined]) {
      const gs = makeGame(rt);
      const a = seat(gs, 1);
      seat(gs, 2);
      start(gs);
      a.ws.close(CloseCode.PlayerQuit);
      expect(marks(gs)).toEqual([]);
    }
  });
});
