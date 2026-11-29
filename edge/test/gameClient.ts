// WP5 test helper: a game client that speaks the real binary wire (zbin) to
// the Worker's /w0 socket, the lobby feed and the matchmaking socket.

import type {
  ClientMessage,
  PublicLobbyMessage,
  ServerMessage,
} from "@openfront/shared/WireSchemas";
import {
  createGameWireContext,
  decodeLobbyMessage,
  decodeServerMessage,
  encodeClientMessage,
} from "@openfront/shared/ZbinWire";
import type { ZbContext } from "@openfront/zbin";
import { SELF } from "cloudflare:test";

export const BASE = "http://localhost:8787";

export async function waitUntil<T>(
  fn: () =>
    | T
    | undefined
    | null
    | false
    | Promise<T | undefined | null | false>,
  timeoutMs = 10_000,
  what = "condition",
): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = await fn();
    if (v !== undefined && v !== null && v !== false) return v;
    if (Date.now() - start > timeoutMs) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise((r) => setTimeout(r, 25));
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function upgrade(path: string, ip: string): Promise<WebSocket> {
  const res = await SELF.fetch(BASE + path, {
    headers: { Upgrade: "websocket", "cf-connecting-ip": ip },
  });
  const ws = res.webSocket;
  if (ws === null) {
    throw new Error(
      `no websocket for ${path}: ${res.status} ${await res.text()}`,
    );
  }
  ws.accept();
  (ws as unknown as { binaryType: string }).binaryType = "arraybuffer";
  return ws;
}

export class GameSocket {
  readonly messages: (ServerMessage & { at: number })[] = [];
  closed: { code: number; reason: string } | null = null;
  private ctx: ZbContext | undefined;

  private constructor(readonly ws: WebSocket) {
    ws.addEventListener("message", (e) => {
      const bytes = new Uint8Array(e.data as ArrayBuffer);
      const msg = decodeServerMessage(bytes, this.ctx);
      if (msg.type === "start") {
        this.ctx = createGameWireContext(msg.gameStartInfo.players);
      }
      this.messages.push({ ...msg, at: Date.now() });
    });
    ws.addEventListener("close", (e) => {
      this.closed = { code: e.code, reason: e.reason };
    });
  }

  static async open(gameID: string, ip = "198.51.100.1"): Promise<GameSocket> {
    return new GameSocket(await upgrade(`/w0?gameID=${gameID}`, ip));
  }

  static async openRaw(path: string, ip = "198.51.100.1"): Promise<GameSocket> {
    return new GameSocket(await upgrade(path, ip));
  }

  send(msg: ClientMessage): void {
    this.ws.send(encodeClientMessage(msg, this.ctx));
  }

  join(
    gameID: string,
    token: string,
    username: string,
    extra: Partial<Extract<ClientMessage, { type: "join" }>> = {},
  ): void {
    this.send({
      type: "join",
      token,
      gameID,
      username,
      clanTag: null,
      turnstileToken: null,
      gitCommit: "DEV",
      ...extra,
    } as ClientMessage);
  }

  of<T extends ServerMessage["type"]>(
    type: T,
  ): (Extract<ServerMessage, { type: T }> & { at: number })[] {
    return this.messages.filter((m) => m.type === type) as never;
  }

  waitFor<T extends ServerMessage["type"]>(
    type: T,
    timeoutMs = 10_000,
  ): Promise<Extract<ServerMessage, { type: T }> & { at: number }> {
    return waitUntil(() => this.of(type)[0], timeoutMs, `${type} message`);
  }

  waitClosed(timeoutMs = 10_000) {
    return waitUntil(() => this.closed, timeoutMs, "socket close");
  }

  close(): void {
    try {
      this.ws.close(1000, "bye");
    } catch {
      // already closed
    }
  }
}

export class LobbySocket {
  readonly messages: PublicLobbyMessage[] = [];
  closed = false;
  private constructor(readonly ws: WebSocket) {
    ws.addEventListener("message", (e) => {
      this.messages.push(
        decodeLobbyMessage(new Uint8Array(e.data as ArrayBuffer)),
      );
    });
    ws.addEventListener("close", () => {
      this.closed = true;
    });
  }
  static async open(path = "/w0/lobbies"): Promise<LobbySocket> {
    return new LobbySocket(await upgrade(path, "198.51.100.9"));
  }
  lastFull() {
    return [...this.messages].reverse().find((m) => m.type === "full") as
      | Extract<PublicLobbyMessage, { type: "full" }>
      | undefined;
  }
  close() {
    try {
      this.ws.close(1000, "bye");
    } catch {
      // already closed
    }
  }
}

export class MatchSocket {
  readonly messages: { type: string; [k: string]: unknown }[] = [];
  closed: { code: number; reason: string } | null = null;
  private constructor(readonly ws: WebSocket) {
    ws.addEventListener("message", (e) => {
      this.messages.push(JSON.parse(e.data as string));
    });
    ws.addEventListener("close", (e) => {
      this.closed = { code: e.code, reason: e.reason };
    });
  }
  static async open(mode: string, ip = "198.51.100.20"): Promise<MatchSocket> {
    return new MatchSocket(
      await upgrade(`/papi/matchmaking/join?mode=${mode}`, ip),
    );
  }
  join(jwt: string, clanTag?: string) {
    this.ws.send(JSON.stringify({ type: "join", jwt, clanTag }));
  }
  assignment() {
    return this.messages.find((m) => m.type === "match-assignment") as
      | { type: string; gameId: string }
      | undefined;
  }
  close() {
    try {
      this.ws.close(1000, "bye");
    } catch {
      // already closed
    }
  }
}
