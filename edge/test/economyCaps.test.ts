// Economy caps from the security audit (docs/Frontliner-Security-Audit-1.md):
//   #1   a claim that repeats one item credits it once
//   #4   matchmade ranked credit waits for the verifier; ranked XP is capped
//        per UTC day and per opponent pair; no rematch pairing (#17)
//   #6   per-user daily mutation caps, per-endpoint caps, the D1 write budget
//   #9   no credit for games with host cheats or a lowered win threshold

import { GameType } from "@openfront/engine-api/game/GameTypes";
import {
  BattlePassClaimResponseSchema,
  RankedClaimResponseSchema,
} from "@openfront/shared/FrontlinerApiSchemas";
import {
  BP_XP_PER_GAME,
  BP_XP_PER_WIN,
  PASS_CAPS_FREE,
  utcDay,
} from "@openfront/shared/FrontlinerRewards";
import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  RANKED_DAILY_XP_CAP,
  RANKED_PAIR_DAILY_GAMES,
} from "../src/core/economy/gameCredit";
import { applyVerdict } from "../src/core/economy/verify";
import { ingestGameRecord } from "../src/core/ingest";
import {
  HttpError,
  limitMutationRate,
  MUTATION_KIND_CAPS,
  MUTATIONS_PER_DAY,
  requireWriteBudget,
  resetWriteBudgetCache,
} from "../src/http";
import { findMatch, pairKey } from "../src/lobby/Matchmaking";
import {
  bpXp,
  buildGame,
  ingest,
  ledgerSum,
  stats,
  wallet,
} from "./gameFixtures";
import { authHeaders, createUser, tokenFor, type TestUser } from "./helpers";

const BASE = "http://localhost:8787";
const ADMIN = authHeaders("test-admin-api-key");
const DIGEST = "d".repeat(64);

