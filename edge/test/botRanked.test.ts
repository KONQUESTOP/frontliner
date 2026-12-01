// Bot accounts in ranked (core/bots.ts): they queue without Verified status,
// meet each other from one network and without the rematch cooldown, their
// agreed bot-only games are credited at once with no daily repeated-pair
// limit, and they are listed on the ladders. A person keeps every normal rule,
// against other people and against bots.

import { GameMode } from "@openfront/engine-api/game/GameTypes";
import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBot } from "../src/core/bots";
import { matchmakingStub } from "../src/core/contracts";
import { buildLadder } from "../src/core/economy/boards";
import { RANKED_PAIR_DAILY_GAMES } from "../src/core/economy/gameCredit";
import {
  findMatch,
  pairKey,
  sameNetwork,
  type MatchCandidate,
} from "../src/lobby/Matchmaking";
import { MatchSocket, sleep, waitUntil } from "./gameClient";
import { ingest, stats } from "./gameFixtures";
import { createUser, tokenFor, type TestUser } from "./helpers";

vi.setConfig({ testTimeout: 60_000 });

const closers: { close(): void }[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) c.close();
  await sleep(100);
});

let n = 0;
async function newBot(): Promise<TestUser> {
  const name = `Rbot${Date.now() % 100000}${++n}`;
  const { bot } = await createBot(env.DB, name, Date.now());
  const row = await env.DB.prepare(`SELECT id FROM users WHERE public_id = ?`)
    .bind(bot.publicId)
    .first<{ id: string }>();
  return {
    id: row!.id,
    publicId: bot.publicId,
    username: bot.username ?? name,
    role: "user",
  };
}

describe("findMatch with bots", () => {
  const now = 100_000;
  const c = (
    publicId: string,
    ipGroup: string,
    bot = false,
    elo = 1000,
  ): MatchCandidate => ({
    publicId,
    elo,
    joinedAt: now,
    ipGroup,
    ...(bot ? { bot: true } : {}),
  });

  it("two bots on one network meet in 1v1; two people on one network still do not", () => {
    expect(
      findMatch("1v1", [c("b1", "home", true), c("b2", "home", true)], now),
    ).toEqual({ teams: [["b1"], ["b2"]] });
    expect(
      findMatch("1v1", [c("h1", "home"), c("h2", "home")], now),
    ).toBeNull();
  });

  it("a bot is its own network for a person too", () => {
    expect(sameNetwork(c("b1", "home", true), c("h1", "home"))).toBe(false);
    expect(sameNetwork(c("h1", "home"), c("h2", "home"))).toBe(true);
    expect(sameNetwork(c("h1", "home"), c("h2", "work"))).toBe(false);
  });

  it("four bots of one network fill a 2v2", () => {
    const four = ["b1", "b2", "b3", "b4"].map((p) => c(p, "home", true));
    const m = findMatch("2v2", four, now);
    expect(m?.teams.flat().sort()).toEqual(["b1", "b2", "b3", "b4"]);
  });

  it("two bots skip the rematch cooldown; a bot and a person keep it", () => {
    const bots = [c("b1", "home", true), c("b2", "home", true)];
    const recentBots = new Set([pairKey("b1", "b2")]);
    expect(findMatch("1v1", bots, now, recentBots)).toEqual({
      teams: [["b1"], ["b2"]],
    });
    const mixed = [c("b1", "home", true), c("h1", "elsewhere")];
    const recentMixed = new Set([pairKey("b1", "h1")]);
    expect(findMatch("1v1", mixed, now)).toEqual({ teams: [["b1"], ["h1"]] });
    expect(findMatch("1v1", mixed, now, recentMixed)).toBeNull();
    const people = [c("h1", "g1"), c("h2", "g2")];
    expect(
      findMatch("1v1", people, now, new Set([pairKey("h1", "h2")])),
    ).toBeNull();
  });
});

describe("Matchmaking with bot accounts", () => {
  it("queues an unverified bot and matches two bots twice in a row", async () => {
    const [b1, b2] = await Promise.all([newBot(), newBot()]);
    for (let round = 0; round < 2; round++) {
      const m1 = await MatchSocket.open("1v1", "198.51.100.240");
      const m2 = await MatchSocket.open("1v1", "198.51.100.240");
      closers.push(m1, m2);
      m1.join(await tokenFor(b1, "bot"));
      m2.join(await tokenFor(b2, "bot"));
      const a1 = await waitUntil(() => m1.assignment(), 10_000, "assignment 1");
      const a2 = await waitUntil(() => m2.assignment(), 10_000, "assignment 2");
      expect(a1.gameId).toBe(a2.gameId);
      m1.close();
      m2.close();
    }
    expect(await matchmakingStub(env, "1v1").queueSize()).toMatchObject({
      count: 0,
    });
  });

  it("still refuses an unverified person (4103)", async () => {
    const u = await createUser();
    const m = await MatchSocket.open("2v2", "198.51.100.241");
    closers.push(m);
    m.join(await tokenFor(u));
    const closed = await waitUntil(() => m.closed, 10_000, "close");
    expect(closed.code).toBe(4103);
  });
});

