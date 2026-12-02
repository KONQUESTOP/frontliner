// WP3: game ingest and credit (§6.1) against D1.

import {
  GameMode,
  GameType,
  HumansVsNations,
} from "@openfront/engine-api/game/GameTypes";
import { GameXpResponseSchema } from "@openfront/shared/ApiSchemas";
import {
  BP_DAILY_XP_CAP,
  BP_DAILY_XP_UNLIMITED,
  BP_XP_PER_GAME,
  BP_XP_PER_WIN,
} from "@openfront/shared/FrontlinerRewards";
import {
  WIN_CAPS,
  WIN_CAPS_RANKED,
  WIN_CAPS_MIN_DURATION_S,
} from "@openfront/shared/FrontlinerWinReward";
import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { MIN_CREDIT_DURATION_S } from "../src/core/economy/gameCredit";
import { ingestGameRecord } from "../src/core/ingest";
import {
  bpXp,
  buildGame,
  ingest,
  ledgerSum,
  makeClan,
  stats,
  wallet,
} from "./gameFixtures";
import { authHeaders, createUser, tokenFor } from "./helpers";

const BASE = "http://localhost:8787";

async function users(n: number) {
  return Promise.all(Array.from({ length: n }, () => createUser()));
}

describe("ingest idempotency", () => {
  it("ingesting the same record twice applies credit once", async () => {
    const [a, b] = await users(2);
    const built = buildGame({ players: [{ user: a }, { user: b }], winner: 0 });
    const first = await ingestGameRecord(env.DB, built.record, built.opts);
    expect(first).toMatchObject({
      status: "stored",
      applied: true,
      bucket: "ffa",
    });
    if (first.status === "stored")
      expect(first.credited.sort()).toEqual([a.id, b.id].sort());
    const xpAfterFirst = (await bpXp(a.id))!.xp;
    const second = await ingestGameRecord(env.DB, built.record, built.opts);
    expect(second).toEqual({ status: "duplicate" });
    expect((await bpXp(a.id))!.xp).toBe(xpAfterFirst);
    expect((await stats(a.id, "ffa"))!.wins).toBe(1);
    expect((await ledgerSum(a.id))!.n).toBe(1);
  });

  it("two racing ingests of one game store and credit it once", async () => {
    const [a, b] = await users(2);
    const built = buildGame({ players: [{ user: a }, { user: b }], winner: 1 });
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        ingestGameRecord(env.DB, built.record, built.opts),
      ),
    );
    expect(results.filter((r) => r.status === "stored")).toHaveLength(1);
    expect((await stats(b.id, "ffa"))!.wins).toBe(1);
    expect((await stats(a.id, "ffa"))!.losses).toBe(1);
    expect((await bpXp(b.id))!.xp).toBe(BP_XP_PER_WIN);
  });
});

