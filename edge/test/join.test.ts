// WP5: the edge deps of the reused join flow outside dev (§4.5): guests need
// Turnstile, never sit in an account's seat and are never credited;
// accounts get a 6 h join pass after Turnstile.

import { CloseCode, CloseReason } from "@openfront/shared/CloseCodes";
import type { ClientMessage } from "@openfront/shared/WireSchemas";
import { encodeClientMessage } from "@openfront/shared/ZbinWire";
import { env } from "cloudflare:test";
import type { Client } from "src/server/Client";
import { handlePreJoinMessage } from "src/server/JoinFlow";
import { describe, expect, it } from "vitest";
import type WebSocket from "ws";
import type { Env } from "../src/env";
import { edgeJoinDeps, TURNSTILE_SITEVERIFY_URL } from "../src/game/join";
import { privilegeFor } from "../src/game/privilege";
import { hashIp } from "../src/http";
import { createUser, tokenFor } from "./helpers";

const GAME = "aJOINTEST1";
const staging: Env = { ...env, GAME_ENV: "staging" };

class FakeSocket {
  readyState = 1;
  readonly OPEN = 1;
  closed: { code?: number; reason?: string } | null = null;
  sent: Uint8Array[] = [];
  send(b: Uint8Array) {
    this.sent.push(b);
  }
  close(code?: number, reason?: string) {
    this.closed = { code, reason };
    this.readyState = 3;
  }
  on() {
    return this;
  }
  removeAllListeners() {
    return this;
  }
}

function fakeRoom(guestSeats: string[] = []) {
  const joined: Client[] = [];
  return {
    joined,
    room: {
      games: {
        game: () => null,
        joinClient: (client: Client) => {
          joined.push(client);
          return "joined" as const;
        },
        rejoinClient: () => false,
      },
      hasGuestSeat: (id: string) => guestSeats.includes(id),
      onJoinResult: () => undefined,
    },
  };
}

function siteverifyStub(success: boolean) {
  const calls: string[] = [];
  const fetchFn = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return Response.json({ success });
  }) as typeof fetch;
  return { calls, fetchFn };
}

function joinFrame(token: string, turnstileToken: string | null): Uint8Array {
  return encodeClientMessage(
    {
      type: "join",
      token,
      gameID: GAME,
      username: "player",
      clanTag: null,
      turnstileToken,
      gitCommit: env.GIT_COMMIT,
    } as ClientMessage,
    undefined,
  );
}

async function run(
  e: Env,
  token: string,
  turnstileToken: string | null,
  opts: { guestSeats?: string[]; success?: boolean; ip?: string } = {},
) {
  const ws = new FakeSocket();
  const { room, joined } = fakeRoom(opts.guestSeats);
  const sv = siteverifyStub(opts.success ?? true);
  const deps = edgeJoinDeps(e, room, await privilegeFor(e), {
    fetchFn: sv.fetchFn,
  });
  await handlePreJoinMessage(
    ws as unknown as WebSocket,
    opts.ip ?? "198.51.100.77",
    joinFrame(token, turnstileToken),
    deps,
  );
  return { ws, joined, siteverifyCalls: sv.calls };
}

describe("edge join flow outside dev", () => {
  it("refuses a guest UUID without Turnstile", async () => {
    const r = await run(staging, crypto.randomUUID(), null);
    expect(r.ws.closed?.code).toBe(CloseCode.InternalError);
    expect(r.ws.closed?.reason).toBe(CloseReason.InvalidToken);
    expect(r.joined).toHaveLength(0);
    expect(r.siteverifyCalls).toHaveLength(0);
  });

  it("refuses a guest whose Turnstile token is rejected", async () => {
    const r = await run(staging, crypto.randomUUID(), "bad", {
      success: false,
    });
    expect(r.ws.closed?.code).toBe(CloseCode.InternalError);
    expect(r.joined).toHaveLength(0);
  });

  it("admits a guest after Turnstile, anonymously, verifying the token once", async () => {
    const r = await run(staging, crypto.randomUUID(), "good");
    expect(r.ws.closed).toBeNull();
    expect(r.joined).toHaveLength(1);
    expect(r.joined[0].claims).toBeNull();
    expect(r.joined[0].clanTag).toBeNull();
    // Single-use token: the guest check and the join plan share one call.
    expect(r.siteverifyCalls).toEqual([TURNSTILE_SITEVERIFY_URL]);
  });

  it("refuses a guest UUID that is an account's id", async () => {
    const u = await createUser();
    const r = await run(staging, u.id, "good");
    expect(r.ws.closed?.reason).toBe(CloseReason.InvalidToken);
    expect(r.joined).toHaveLength(0);
  });

  it("lets a seated guest reconnect without a new Turnstile token", async () => {
    const id = crypto.randomUUID();
    const r = await run(staging, id, null, { guestSeats: [id] });
    // Past the token check; the join plan still wants a token for a first
    // join, so this one is refused by Turnstile, not by the token check.
    expect(r.ws.closed?.code).toBe(CloseCode.Unauthorized);
  });

  it("gives an account a 6 h pass after Turnstile, then admits it by pass", async () => {
    const u = await createUser();
    const jwt = await tokenFor(u);
    const ip = "198.51.100.88";
    const first = await run(staging, jwt, "good", { ip });
    expect(first.ws.closed).toBeNull();
    expect(first.joined[0].claims).not.toBeNull();
    const pass = await env.DB.prepare(
      `SELECT expires_at FROM join_passes WHERE user_id = ? AND ip_hash = ?`,
    )
      .bind(u.id, await hashIp(env, ip))
      .first<{ expires_at: number }>();
    expect(pass?.expires_at).toBeGreaterThan(Date.now() + 5 * 3600_000);

    const second = await run(staging, jwt, null, { ip });
    expect(second.ws.closed).toBeNull();
    expect(second.siteverifyCalls).toHaveLength(0);
    const elsewhere = await run(staging, jwt, null, { ip: "203.0.113.99" });
    expect(elsewhere.ws.closed?.reason).toBe(CloseReason.TurnstilePassRequired);
  });

  it("refuses a client built from another commit", async () => {
    const ws = new FakeSocket();
    const { room } = fakeRoom();
    const deps = edgeJoinDeps(staging, room, await privilegeFor(staging));
    await handlePreJoinMessage(
      ws as unknown as WebSocket,
      "198.51.100.1",
      encodeClientMessage(
        {
          type: "join",
          token: crypto.randomUUID(),
          gameID: GAME,
          username: "player",
          clanTag: null,
          turnstileToken: null,
          gitCommit: "0".repeat(40),
        } as ClientMessage,
        undefined,
      ),
      deps,
    );
    expect(ws.closed?.code).toBe(CloseCode.Normal);
    expect(ws.sent).toHaveLength(1);
  });
});