async function call(
  u: TestUser | null,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return SELF.fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(u ? authHeaders(await tokenFor(u)) : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

async function grant(u: TestUser, body: Record<string, unknown>) {
  const res = await call(
    null,
    "POST",
    "/papi/admin/grant",
    { publicId: u.publicId, ...body },
    ADMIN,
  );
  expect(res.status).toBe(200);
}

async function expectLedgerMatchesWallet(u: TestUser) {
  const l = (await ledgerSum(u.id))!;
  const w = (await wallet(u.id))!;
  expect([l.caps, l.common, l.rare, l.plutonium]).toEqual([
    w.caps,
    w.common_tickets,
    w.rare_tickets,
    w.plutonium,
  ]);
}

async function rankedXp(userId: string) {
  return env.DB.prepare(
    `SELECT xp, rx_today, rx_day FROM ranked_progress WHERE user_id = ?`,
  )
    .bind(userId)
    .first<{ xp: number; rx_today: number; rx_day: number }>();
}

/** A matchmade, agreed ranked 1v1 that player `winner` (0 or 1) won. */
function ranked1v1(a: TestUser, b: TestUser, winner: 0 | 1) {
  return {
    rankedType: "1v1" as const,
    players: [{ user: a }, { user: b }],
    winner,
  };
}

describe("audit #1: a repeated claim item credits once", () => {
  it("100 copies of one battle-pass item pay one level", async () => {
    const u = await createUser();
    const res = await call(u, "POST", "/papi/battlepass/claim", {
      items: Array.from({ length: 100 }, () => ({ track: "free", level: 1 })),
    });
    expect(res.status).toBe(200);
    const body = BattlePassClaimResponseSchema.parse(await res.json());
    expect(body.granted).toEqual({
      caps: PASS_CAPS_FREE,
      commonTickets: 0,
      rareTickets: 0,
      skins: [],
      duplicates: [],
      plutonium: 0,
    });
    expect((await wallet(u.id))!.caps).toBe(PASS_CAPS_FREE);
    await expectLedgerMatchesWallet(u);
  });

  it("100 copies of one ranked level pay one level, from either mode", async () => {
    const u = await createUser();
    await grant(u, { rankedXp: { xp: 4_000 } }); // level 5
    const r1 = await call(u, "POST", "/papi/ranked/claim", {
      levels: Array.from({ length: 100 }, () => 5),
    });
    expect(RankedClaimResponseSchema.parse(await r1.json()).granted).toEqual({
      caps: 100,
      skins: [],
      duplicates: [],
      plutonium: 0,
    });
    const r2 = await call(u, "POST", "/papi/ranked/claim", {
      levels: Array.from({ length: 100 }, () => 1),
    });
    expect(RankedClaimResponseSchema.parse(await r2.json()).granted).toEqual({
      caps: 25,
      skins: [],
      duplicates: [],
      plutonium: 0,
    });
    // The shared track (migration 0006): a claimed level pays 0 again,
    // whichever mode an older client names.
    for (const mode of ["1v1", "2v2"]) {
      const again = await call(u, "POST", "/papi/ranked/claim", {
        mode,
        levels: [1, 5],
      });
      expect(
        RankedClaimResponseSchema.parse(await again.json()).granted,
      ).toEqual({ caps: 0, skins: [], duplicates: [], plutonium: 0 });
    }
    expect((await wallet(u.id))!.caps).toBe(125);
    await expectLedgerMatchesWallet(u);
  });
});

describe("audit #4, #17: ranked credit caps", () => {
  it("20 agreed 1v1s between one pair credit ranked XP and Elo only for the first games of the day", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    const base = Date.now();
    for (let i = 0; i < 20; i++) {
      const { res } = await ingest(ranked1v1(a, b, (i % 2) as 0 | 1), {
        matchmade: true,
        now: base + i,
      });
      expect(res).toMatchObject({ status: "stored", applied: true });
    }
    // Game 1: a won (350), game 2: b won (a lost, 150).
    expect((await rankedXp(a.id))!.xp).toBe(500);
    expect((await rankedXp(b.id))!.xp).toBe(500);
    const sa = (await stats(a.id, "1v1"))!;
    const sb = (await stats(b.id, "1v1"))!;
    expect(sa.wins + sa.losses).toBe(RANKED_PAIR_DAILY_GAMES);
    expect(sb.wins + sb.losses).toBe(RANKED_PAIR_DAILY_GAMES);
    // Battle-pass XP has no daily limit: every game still counts in full.
    expect((await bpXp(a.id))!.xp).toBe(
      10 * BP_XP_PER_WIN + 10 * BP_XP_PER_GAME,
    );
  });

  it("ranked XP is capped per UTC day across different opponents", async () => {
    const a = await createUser();
    const now = Date.now();
    for (let i = 0; i < 10; i++) {
      const b = await createUser();
      await ingest(ranked1v1(a, b, 0), { matchmade: true, now: now + i });
    }
    const rx = (await rankedXp(a.id))!;
    expect(rx.xp).toBe(RANKED_DAILY_XP_CAP);
    expect(rx.rx_today).toBe(RANKED_DAILY_XP_CAP);
    expect(rx.rx_day).toBe(utcDay(now));
    // The next day starts a fresh cap.
    const c = await createUser();
    await ingest(ranked1v1(a, c, 0), {
      matchmade: true,
      now: now + 86_400_000,
    });
    expect((await rankedXp(a.id))!.xp).toBe(RANKED_DAILY_XP_CAP + 350);
  });

  it("an agreed matchmade ranked game waits for the verifier", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    const { res, record, clientIds } = await ingest(ranked1v1(a, b, 0), {
      matchmade: true,
      turnsKept: true,
    });
    expect(res).toMatchObject({
      status: "stored",
      verifyState: "pending",
      applied: false,
      reason: "pending_verification",
      credited: [],
    });
    expect(await stats(a.id, "1v1")).toBeNull();
    expect(await rankedXp(a.id)).toBeNull();
    expect((await bpXp(a.id))!.xp).toBe(0);
    const verdict = await applyVerdict(
      env.DB,
      record.info.gameID,
      ["player", clientIds[0]],
      DIGEST,
    );
    expect(verdict).toMatchObject({ status: "verified" });
    expect((await stats(a.id, "1v1"))!.wins).toBe(1);
    expect((await rankedXp(a.id))!.xp).toBe(350);
  });

  it("held games of one pair are judged by ingest order, whatever order they verify in", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    const base = Date.now();
    const games = [];
    for (let i = 0; i < 3; i++) {
      games.push(
        await ingest(ranked1v1(a, b, 0), {
          matchmade: true,
          turnsKept: true,
          now: base + i,
        }),
      );
    }
    for (const g of [...games].reverse()) {
      await applyVerdict(
        env.DB,
        g.record.info.gameID,
        ["player", g.clientIds[0]],
        DIGEST,
      );
    }
    const sa = (await stats(a.id, "1v1"))!;
    expect(sa.wins).toBe(RANKED_PAIR_DAILY_GAMES);
    expect((await rankedXp(a.id))!.xp).toBe(350 * RANKED_PAIR_DAILY_GAMES);
  });

  it("matchmaking does not pair two accounts again within the cooldown", () => {
    const now = 1_000_000;
    const q = [
      { publicId: "a", elo: 1000, joinedAt: now },
      { publicId: "b", elo: 1000, joinedAt: now },
    ];
    expect(findMatch("1v1", q, now)).toEqual({ teams: [["a"], ["b"]] });
    const recent = new Set([pairKey("b", "a")]);
    expect(findMatch("1v1", q, now, recent)).toBeNull();
    const withC = [...q, { publicId: "c", elo: 1010, joinedAt: now }];
    expect(findMatch("1v1", withC, now, recent)).toEqual({
      teams: [["a"], ["c"]],
    });
    const four = ["a", "b", "c", "d"].map((p) => ({
      publicId: p,
      elo: 1000,
      joinedAt: now,
    }));
    expect(findMatch("2v2", four, now, recent)).toBeNull();
  });
});