describe("winners and ratings", () => {
  it("matchmade 1v1: Elo +-20 at K=40, ranked XP, wins and losses", async () => {
    const [a, b] = await users(2);
    const { res } = await ingest(
      {
        rankedType: "1v1",
        players: [{ user: a }, { user: b }],
        winner: 0,
        durationS: 400,
      },
      { matchmade: true },
    );
    expect(res).toMatchObject({
      status: "stored",
      bucket: "1v1",
      applied: true,
    });
    const sa = (await stats(a.id, "1v1"))!;
    const sb = (await stats(b.id, "1v1"))!;
    expect([sa.wins, sa.losses, sb.wins, sb.losses]).toEqual([1, 0, 0, 1]);
    expect(sa.elo).toBeCloseTo(1020, 6);
    expect(sb.elo).toBeCloseTo(980, 6);
    expect(sa.peak_elo).toBeCloseTo(1020, 6);
    expect(sb.peak_elo).toBe(1000);
    const rp = await env.DB.prepare(
      `SELECT user_id, xp FROM ranked_progress WHERE user_id IN (?, ?)`,
    )
      .bind(a.id, b.id)
      .all<{ user_id: string; xp: number }>();
    const byUser = Object.fromEntries(rp.results.map((r) => [r.user_id, r.xp]));
    expect(byUser[a.id]).toBe(350); // win 300 + 5 min 50
    expect(byUser[b.id]).toBe(150);
    expect(await stats(a.id, "ffa")).toBeNull();
  });

  it("a ranked 1v1 that the matchmaker did not create gets no Elo", async () => {
    const [a, b] = await users(2);
    await ingest({
      rankedType: "1v1",
      players: [{ user: a }, { user: b }],
      winner: 0,
    });
    expect(await stats(a.id, "1v1")).toBeNull();
    expect((await bpXp(a.id))!.xp).toBeGreaterThan(0);
  });

  it("matchmade 2v2: team winner, team-average Elo", async () => {
    const [a, b, c, d] = await users(4);
    // c already rated 1100 with 20 games (K=32).
    await env.DB.prepare(
      `INSERT INTO player_stats (user_id, mode, wins, losses, elo, peak_elo) VALUES (?, '2v2', 10, 10, 1100, 1100)`,
    )
      .bind(c.id)
      .run();
    await ingest(
      {
        rankedType: "2v2",
        mode: GameMode.Team,
        players: [
          { user: a, team: "Red" },
          { user: b, team: "Red" },
          { user: c, team: "Blue" },
          { user: d, team: "Blue" },
        ],
        winner: { team: "Red" },
      },
      { matchmade: true },
    );
    const red = 1000;
    const blue = (1100 + 1000) / 2;
    const eRed = 1 / (1 + Math.pow(10, (blue - red) / 400));
    expect((await stats(a.id, "2v2"))!.elo).toBeCloseTo(
      1000 + 40 * (1 - eRed),
      6,
    );
    expect((await stats(b.id, "2v2"))!.wins).toBe(1);
    expect((await stats(c.id, "2v2"))!.elo).toBeCloseTo(
      1100 + 32 * (0 - (1 - eRed)),
      6,
    );
    expect((await stats(c.id, "2v2"))!.losses).toBe(11);
    expect((await stats(d.id, "2v2"))!.elo).toBeCloseTo(
      1000 - 40 * (1 - eRed),
      6,
    );
  });

  it("public FFA: winner +K(n-1)/n, others -K/n", async () => {
    const us = await users(4);
    await ingest({ players: us.map((u) => ({ user: u })), winner: 2 });
    expect((await stats(us[2].id, "ffa"))!.elo).toBeCloseTo(1030, 6);
    for (const i of [0, 1, 3]) {
      const s = (await stats(us[i].id, "ffa"))!;
      expect(s.elo).toBeCloseTo(990, 6);
      expect(s.losses).toBe(1);
    }
  });

  it("public team game: winners split the losers' rating", async () => {
    const us = await users(4);
    await ingest({
      mode: GameMode.Team,
      players: us.map((u, i) => ({ user: u, team: i < 2 ? "Red" : "Blue" })),
      winner: { team: "Blue" },
    });
    expect((await stats(us[2].id, "ffa"))!.elo).toBeCloseTo(1020, 6);
    expect((await stats(us[3].id, "ffa"))!.wins).toBe(1);
    expect((await stats(us[0].id, "ffa"))!.elo).toBeCloseTo(980, 6);
    expect((await stats(us[1].id, "ffa"))!.losses).toBe(1);
  });

  it("nation winner: every human loses, nobody moves", async () => {
    const us = await users(3);
    const { res, record } = await ingest({
      players: us.map((u) => ({ user: u })),
      winner: "nation",
    });
    expect(res).toMatchObject({ status: "stored", applied: true });
    for (const u of us) {
      const s = (await stats(u.id, "ffa"))!;
      expect([s.wins, s.losses, s.elo]).toEqual([0, 1, 1000]);
      expect((await bpXp(u.id))!.xp).toBe(BP_XP_PER_GAME); // played, no win
    }
    const won = await env.DB.prepare(
      `SELECT sum(won) AS w FROM game_players WHERE game_id = ?`,
    )
      .bind(record.info.gameID)
      .first<{ w: number }>();
    expect(won?.w).toBe(0);
  });

  it("HvN public games credit XP but no FFA rating; private games earn half XP", async () => {
    const [a, b, c, d] = await users(4);
    const { res } = await ingest({
      mode: GameMode.Team,
      playerTeams: HumansVsNations,
      players: [
        { user: a, team: "Humans" },
        { user: b, team: "Humans" },
      ],
      winner: { team: "Humans" },
    });
    expect(res).toMatchObject({ bucket: "hvn", applied: true });
    expect(await stats(a.id, "ffa")).toBeNull();
    expect((await bpXp(a.id))!.xp).toBe(BP_XP_PER_WIN);

    await ingest({
      gameType: GameType.Private,
      players: [{ user: c }, { user: d }],
      winner: 0,
    });
    expect((await bpXp(c.id))!.xp).toBe(BP_XP_PER_WIN / 2);
    expect(await stats(c.id, "ffa")).toBeNull();
  });
});

