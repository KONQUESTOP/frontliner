// WP3: leaderboards, the clan skill board, profiles, game history and the
// cron (§5.3, §5.4, §2).

import { RankedType } from "@openfront/engine-api/game/GameTypes";
import {
  PlayerProfileSchema,
  PublicPlayerGamesResponseSchema,
  RankedLeaderboardResponseSchema,
} from "@openfront/shared/ApiSchemas";
import { ClanLeaderboardResponseSchema } from "@openfront/shared/ClanApiSchemas";
import { ClanSkillResponseSchema } from "@openfront/shared/FrontlinerApiSchemas";
import { env, SELF } from "cloudflare:test";
import { rankClansBySkill } from "src/client/leaderboard/ClanSkill";
import { beforeEach, describe, expect, it } from "vitest";
import { refreshBoards } from "../src/core/economy/boards";
import { runCron } from "../src/cron";
import { ingest, makeClan } from "./gameFixtures";
import { authHeaders, createUser, tokenFor, type TestUser } from "./helpers";

const BASE = "http://localhost:8787";
/** src/client/Api.ts PAGE_BOUNDS_MESSAGE (that module pulls in the whole client). */
const PAGE_BOUNDS_MESSAGE = /^Page must be between \d+ and \d+$/;
const get = (path: string, headers: Record<string, string> = {}) =>
  SELF.fetch(`${BASE}${path}`, { headers });