/** A matchmade, ranked 1v1 that player `winner` won, held like a live one. */
function ranked1v1(a: TestUser, b: TestUser, winner: 0 | 1, ip?: string) {
  return {
    rankedType: "1v1" as const,
    players: [
      { user: a, ipGroup: ip },
      { user: b, ipGroup: ip },
    ],
    winner,
  };
}

describe("ranked credit for bot games", () => {
  it("an agreed bot-only ranked game is credited at once; with a person it waits", async () => {
    const [b1, b2] = await Promise.all([newBot(), newBot()]);
    const { res } = await ingest(ranked1v1(b1, b2, 0, "owner-24"), {
      matchmade: true,
      turnsKept: true,
    });
    expect(res).toMatchObject({
      status: "stored",
      applied: true,
      verifyState: "none",
    });
    expect((await stats(b1.id, "1v1"))!.wins).toBe(1);
    expect((await stats(b2.id, "1v1"))!.losses).toBe(1);

    const human = await createUser({ verified: true });
    const mixed = await ingest(ranked1v1(b1, human, 1), {
      matchmade: true,
      turnsKept: true,
    });
    expect(mixed.res).toMatchObject({
      applied: false,
      verifyState: "pending",
      reason: "pending_verification",
    });
    expect(await stats(human.id, "1v1")).toBeNull();
  });

  // A bot-only game rarely has agreed votes (the loser leaves before voting
  // and the edge cannot replay a lone vote), so it counts without the
  // agreement (ingest.ts), ranked included.
  it("a bot-only ranked game counts even though its votes did not agree", async () => {
    const [b1, b2] = await Promise.all([newBot(), newBot()]);
    const { res } = await ingest(
      { ...ranked1v1(b1, b2, 0), statsAgreed: false },
      { matchmade: true, turnsKept: true },
    );
    expect(res).toMatchObject({ applied: true, verifyState: "none" });
    expect((await stats(b1.id, "1v1"))!.wins).toBe(1);
  });

  it("a bot game with a player who has no live account here still waits", async () => {
    const [b1, b2, b3] = await Promise.all([newBot(), newBot(), newBot()]);
    const person = await createUser({ verified: true });
    const { res } = await ingest(
      {
        rankedType: "2v2",
        mode: GameMode.Team,
        players: [
          { user: b1, team: "Red" },
          { user: b2, team: "Red" },
          { user: b3, team: "Blue" },
          // Signed in, but the server never saw them authenticate.
          { user: person, team: "Blue", unauthed: true },
        ],
        winner: { team: "Red" },
      },
      { matchmade: true, turnsKept: true },
    );
    expect(res).toMatchObject({ applied: false, verifyState: "pending" });
  });

  it("two bots have no daily repeated-pair limit; a bot and a person do", async () => {
    const [b1, b2] = await Promise.all([newBot(), newBot()]);
    const base = Date.now();
    const games = RANKED_PAIR_DAILY_GAMES + 4;
    for (let i = 0; i < games; i++) {
      await ingest(ranked1v1(b1, b2, (i % 2) as 0 | 1), {
        matchmade: true,
        turnsKept: true,
        now: base + i,
      });
    }
    const s1 = (await stats(b1.id, "1v1"))!;
    expect(s1.wins + s1.losses).toBe(games);

    const human = await createUser({ verified: true });
    for (let i = 0; i < games; i++) {
      await ingest(ranked1v1(b1, human, 1), {
        matchmade: true,
        now: base + 100 + i,
      });
    }
    const sh = (await stats(human.id, "1v1"))!;
    expect(sh.wins + sh.losses).toBe(RANKED_PAIR_DAILY_GAMES);
    // b1's bot-vs-bot games are unaffected by the person's cap.
    const after = (await stats(b1.id, "1v1"))!;
    expect(after.wins + after.losses).toBe(games + RANKED_PAIR_DAILY_GAMES);
  });

  it("the ladder lists bots with enough games, and never an unverified person", async () => {
    const [b1, b2] = await Promise.all([newBot(), newBot()]);
    const member = await createUser();
    const base = Date.now();
    for (let i = 0; i < 6; i++) {
      await ingest(ranked1v1(b1, b2, 0), {
        matchmade: true,
        turnsKept: true,
        now: base + i,
      });
    }
    for (let i = 0; i < 10; i++) {
      await ingest(
        {
          players: [{ user: member }, { user: b1 }],
          winner: 0,
        },
        { now: base + 10 + i },
      );
    }
    const ladder = await buildLadder(env.DB, "1v1");
    const ids = ladder.map((e) => e.public_id);
    expect(ids).toContain(b1.publicId);
    expect(ids).toContain(b2.publicId);
    // Listed, but without the Verified badge: a bot has no verification.
    expect(ladder.find((e) => e.public_id === b1.publicId)?.verified).toBe(
      false,
    );
    // Ten FFA games each: the bot is listed, the unverified person is not.
    const ffa = (await buildLadder(env.DB, "ffa")).map((e) => e.public_id);
    expect(ffa).toContain(b1.publicId);
    expect(ffa).not.toContain(member.publicId);
  });
});