describe("who gets credit", () => {
  it("guests and unauthenticated clients get no user_id and no credit", async () => {
    const [a, b, victim] = await users(3);
    const { res, clientIds, record } = await ingest({
      players: [
        { user: a },
        { user: b },
        { username: "guest" },
        // Claims an account's UUID without presenting its JWT.
        { persistentId: victim.id },
        { user: victim, unauthed: true, clientId: undefined },
      ],
      winner: 3,
    });
    expect(res).toMatchObject({ status: "stored", applied: true });
    if (res.status === "stored")
      expect(res.credited.sort()).toEqual([a.id, b.id].sort());
    const rows = await env.DB.prepare(
      `SELECT client_id, user_id, won FROM game_players WHERE game_id = ? ORDER BY client_id`,
    )
      .bind(record.info.gameID)
      .all<{ client_id: string; user_id: string | null; won: number }>();
    const byCid = Object.fromEntries(rows.results.map((r) => [r.client_id, r]));
    expect(byCid[clientIds[0]].user_id).toBe(a.id);
    expect(byCid[clientIds[2]].user_id).toBeNull();
    expect(byCid[clientIds[3]].user_id).toBeNull();
    expect(byCid[clientIds[3]].won).toBe(1);
    expect(byCid[clientIds[4]].user_id).toBeNull();
    expect(await bpXp(victim.id)).toMatchObject({ xp: 0 });
    expect(await stats(victim.id, "ffa")).toBeNull();
  });

  it("one authenticated account is not enough", async () => {
    const [a] = await users(1);
    const { res } = await ingest({
      players: [{ user: a }, { username: "g" }],
      winner: 0,
    });
    expect(res).toMatchObject({ applied: false, reason: "too_few_accounts" });
    expect((await bpXp(a.id))!.xp).toBe(0);
  });

  it("a game where every account shares one ip_group earns nothing", async () => {
    const us = await users(3);
    const { res } = await ingest({
      players: us.map((u) => ({ user: u, ipGroup: "same-24" })),
      winner: 0,
    });
    expect(res).toMatchObject({
      status: "stored",
      applied: false,
      reason: "same_network",
    });
    for (const u of us) expect((await bpXp(u.id))!.xp).toBe(0);
    // Two of three on one network is fine.
    const vs = await users(3);
    const ok = await ingest({
      players: vs.map((u, i) => ({
        user: u,
        ipGroup: i < 2 ? "same-24" : "other",
      })),
      winner: 0,
    });
    expect(ok.res).toMatchObject({ applied: true });
  });

  it("too short, no winner, deleted and banned accounts", async () => {
    const [a, b, c] = await users(3);
    expect(
      (
        await ingest({
          players: [{ user: a }, { user: b }],
          winner: 0,
          durationS: 179,
        })
      ).res,
    ).toMatchObject({ applied: false, reason: "too_short" });
    expect(
      (await ingest({ players: [{ user: a }, { user: b }], winner: null })).res,
    ).toMatchObject({ applied: false, reason: "no_winner" });
    await env.DB.prepare(`UPDATE users SET role = 'banned' WHERE id = ?`)
      .bind(c.id)
      .run();
    expect(
      (await ingest({ players: [{ user: a }, { user: c }], winner: 0 })).res,
    ).toMatchObject({ applied: false, reason: "too_few_accounts" });
  });
});