async function setStats(
  u: TestUser,
  mode: string,
  wins: number,
  losses: number,
  elo: number,
) {
  await env.DB.prepare(
    `INSERT INTO player_stats (user_id, mode, wins, losses, elo, peak_elo) VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(u.id, mode, wins, losses, elo, elo + 5)
    .run();
}

async function clanStat(
  tag: string,
  u: TestUser,
  mode: string,
  wins: number,
  games: number,
) {
  await env.DB.prepare(
    `INSERT INTO clan_stats (tag, user_id, mode, wins, games) VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(tag, u.id, mode, wins, games)
    .run();
}

beforeEach(async () => {
  await env.DB.prepare(
    `DELETE FROM board_cache WHERE key NOT LIKE 'gxp:%'`,
  ).run();
});

describe("/leaderboard/ranked", () => {
  it("parses with its schema, ranks by elo, applies the minimum games", async () => {
    const [hi, mid, few, ffa, ffaFew, unverified] = await Promise.all([
      ...Array.from({ length: 5 }, () => createUser({ verified: true })),
      createUser(),
    ]);
    await setStats(unverified, "1v1", 9, 0, 1600); // a Member: not placed
    await setStats(hi, "1v1", 6, 0, 1210.4);
    await setStats(mid, "1v1", 3, 2, 1005);
    await setStats(few, "1v1", 3, 1, 1300); // 4 games: hidden
    await setStats(ffa, "ffa", 4, 6, 1040); // 10 games: shown
    await setStats(ffaFew, "ffa", 4, 5, 1100); // 9: hidden
    const deleted = await createUser({ verified: true });
    await setStats(deleted, "1v1", 9, 9, 1500);
    await env.DB.prepare(`UPDATE users SET deleted_at = 1 WHERE id = ?`)
      .bind(deleted.id)
      .run();

    const res = await get("/papi/leaderboard/ranked?page=1");
    expect(res.status).toBe(200);
    const board = RankedLeaderboardResponseSchema.parse(await res.json());
    const ids = board[RankedType.OneVOne].map((e) => e.public_id);
    expect(ids.indexOf(hi.publicId)).toBeLessThan(ids.indexOf(mid.publicId));
    expect(ids).not.toContain(few.publicId);
    expect(ids).not.toContain(deleted.publicId);
    expect(ids).not.toContain(unverified.publicId);
    expect(board[RankedType.OneVOne].every((e) => e.verified === true)).toBe(
      true,
    );
    const top = board[RankedType.OneVOne].find(
      (e) => e.public_id === hi.publicId,
    )!;
    expect(top).toMatchObject({
      elo: 1210,
      peakElo: 1215,
      wins: 6,
      losses: 0,
      total: 6,
      accountUsername: hi.username,
    });
    const ffaIds = board[RankedType.FreeForAll].map((e) => e.public_id);
    expect(ffaIds).toContain(ffa.publicId);
    expect(ffaIds).not.toContain(ffaFew.publicId);
    expect(JSON.stringify(board)).not.toContain(hi.id);
  });

  it("a page past the end gives 400 with the message the client recognises", async () => {
    for (const q of ["page=2", "page=0", "page=abc", "page=-1"]) {
      const res = await get(`/papi/leaderboard/ranked?${q}`);
      expect(res.status).toBe(400);
      const body = (await res.json()) as { message: string };
      expect(body.message).toBe("Page must be between 1 and 1");
      expect(PAGE_BOUNDS_MESSAGE.test(body.message)).toBe(true);
    }
  });

  it("ingested matchmade games reach the board", async () => {
    const a = await createUser({ verified: true });
    // A different opponent each game: one pair earns ranked credit only
    // RANKED_PAIR_DAILY_GAMES times a day (audit #4, #17).
    const opponents = await Promise.all(
      Array.from({ length: 5 }, () => createUser()),
    );
    for (const b of opponents) {
      await ingest(
        { rankedType: "1v1", players: [{ user: a }, { user: b }], winner: 0 },
        { matchmade: true },
      );
    }
    await refreshBoards(env.DB);
    const board = RankedLeaderboardResponseSchema.parse(
      await (await get("/papi/leaderboard/ranked")).json(),
    );
    const row = board["1v1"].find((e) => e.public_id === a.publicId)!;
    expect(row).toMatchObject({ wins: 5, losses: 0, total: 5 });
    expect(row.elo).toBeGreaterThan(1000);
  });
});

describe("/public/clans/skill", () => {
  it("feeds rankClansBySkill to the hand-computed median", async () => {
    // Only Verified members are placed on the clan boards.
    const m = await Promise.all(
      Array.from({ length: 8 }, () => createUser({ verified: true })),
    );
    await makeClan("SKA", "Skill A", [m[0], m[1], m[2], m[3]]);
    await makeClan("SKB", "Skill B", [m[4], m[5]]);
    await clanStat("SKA", m[0], "ffa", 5, 10); // 0.5
    await clanStat("SKA", m[1], "ffa", 6, 10); // 0.6
    await clanStat("SKA", m[2], "ffa", 10, 16); // 0.625
    await clanStat("SKA", m[2], "team", 6, 4); // ffa-only boards ignore this
    await clanStat("SKA", m[3], "ffa", 5, 5); // 5 games: not qualifying
    await clanStat("SKA", m[6], "ffa", 0, 50); // left the clan: excluded
    await clanStat("SKB", m[4], "ffa", 9, 10);
    await clanStat("SKB", m[5], "ffa", 9, 10);

    const res = await get("/papi/public/clans/skill?mode=ffa");
    expect(res.status).toBe(200);
    const input = ClanSkillResponseSchema.parse(await res.json());
    const a = input.find((c) => c.tag === "SKA")!;
    expect(a.name).toBe("Skill A");
    expect(a.members).toHaveLength(4);
    expect(a.members.map((x) => x.player)).not.toContain(m[6].publicId);
    const ranked = rankClansBySkill(input);
    const ska = ranked.ranked.find((c) => c.tag === "SKA")!;
    expect(ska.skill).toBeCloseTo(0.6, 10); // median(0.5, 0.6, 0.625)
    expect(ska.qualifying).toBe(3);
    expect(ranked.unranked.map((c) => c.tag)).toContain("SKB");

    // mode=all sums every mode per member: m2 = 16 / 20.
    const all = ClanSkillResponseSchema.parse(
      await (await get("/papi/public/clans/skill?mode=all")).json(),
    );
    const m2 = all
      .find((c) => c.tag === "SKA")!
      .members.find((x) => x.player === m[2].publicId)!;
    expect(m2).toEqual({ player: m[2].publicId, wins: 16, games: 20 });
    const allRank = rankClansBySkill(all).ranked.find((c) => c.tag === "SKA")!;
    expect(allRank.skill).toBeCloseTo(0.6, 10); // median(0.5, 0.6, 0.8)
  });

  it("the clans leaderboard carries the season dates", async () => {
    const res = await get("/papi/public/clans/leaderboard");
    const body = ClanLeaderboardResponseSchema.parse(await res.json());
    expect(body.clans).toEqual([]);
    expect(Date.parse(body.end)).toBeGreaterThan(Date.parse(body.start));
  });
});

describe("player profiles and history", () => {
  it("the profile parses and exposes no private ids", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    await makeClan("PRF", "Profilers", [a]);
    await ingest(
      {
        rankedType: "1v1",
        players: [{ user: a, clanTag: "PRF" }, { user: b }],
        winner: 0,
      },
      { matchmade: true },
    );
    const res = await get(`/papi/public/player/${a.publicId}`);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(a.id);
    expect(text).not.toContain("grp-");
    const p = PlayerProfileSchema.parse(JSON.parse(text));
    expect(p.username).toBe(a.username);
    expect(p.stats.Ranked?.["1v1"]).toMatchObject({
      wins: 1n,
      losses: 0n,
      total: 1n,
    });
    expect(p.stats.recent?.all).toEqual({ games: 1, wins: 1 });
    expect(p.clans).toEqual([
      expect.objectContaining({
        tag: "PRF",
        name: "Profilers",
        role: "leader",
        memberCount: 1,
      }),
    ]);
    expect(p.displayClanTag).toBe("PRF");
    expect((await get(`/papi/public/player/nobody00`)).status).toBe(404);
    // The authenticated variant.
    expect((await get(`/papi/player/${a.publicId}`)).status).toBe(401);
    const authed = await get(
      `/papi/player/${a.publicId}`,
      authHeaders(await tokenFor(b)),
    );
    expect(authed.status).toBe(200);
  });

  it("game history paginates with a keyset cursor and filters", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    const t0 = Date.now() - 1_000_000;
    for (let i = 0; i < 23; i++) {
      await ingest(
        {
          players: [{ user: a }, { user: b }],
          winner: i % 2,
          ...(i < 3 ? { rankedType: "1v1" as const } : {}),
        },
        { now: t0 + i * 1000 },
      );
    }
    const p1 = PublicPlayerGamesResponseSchema.parse(
      await (await get(`/papi/public/player/${a.publicId}/games`)).json(),
    );
    expect(p1.results).toHaveLength(20);
    expect(p1.nextCursor).not.toBeNull();
    const p2 = PublicPlayerGamesResponseSchema.parse(
      await (
        await get(
          `/papi/public/player/${a.publicId}/games?cursor=${p1.nextCursor}`,
        )
      ).json(),
    );
    expect(p2.results).toHaveLength(3);
    expect(p2.nextCursor).toBeNull();
    const ids = [...p1.results, ...p2.results].map((g) => g.gameId);
    expect(new Set(ids).size).toBe(23);
    expect(p1.results[0].result).toBe("victory"); // newest first: i = 22, a won
    const ranked = PublicPlayerGamesResponseSchema.parse(
      await (
        await get(`/papi/public/player/${a.publicId}/games?filter=ranked`)
      ).json(),
    );
    expect(ranked.results).toHaveLength(3);
    expect(ranked.results.every((g) => g.rankedType === "1v1")).toBe(true);
    const priv = PublicPlayerGamesResponseSchema.parse(
      await (
        await get(`/papi/public/player/${a.publicId}/games?type=private`)
      ).json(),
    );
    expect(priv.results).toEqual([]);
    expect(
      (await get(`/papi/public/player/${a.publicId}/games?cursor=zz`)).status,
    ).toBe(400);
  });

  it("game summary has no persistentIDs; singleplayer archive is dropped", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    const { record } = await ingest({
      players: [{ user: a }, { user: b }],
      winner: 1,
    });
    const res = await get(`/papi/game/${record.info.gameID}`);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(a.id);
    expect(text).not.toContain(b.id);
    const g = JSON.parse(text) as {
      info: { players: { won: boolean }[]; winner: unknown };
    };
    expect(g.info.players.filter((p) => p.won)).toHaveLength(1);
    expect(g.info.winner).toEqual(record.info.winner);
    expect((await get(`/papi/game/zzzzzzzz`)).status).toBe(404);
    const sp = await SELF.fetch(`${BASE}/papi/archive_singleplayer_game`, {
      method: "POST",
      body: JSON.stringify({ anything: true }),
    });
    expect(sp.status).toBe(204);
  });
});