describe("audit #9: custom rules earn nothing", () => {
  async function privateGame(config: Record<string, unknown>) {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    const built = buildGame({
      gameType: GameType.Private,
      players: [{ user: a }, { user: b }],
      winner: 0,
    });
    Object.assign(built.record.info.config, config);
    const res = await ingestGameRecord(env.DB, built.record, built.opts);
    return { a, res };
  }

  it("host cheats or a lowered win threshold give no credit", async () => {
    for (const config of [
      { hostCheats: { infiniteGold: true } },
      { hostCheats: { startingGold: 1_000_000 } },
      { infiniteTroops: true },
      { instantBuild: true },
      { winThresholdTenths: 100 },
    ]) {
      const { a, res } = await privateGame(config);
      expect(res).toMatchObject({
        status: "stored",
        applied: false,
        reason: "custom_rules",
        credited: [],
      });
      expect((await bpXp(a.id))!.xp).toBe(0);
    }
  });

  it("a private game with default rules still earns", async () => {
    for (const config of [
      {},
      { hostCheats: {} },
      { winThresholdTenths: 900 },
    ]) {
      const { a, res } = await privateGame(config);
      expect(res).toMatchObject({ status: "stored", applied: true });
      expect((await bpXp(a.id))!.xp).toBeGreaterThan(0);
    }
  });
});