describe("battle-pass XP", () => {
  it("has no daily limit: every game counts in full", async () => {
    expect(BP_DAILY_XP_UNLIMITED).toBe(true);
    const [a, b] = await users(2);
    for (let i = 0; i < 6; i++) {
      // 500 XP per win, 300 per loss, all of it (was capped at 1,500 a day).
      await ingest({ players: [{ user: a }, { user: b }], winner: 0 });
    }
    const x = (await bpXp(a.id))!;
    expect(x.xp).toBe(6 * BP_XP_PER_WIN);
    expect(x.xp_today).toBe(6 * BP_XP_PER_WIN);
    expect((await bpXp(b.id))!.xp).toBe(6 * BP_XP_PER_GAME);
    expect(x.xp_today).toBeLessThan(BP_DAILY_XP_CAP);
    // xp_today still restarts on a new UTC day.
    const tomorrow = Date.now() + 86_400_000;
    const g = buildGame(
      { players: [{ user: a }, { user: b }], winner: 0 },
      { now: tomorrow },
    );
    await ingestGameRecord(env.DB, g.record, g.opts);
    const y = (await bpXp(a.id))!;
    expect(y.xp).toBe(7 * BP_XP_PER_WIN);
    expect(y.xp_today).toBe(BP_XP_PER_WIN);
  });

  it("/users/@me/xp/:gameId reports the breakdown, capped total and levels", async () => {
    const [a, b] = await users(2);
    await env.DB.prepare(`UPDATE bp_progress SET xp = 900 WHERE user_id = ?`)
      .bind(a.id)
      .run();
    const { record } = await ingest({
      players: [{ user: a }, { user: b }],
      winner: 0,
      durationS: 300,
    });
    const res = await SELF.fetch(
      `${BASE}/papi/users/@me/xp/${record.info.gameID}`,
      {
        headers: authHeaders(await tokenFor(a)),
      },
    );
    expect(res.status).toBe(200);
    const body = GameXpResponseSchema.parse(await res.json());
    expect(body).toMatchObject({
      eligible: true,
      breakdown: {
        played: 300,
        win: 200,
        time: 0,
        total: 500,
        gamePermille: 1000,
      },
      before: { level: 1, xpInLevel: 900 },
      after: { level: 2, xpInLevel: 400, lifetimeXp: 1400 },
      levelsReached: [{ prestige: 0, level: 2 }],
    });
    // Not in the game: 404. Ineligible game: a reason.
    const other = await createUser();
    expect(
      (
        await SELF.fetch(`${BASE}/papi/users/@me/xp/${record.info.gameID}`, {
          headers: authHeaders(await tokenFor(other)),
        })
      ).status,
    ).toBe(404);
    const short = await ingest({
      players: [{ user: a }, { user: b }],
      winner: 0,
      durationS: 60,
    });
    const r2 = await SELF.fetch(
      `${BASE}/papi/users/@me/xp/${short.record.info.gameID}`,
      {
        headers: authHeaders(await tokenFor(a)),
      },
    );
    expect(GameXpResponseSchema.parse(await r2.json())).toEqual({
      gameId: short.record.info.gameID,
      eligible: false,
      reason: "too_short",
    });
  });
});

describe("clan stats", () => {
  it("count only for the clan the player still belongs to", async () => {
    const [a, b, c] = await users(3);
    await makeClan("WPA", "Alpha", [a, b]);
    await ingest({
      players: [
        { user: a, clanTag: "wpa" },
        { user: b, clanTag: "WPX" }, // wears another tag
        { user: c, clanTag: "WPA" }, // not a member
      ],
      winner: 0,
    });
    const rows = await env.DB.prepare(
      `SELECT user_id, mode, wins, games FROM clan_stats WHERE tag IN ('WPA', 'WPX')`,
    ).all<{ user_id: string; mode: string; wins: number; games: number }>();
    expect(rows.results).toEqual([
      { user_id: a.id, mode: "ffa", wins: 1, games: 1 },
    ]);
  });
});

describe("pending verification", () => {
  it("a ranked game without agreement stays pending with no credit", async () => {
    const [a, b] = await users(2);
    const { res, record } = await ingest(
      {
        rankedType: "1v1",
        players: [{ user: a }, { user: b }],
        winner: 0,
        statsAgreed: false,
      },
      { matchmade: true, turnsKept: true },
    );
    expect(res).toMatchObject({
      status: "stored",
      verifyState: "pending",
      applied: false,
      reason: "not_agreed",
      credited: [],
    });
    expect(await stats(a.id, "1v1")).toBeNull();
    expect((await bpXp(a.id))!.xp).toBe(0);
    const xp = await SELF.fetch(
      `${BASE}/papi/users/@me/xp/${record.info.gameID}`,
      {
        headers: authHeaders(await tokenFor(a)),
      },
    );
    expect(await xp.json()).toEqual({
      gameId: record.info.gameID,
      eligible: false,
      reason: "pending_verification",
    });
  });

  it("without kept turns, or when it fails for another reason, it is not pending", async () => {
    const [a, b] = await users(2);
    const r1 = await ingest(
      {
        rankedType: "1v1",
        players: [{ user: a }, { user: b }],
        winner: 0,
        statsAgreed: false,
      },
      { matchmade: true, turnsKept: false },
    );
    expect(r1.res).toMatchObject({ verifyState: "none", reason: "not_agreed" });
    const r2 = await ingest(
      {
        rankedType: "1v1",
        players: [{ user: a }, { user: b }],
        winner: 0,
        statsAgreed: false,
        durationS: 30,
      },
      { matchmade: true, turnsKept: true },
    );
    expect(r2.res).toMatchObject({ verifyState: "none", reason: "too_short" });
  });
});

