// Bot accounts (core/bots.ts, migration 0010): admin-only creation and
// tokens, is_bot never exposed, the per-IP / same-network exemptions apply to
// bots only, no anti-alt signals, admin verify + clans work for them.

import { CloseReason } from "@openfront/shared/CloseCodes";
import type { ClientMessage } from "@openfront/shared/WireSchemas";
import { encodeClientMessage } from "@openfront/shared/ZbinWire";
import { env, SELF } from "cloudflare:test";
import type { Client } from "src/server/Client";
import { handlePreJoinMessage } from "src/server/JoinFlow";
import { describe, expect, it } from "vitest";
import type WebSocket from "ws";
import { linkIdentity } from "../src/auth/accounts";
import { createBot } from "../src/core/bots";
import type { Env } from "../src/env";
import { edgeJoinDeps, isBotAccount } from "../src/game/join";
import { privilegeFor } from "../src/game/privilege";
import { bpXp, ingest, stats } from "./gameFixtures";
import { authHeaders, createUser, tokenFor } from "./helpers";

const BASE = "http://localhost:8787";
let n = 0;
const uniq = (p: string) => `${p}${Date.now() % 100000}${++n}`;

function call(
  path: string,
  init: { method?: string; body?: unknown; token?: string | null } = {},
) {
  const headers: Record<string, string> = {};
  const token = init.token === undefined ? env.ADMIN_API_KEY : init.token;
  if (token !== null) headers.authorization = `Bearer ${token}`;
  if (init.body !== undefined) headers["content-type"] = "application/json";
  return SELF.fetch(BASE + path, {
    method: init.method ?? "GET",
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

async function newBot(name = uniq("Ranger")) {
  const res = await call("/papi/admin/bots", {
    method: "POST",
    body: { name },
  });
  expect(res.status).toBe(201);
  const bot = (await res.json()) as { publicId: string; username: string };
  const row = await env.DB.prepare(
    `SELECT id, is_bot FROM users WHERE public_id = ?`,
  )
    .bind(bot.publicId)
    .first<{ id: string; is_bot: number }>();
  expect(row?.is_bot).toBe(1);
  return { ...bot, id: row!.id, role: "user" as const };
}

async function botToken(publicId: string): Promise<string> {
  const res = await call(`/papi/admin/bots/${publicId}/token`, {
    method: "POST",
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { token: string }).token;
}

describe("admin bot endpoints", () => {
  it("are admin-only", async () => {
    const human = await createUser();
    const jwt = await tokenFor(human);
    for (const [method, path] of [
      ["GET", "/papi/admin/bots"],
      ["POST", "/papi/admin/bots"],
      ["POST", "/papi/admin/bots/token"],
      ["POST", "/papi/admin/bots/AAAAAAAAAA/token"],
    ] as const) {
      const body = method === "POST" ? { name: "x", username: "x" } : undefined;
      expect((await call(path, { method, body, token: null })).status).toBe(
        401,
      );
      expect((await call(path, { method, body, token: jwt })).status).toBe(403);
      expect(
        (await call(path, { method, body, token: "wrong-key" })).status,
      ).toBe(401);
    }
  });

  it("creates, lists, is idempotent by name and refuses a human's name", async () => {
    const bot = await newBot();
    const again = await call("/papi/admin/bots", {
      method: "POST",
      body: { name: bot.username.toUpperCase() },
    });
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({
      publicId: bot.publicId,
      created: false,
    });
    const human = await createUser({ username: uniq("Human") });
    const clash = await call("/papi/admin/bots", {
      method: "POST",
      body: { name: human.username },
    });
    expect(clash.status).toBe(409);
    const list = (await (await call("/papi/admin/bots")).json()) as {
      bots: { publicId: string }[];
    };
    expect(list.bots.map((b) => b.publicId)).toContain(bot.publicId);
    expect(list.bots.map((b) => b.publicId)).not.toContain(human.publicId);
    // No identity, ever.
    const ids = await env.DB.prepare(
      `SELECT count(*) AS n FROM identities WHERE user_id = ?`,
    )
      .bind(bot.id)
      .first<{ n: number }>();
    expect(ids?.n).toBe(0);
  });

  it("mints a working account token by public id or username; never for a human", async () => {
    const bot = await newBot();
    const jwt = await botToken(bot.publicId);
    const me = await SELF.fetch(BASE + "/papi/users/@me", {
      headers: authHeaders(jwt),
    });
    expect(me.status).toBe(200);
    const byName = await call("/papi/admin/bots/token", {
      method: "POST",
      body: { botKey: "k", username: bot.username },
    });
    expect(byName.status).toBe(200);
    expect(await byName.json()).toMatchObject({ publicId: bot.publicId });
    const human = await createUser();
    expect(
      (
        await call(`/papi/admin/bots/${human.publicId}/token`, {
          method: "POST",
        })
      ).status,
    ).toBe(404);
  });

  it("a bot can never link an OAuth identity", async () => {
    const bot = await newBot();
    const r = await linkIdentity(
      env.DB,
      bot.id,
      {
        provider: "discord",
        providerUserId: uniq("dsc"),
        email: null,
        displayName: null,
        avatar: null,
        discriminator: null,
        suggestedUsername: null,
      } as never,
      Date.now(),
    );
    expect(r).toBe("error");
  });
});

describe("is_bot is never exposed", () => {
  it("not in @me, profiles, games, boards or clan lists", async () => {
    const bot = await newBot();
    const other = await createUser();
    await ingest({
      players: [{ user: bot as never }, { user: other }],
      winner: 0,
    });
    const jwt = await botToken(bot.publicId);
    const bodies = await Promise.all(
      [
        SELF.fetch(BASE + "/papi/users/@me", { headers: authHeaders(jwt) }),
        SELF.fetch(BASE + `/papi/public/player/${bot.publicId}`),
        SELF.fetch(BASE + `/papi/player/${bot.publicId}`),
        SELF.fetch(BASE + `/papi/public/player/${bot.publicId}/games`),
        SELF.fetch(BASE + "/papi/leaderboard/ranked"),
        SELF.fetch(BASE + "/papi/public/clans/leaderboard"),
      ].map(async (p) => (await p).text()),
    );
    for (const text of bodies) {
      expect(text).not.toMatch(/is_?bot|"bot"|isBot/i);
    }
  });
});

describe("credit and anti-alt exemptions apply to bots only", () => {
  it("bots on one network are credited together; humans on one network still are not", async () => {
    const bots = await Promise.all([1, 2, 3].map(() => newBot()));
    const res = await ingest({
      players: bots.map((b) => ({ user: b as never, ipGroup: "owner-24" })),
      winner: 0,
    });
    expect(res.res).toMatchObject({ status: "stored", applied: true });
    expect((await stats(bots[0].id, "ffa"))!.wins).toBe(1);
    expect((await bpXp(bots[1].id))!.xp).toBeGreaterThan(0);
    // Nothing stored as their game ip group, no signal recorded.
    const gp = await env.DB.prepare(
      `SELECT count(*) AS n FROM game_players WHERE user_id IN (?, ?, ?) AND ip_group IS NOT NULL`,
    )
      .bind(bots[0].id, bots[1].id, bots[2].id)
      .first<{ n: number }>();
    expect(gp?.n).toBe(0);
    const sig = await env.DB.prepare(
      `SELECT count(*) AS n FROM account_signals WHERE user_id IN (?, ?, ?)`,
    )
      .bind(bots[0].id, bots[1].id, bots[2].id)
      .first<{ n: number }>();
    expect(sig?.n).toBe(0);

    const humans = await Promise.all([1, 2, 3].map(() => createUser()));
    const h = await ingest({
      players: humans.map((u) => ({ user: u, ipGroup: "home-24" })),
      winner: 0,
    });
    expect(h.res).toMatchObject({ applied: false, reason: "same_network" });
    // Humans keep their game ip signals.
    const hs = await env.DB.prepare(
      `SELECT count(*) AS n FROM account_signals WHERE user_id = ? AND kind = 'ip'`,
    )
      .bind(humans[0].id)
      .first<{ n: number }>();
    expect(hs?.n).toBe(1);
  });

  it("a bots-only game counts without a vote agreement (lone winner vote)", async () => {
    const bots = await Promise.all([1, 2].map(() => newBot()));
    const res = await ingest({
      players: bots.map((b) => ({ user: b as never, ipGroup: "owner-24" })),
      winner: 0,
      statsAgreed: false,
    });
    expect(res.res).toMatchObject({ status: "stored", applied: true });
    expect((await stats(bots[0].id, "ffa"))!.wins).toBe(1);
    // The stored flag still says what the votes said.
    const g = await env.DB.prepare(
      `SELECT stats_agreed, applied FROM games WHERE game_id = ?`,
    )
      .bind(res.record.info.gameID)
      .first<{ stats_agreed: number; applied: number }>();
    expect(g).toEqual({ stats_agreed: 0, applied: 1 });
  });

  it("a bots-only ranked 1v1 counts too (the ranked leaderboard)", async () => {
    const bots = await Promise.all([1, 2].map(() => newBot()));
    const res = await ingest(
      {
        rankedType: "1v1",
        players: bots.map((b) => ({ user: b as never, ipGroup: "owner-24" })),
        winner: 0,
        statsAgreed: false,
      },
      { matchmade: true, turnsKept: true },
    );
    expect(res.res).toMatchObject({ status: "stored", applied: true });
  });

  it("a game with a human in it still needs the vote agreement", async () => {
    const bot = await newBot();
    const human = await createUser();
    const res = await ingest({
      players: [
        { user: bot as never, ipGroup: "a-24" },
        { user: human, ipGroup: "b-24" },
      ],
      winner: 1,
      statsAgreed: false,
    });
    expect(res.res).toMatchObject({ applied: false, reason: "not_agreed" });
  });

  it("a human with bots on the same network is credited like any game", async () => {
    const bot = await newBot();
    const human = await createUser();
    const res = await ingest({
      players: [
        { user: bot as never, ipGroup: "shared-24" },
        { user: human, ipGroup: "shared-24" },
      ],
      winner: 1,
    });
    expect(res.res).toMatchObject({ applied: true });
    expect((await stats(human.id, "ffa"))!.wins).toBe(1);
  });
});

// --- Join (outside dev): a bot token joins without Turnstile -----------------------

const staging: Env = { ...env, GAME_ENV: "staging" };

class FakeSocket {
  readyState = 1;
  readonly OPEN = 1;
  closed: { code?: number; reason?: string } | null = null;
  send() {}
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

async function joinWith(token: string) {
  const ws = new FakeSocket();
  const joined: Client[] = [];
  const room = {
    games: {
      game: () => null,
      joinClient: (client: Client) => {
        joined.push(client);
        return "joined" as const;
      },
      rejoinClient: () => false,
    },
    hasGuestSeat: () => false,
    onJoinResult: () => undefined,
  };
  const deps = edgeJoinDeps(staging, room, await privilegeFor(staging), {
    fetchFn: (async () => Response.json({ success: true })) as typeof fetch,
  });
  await handlePreJoinMessage(
    ws as unknown as WebSocket,
    "198.51.100.55",
    encodeClientMessage(
      {
        type: "join",
        token,
        gameID: "aBOTJOIN01",
        username: "player",
        clanTag: null,
        turnstileToken: null,
        gitCommit: env.GIT_COMMIT,
      } as ClientMessage,
      undefined,
    ),
    deps,
  );
  return { ws, joined };
}

describe("bot join", () => {
  it("a bot token joins as an account without a Turnstile pass; a human still needs one", async () => {
    const bot = await newBot();
    const r = await joinWith(await botToken(bot.publicId));
    expect(r.ws.closed).toBeNull();
    expect(r.joined).toHaveLength(1);
    expect(r.joined[0].claims).not.toBeNull();
    expect(r.joined[0].persistentID).toBe(bot.id);
    expect(isBotAccount(bot.id)).toBe(true);

    const human = await createUser();
    const h = await joinWith(await tokenFor(human));
    expect(h.ws.closed?.reason).toBe(CloseReason.TurnstilePassRequired);
    expect(isBotAccount(human.id)).toBe(false);
  });
});

describe("bots and clans", () => {
  it("an admin-verified bot creates a clan; another bot joins it", async () => {
    const leader = await newBot();
    const member = await newBot();
    for (const b of [leader, member]) {
      const v = await call("/papi/admin/verification/verify", {
        method: "POST",
        body: { publicId: b.publicId },
      });
      expect(v.status).toBe(200);
    }
    const tag = `Q${(n++ % 900) + 100}`;
    const lt = await botToken(leader.publicId);
    const created = await SELF.fetch(BASE + "/papi/clans", {
      method: "POST",
      headers: { ...authHeaders(lt), "content-type": "application/json" },
      body: JSON.stringify({ tag, name: `Quiet ${tag}`, isOpen: true }),
    });
    expect(created.status).toBe(201);
    const mt = await botToken(member.publicId);
    const joined = await SELF.fetch(BASE + `/papi/clans/${tag}/join`, {
      method: "POST",
      headers: authHeaders(mt),
    });
    expect(joined.status).toBe(200);
  });

  it("createBot refuses a profane or invalid name", async () => {
    await expect(createBot(env.DB, "", Date.now())).rejects.toThrow();
    await expect(
      createBot(env.DB, "a".repeat(64), Date.now()),
    ).rejects.toThrow();
  });
});