describe("audit #6: daily mutation caps and the write budget", () => {
  const today = () => utcDay(Date.now());

  async function setCounters(
    u: TestUser,
    c: { day: number; count?: number; equip?: number; claim?: number },
  ) {
    await env.DB.prepare(
      `UPDATE users SET mut_day = ?, mut_count = ?, mut_equip = ?, mut_claim = ?
        WHERE id = ?`,
    )
      .bind(c.day, c.count ?? 0, c.equip ?? 0, c.claim ?? 0, u.id)
      .run();
  }

  async function counters(u: TestUser) {
    return env.DB.prepare(
      `SELECT mut_day, mut_count, mut_equip, mut_claim, rl_tokens FROM users WHERE id = ?`,
    )
      .bind(u.id)
      .first<{
        mut_day: number;
        mut_count: number;
        mut_equip: number;
        mut_claim: number;
        rl_tokens: number;
      }>();
  }

  const claim = (u: TestUser) =>
    call(u, "POST", "/papi/battlepass/claim", {
      items: [{ track: "free", level: 1 }],
    });

  it("the daily cap gives 429 with tokens left in the bucket", async () => {
    const u = await createUser();
    await setCounters(u, { day: today(), count: MUTATIONS_PER_DAY });
    expect((await counters(u))!.rl_tokens).toBeGreaterThanOrEqual(1);
    expect((await claim(u)).status).toBe(429);
    expect(
      (await call(u, "PUT", "/papi/users/@me/equipped", { skin: null })).status,
    ).toBe(429);
    // An older day's count does not carry over.
    await setCounters(u, { day: today() - 1, count: MUTATIONS_PER_DAY });
    expect((await claim(u)).status).toBe(200);
    expect(await counters(u)).toMatchObject({
      mut_day: today(),
      mut_count: 1,
      mut_claim: 1,
      mut_equip: 0,
    });
  });

  it("per-endpoint caps: equip and claims", async () => {
    const u = await createUser();
    expect(
      (await call(u, "PUT", "/papi/users/@me/equipped", { skin: null })).status,
    ).toBe(204);
    expect(await counters(u)).toMatchObject({ mut_count: 1, mut_equip: 1 });
    await setCounters(u, {
      day: today(),
      count: 1,
      equip: MUTATION_KIND_CAPS.equip,
    });
    expect(
      (await call(u, "PUT", "/papi/users/@me/equipped", { skin: null })).status,
    ).toBe(429);
    // Other mutations still go through.
    expect((await claim(u)).status).toBe(200);
    await setCounters(u, {
      day: today(),
      count: 1,
      claim: MUTATION_KIND_CAPS.claim,
    });
    expect((await claim(u)).status).toBe(429);
    expect(
      (await call(u, "PUT", "/papi/users/@me/equipped", { skin: null })).status,
    ).toBe(204);
  });

  it("non-essential writes stop near the D1 daily write quota", async () => {
    const u = await createUser();
    const now = Date.now();
    resetWriteBudgetCache();
    try {
      await expect(requireWriteBudget(env.DB, now)).resolves.toBeUndefined();
      // 30k mutations x 3 rows is over 80% of 100k rows.
      await setCounters(u, { day: utcDay(now), count: 30_000 });
      resetWriteBudgetCache();
      const err = await requireWriteBudget(env.DB, now).catch((e) => e);
      expect(err).toBeInstanceOf(HttpError);
      expect((err as HttpError).status).toBe(429);
    } finally {
      await setCounters(u, { day: 0 });
      resetWriteBudgetCache();
    }
  });

  it("the cross-isolate mutation limiter refuses, and fails open", async () => {
    const refuse = {
      limit: async () => ({ success: false }),
    } as unknown as RateLimit;
    const broken = {
      limit: async () => {
        throw new Error("down");
      },
    } as unknown as RateLimit;
    const err = await limitMutationRate(
      { MUTATION_RATE_LIMITER: refuse },
      "u1",
    ).catch((e) => e);
    expect((err as HttpError).status).toBe(429);
    await expect(
      limitMutationRate({ MUTATION_RATE_LIMITER: broken }, "u1"),
    ).resolves.toBeUndefined();
    await expect(limitMutationRate({}, "u1")).resolves.toBeUndefined();
  });
});