describe("win reward", () => {
  async function caps(userId: string) {
    return (await wallet(userId))?.caps ?? 0;
  }

  it("pays WIN_CAPS to the winner and nothing to the loser", async () => {
    expect(WIN_CAPS).toBe(500);
    expect(WIN_CAPS_MIN_DURATION_S).toBe(MIN_CREDIT_DURATION_S);
    const [a, b] = await users(2);
    const before = [await caps(a.id), await caps(b.id)];
    const { res } = await ingest({
      players: [{ user: a }, { user: b }],
      winner: 0,
    });
    expect(res).toMatchObject({ applied: true });
    expect(await caps(a.id)).toBe(before[0] + WIN_CAPS);
    expect(await caps(b.id)).toBe(before[1]);
    expect((await ledgerSum(a.id))!.caps).toBe(WIN_CAPS);
    expect((await ledgerSum(b.id))!.caps).toBe(0);
  });

  it("pays every winner of a team game", async () => {
    const [a, b, c, d] = await users(4);
    await ingest({
      mode: GameMode.Team,
      playerTeams: 2,
      players: [
        { user: a, team: "Red" },
        { user: b, team: "Red" },
        { user: c, team: "Blue" },
        { user: d, team: "Blue" },
      ],
      winner: { team: "Red" },
    });
    expect(await caps(a.id)).toBe(WIN_CAPS);
    expect(await caps(b.id)).toBe(WIN_CAPS);
    expect(await caps(c.id)).toBe(0);
    expect(await caps(d.id)).toBe(0);
  });

  it("singleplayer and other ineligible games pay nothing", async () => {
    const [a, b] = await users(2);
    const sp = await ingest({
      gameType: GameType.Singleplayer,
      players: [{ user: a }],
      winner: 0,
    });
    expect(sp.res).toMatchObject({ applied: false });
    const short = await ingest({
      players: [{ user: a }, { user: b }],
      winner: 0,
      durationS: 179,
    });
    expect(short.res).toMatchObject({ applied: false, reason: "too_short" });
    expect(await caps(a.id)).toBe(0);
    expect((await ledgerSum(a.id))!.caps).toBe(0);
  });

  it("a private lobby win pays no CAPS (XP still counts)", async () => {
    const [a, b] = await users(2);
    const { res } = await ingest({
      gameType: GameType.Private,
      players: [{ user: a }, { user: b }],
      winner: 0,
    });
    expect(res).toMatchObject({ applied: true });
    expect(await caps(a.id)).toBe(0);
    expect((await ledgerSum(a.id))!.caps).toBe(0);
  });

  it("a replayed ingest pays once", async () => {
    const [a, b] = await users(2);
    const built = buildGame({ players: [{ user: a }, { user: b }], winner: 0 });
    await ingestGameRecord(env.DB, built.record, built.opts);
    await ingestGameRecord(env.DB, built.record, built.opts);
    await Promise.all(
      Array.from({ length: 3 }, () =>
        ingestGameRecord(env.DB, built.record, built.opts),
      ),
    );
    expect(await caps(a.id)).toBe(WIN_CAPS);
    expect((await ledgerSum(a.id))!).toMatchObject({ caps: WIN_CAPS, n: 1 });
  });

  it("a ranked win pays WIN_CAPS_RANKED (100), not 500", async () => {
    expect(WIN_CAPS_RANKED).toBe(100);
    const [a, b] = await users(2);
    const { res } = await ingest(
      {
        rankedType: "1v1",
        players: [{ user: a }, { user: b }],
        winner: 0,
        durationS: 400,
      },
      { matchmade: true },
    );
    expect(res).toMatchObject({ applied: true });
    expect(await caps(a.id)).toBe(WIN_CAPS_RANKED);
    expect(await caps(b.id)).toBe(0);
    expect((await ledgerSum(a.id))!.caps).toBe(WIN_CAPS_RANKED);
  });

  it("pays every win, with no daily limit", async () => {
    const [a, b] = await users(2);
    const wins = 15;
    for (let i = 0; i < wins; i++) {
      await ingest({ players: [{ user: a }, { user: b }], winner: 0 });
    }
    expect(await caps(a.id)).toBe(wins * WIN_CAPS);
    const l = (await ledgerSum(a.id))!;
    expect(l.n).toBe(wins);
    expect(l.caps).toBe(wins * WIN_CAPS);
  });
});