describe("cron", () => {
  it("refreshes the boards and removes expired sessions and passes", async () => {
    const u = await createUser();
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO sessions (id, user_id, provider, secret_hash, created_at, expires_at)
         VALUES ('old', ?1, 'discord', 'h', 0, ?2), ('live', ?1, 'discord', 'h', 0, ?3)`,
      ).bind(u.id, now - 1, now + 1_000_000),
      env.DB.prepare(
        `INSERT INTO join_passes (user_id, ip_hash, expires_at) VALUES (?1, 'a', ?2), (?1, 'b', ?3)`,
      ).bind(u.id, now - 1, now + 1_000_000),
      env.DB.prepare(
        `INSERT INTO board_cache (key, json, at) VALUES ('gxp:old:x', '{}', 0), ('gxp:new:x', '{}', ?)`,
      ).bind(now),
    ]);
    await runCron(
      {
        scheduledTime: now,
        cron: "*/5 * * * *",
        noRetry() {},
      } as ScheduledController,
      env,
      {} as ExecutionContext,
    );
    const sessions = await env.DB.prepare(
      `SELECT id FROM sessions WHERE user_id = ?`,
    )
      .bind(u.id)
      .all<{ id: string }>();
    expect(sessions.results.map((s) => s.id)).toEqual(["live"]);
    const passes = await env.DB.prepare(
      `SELECT ip_hash FROM join_passes WHERE user_id = ?`,
    )
      .bind(u.id)
      .all<{ ip_hash: string }>();
    expect(passes.results.map((p) => p.ip_hash)).toEqual(["b"]);
    const keys = await env.DB.prepare(
      `SELECT key, at FROM board_cache ORDER BY key`,
    ).all<{
      key: string;
      at: number;
    }>();
    const k = keys.results.map((r) => r.key);
    expect(k).toEqual(
      expect.arrayContaining([
        "clanskill2:1v1",
        "clanskill2:2v2",
        "clanskill2:all",
        "clanskill2:ffa",
        "gxp:new:x",
        "ladder2:1v1",
        "ladder2:2v2",
        "ladder2:ffa",
      ]),
    );
    expect(k).not.toContain("gxp:old:x");
    expect(keys.results.find((r) => r.key === "ladder2:1v1")!.at).toBe(now);
  });
});
