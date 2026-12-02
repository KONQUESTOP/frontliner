// WP3: the offline verifier endpoints (§1 F2, §5.6).

import { VerifierPendingResponseSchema } from "@openfront/shared/FrontlinerApiSchemas";
import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  expirePending,
  VERIFY_PENDING_TTL_MS,
  voteKey,
  voteMatches,
} from "../src/core/economy/verify";
import { runCron } from "../src/cron";
import { VERIFIER_KEEP_MS } from "../src/game/GameRoom";
import { bpXp, ingest, stats } from "./gameFixtures";
import { createUser, type TestUser } from "./helpers";

const BASE = "http://localhost:8787";
const KEY = { "x-verifier-key": "test-verifier-key" };
const DIGEST = "d".repeat(64);

function post(body: unknown, headers: Record<string, string> = KEY) {
  return SELF.fetch(`${BASE}/papi/verifier/result`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

/** A pending ranked 1v1 in which `a` won (votes are set by each test). */
async function pendingGame(a: TestUser, b: TestUser) {
  const built = await ingest(
    {
      rankedType: "1v1",
      players: [{ user: a }, { user: b }],
      winner: 0,
      statsAgreed: false,
    },
    { matchmade: true, turnsKept: true },
  );
  expect(built.res).toMatchObject({ verifyState: "pending" });
  const winA = ["player", built.clientIds[0]] as ["player", string];
  const winB = ["player", built.clientIds[1]] as ["player", string];
  return { ...built, gameId: built.record.info.gameID, winA, winB };
}

async function user(id: string) {
  return env.DB.prepare(`SELECT role, strikes FROM users WHERE id = ?`)
    .bind(id)
    .first<{ role: string; strikes: number }>();
}

describe("verifier auth and listing", () => {
  it("needs x-verifier-key", async () => {
    expect((await SELF.fetch(`${BASE}/papi/verifier/pending`)).status).toBe(
      401,
    );
    expect(
      (
        await SELF.fetch(`${BASE}/papi/verifier/pending`, {
          headers: { "x-verifier-key": "wrong" },
        })
      ).status,
    ).toBe(401);
    expect((await post({ gameId: "x", statsDigest: "y" }, {})).status).toBe(
      401,
    );
  });

  it("lists at most 5 pending games, oldest first", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) ids.push((await pendingGame(a, b)).gameId);
    const res = await SELF.fetch(`${BASE}/papi/verifier/pending`, {
      headers: KEY,
    });
    const list = VerifierPendingResponseSchema.parse(await res.json());
    expect(list).toHaveLength(5);
    expect(list[0]).toEqual({ gameId: ids[0], gitCommit: "DEV" });
  });

  it("serves no record for unknown or settled games", async () => {
    const r = await SELF.fetch(`${BASE}/papi/verifier/game/zzzzzzzz`, {
      headers: KEY,
    });
    expect(r.status).toBe(404);
  });
});

describe("POST /verifier/result", () => {
  it("a matching verdict verifies, applies credit and strikes the wrong voter", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    const g = await pendingGame(a, b);
    // The votes name client ids, so they are set once those are known: a
    // voted the truth (voteKey form), b claimed the win ("winner|digest" form).
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE game_players SET vote = ? WHERE game_id = ? AND client_id = ?`,
      ).bind(voteKey(g.winA, DIGEST), g.gameId, g.clientIds[0]),
      env.DB.prepare(
        `UPDATE game_players SET vote = ? WHERE game_id = ? AND client_id = ?`,
      ).bind(`${JSON.stringify(g.winB)}|${DIGEST}`, g.gameId, g.clientIds[1]),
    ]);
    expect(await stats(a.id, "1v1")).toBeNull();
    const res = await post({
      gameId: g.gameId,
      winner: g.winA,
      statsDigest: DIGEST,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      status: string;
      credited: string[];
      struck: string[];
    };
    expect(body.status).toBe("verified");
    expect(body.credited.sort()).toEqual([a.id, b.id].sort());
    expect(body.struck).toEqual([b.id]);
    expect((await stats(a.id, "1v1"))!.wins).toBe(1);
    expect((await stats(b.id, "1v1"))!.losses).toBe(1);
    expect((await bpXp(a.id))!.xp).toBe(500); // a win (BP_XP_PER_WIN)
    expect(await user(b.id)).toEqual({ role: "user", strikes: 1 });
    expect((await user(a.id))!.strikes).toBe(0);
    const row = await env.DB.prepare(
      `SELECT verify_state, applied, stats_agreed FROM games WHERE game_id = ?`,
    )
      .bind(g.gameId)
      .first();
    expect(row).toEqual({
      verify_state: "verified",
      applied: 1,
      stats_agreed: 1,
    });
    // Repeating the verdict changes nothing.
    const again = await post({
      gameId: g.gameId,
      winner: g.winA,
      statsDigest: DIGEST,
    });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({
      code: "not_pending",
      verifyState: "verified",
    });
    expect((await stats(a.id, "1v1"))!.wins).toBe(1);
    expect((await user(b.id))!.strikes).toBe(1);
  });

  it("a mismatching verdict rejects: no credit, strikes, flag at 3", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    await env.DB.prepare(`UPDATE users SET strikes = 2 WHERE id = ?`)
      .bind(a.id)
      .run();
    const g = await pendingGame(a, b);
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE game_players SET vote = ? WHERE game_id = ? AND client_id = ?`,
      ).bind(voteKey(g.winA, DIGEST), g.gameId, g.clientIds[0]),
      env.DB.prepare(
        `UPDATE game_players SET vote = ? WHERE game_id = ? AND client_id = ?`,
      ).bind(voteKey(g.winB, DIGEST), g.gameId, g.clientIds[1]),
    ]);
    // The replay says b won: the record (a won) was wrong.
    const res = await post({
      gameId: g.gameId,
      winner: g.winB,
      statsDigest: DIGEST,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      status: "rejected",
      credited: [],
      struck: [a.id],
    });
    expect(await stats(a.id, "1v1")).toBeNull();
    expect(await stats(b.id, "1v1")).toBeNull();
    expect((await bpXp(b.id))!.xp).toBe(0);
    expect(await user(a.id)).toEqual({ role: "flagged", strikes: 3 });
    expect(await user(b.id)).toEqual({ role: "user", strikes: 0 });
    const row = await env.DB.prepare(
      `SELECT verify_state, applied FROM games WHERE game_id = ?`,
    )
      .bind(g.gameId)
      .first();
    expect(row).toEqual({ verify_state: "rejected", applied: 0 });
    // The replay's winner replaces the voted one everywhere it is shown.
    expect(JSON.parse((await gameRow(g.gameId))!.winner_json!)).toEqual(g.winB);
    expect(await wonBy(g.gameId)).toEqual([g.clientIds[1]]);
    const summary = (await (
      await SELF.fetch(`${BASE}/papi/game/${g.gameId}`)
    ).json()) as {
      info: { winner: unknown; players: { clientID: string; won: boolean }[] };
    };
    expect(summary.info.winner).toEqual(g.winB);
    expect(
      summary.info.players.filter((p) => p.won).map((p) => p.clientID),
    ).toEqual([g.clientIds[1]]);
    const hist = (await (
      await SELF.fetch(`${BASE}/papi/public/player/${a.publicId}/games`)
    ).json()) as { results: { gameId: string; result: string }[] };
    expect(hist.results.find((r) => r.gameId === g.gameId)!.result).toBe(
      "defeat",
    );
  });

  it("racing verdicts apply once; unknown games 404; admins are never flagged", async () => {
    const admin = await createUser({ role: "admin" });
    const b = await createUser();
    await env.DB.prepare(`UPDATE users SET strikes = 5 WHERE id = ?`)
      .bind(admin.id)
      .run();
    const g = await pendingGame(admin, b);
    await env.DB.prepare(
      `UPDATE game_players SET vote = 'nonsense' WHERE game_id = ?`,
    )
      .bind(g.gameId)
      .run();
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        post({ gameId: g.gameId, winner: g.winA, statsDigest: DIGEST }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409, 409]);
    expect((await stats(admin.id, "1v1"))!.wins).toBe(1);
    expect(await user(admin.id)).toEqual({ role: "admin", strikes: 6 });
    expect(
      (await post({ gameId: "nonexist", winner: g.winA, statsDigest: DIGEST }))
        .status,
    ).toBe(404);
  });
});

async function gameRow(gameId: string) {
  return env.DB.prepare(
    `SELECT verify_state, applied, winner_json FROM games WHERE game_id = ?`,
  )
    .bind(gameId)
    .first<{
      verify_state: string;
      applied: number;
      winner_json: string | null;
    }>();
}

async function wonBy(gameId: string) {
  const r = await env.DB.prepare(
    `SELECT client_id FROM game_players WHERE game_id = ? AND won = 1 ORDER BY client_id`,
  )
    .bind(gameId)
    .all<{ client_id: string }>();
  return r.results.map((x) => x.client_id);
}

async function pendingList() {
  const res = await SELF.fetch(`${BASE}/papi/verifier/pending`, {
    headers: KEY,
  });
  expect(res.status).toBe(200);
  return VerifierPendingResponseSchema.parse(await res.json());
}

describe("games the verifier can never settle", () => {
  it("the pending TTL matches how long the room keeps turns", () => {
    expect(VERIFY_PENDING_TTL_MS).toBe(VERIFIER_KEEP_MS);
  });

  it("5 expired pending games do not starve a fresh one; the cron settles them", async () => {
    // Storage is shared across this file's tests: settle earlier tests'
    // pending games so the queue holds only this test's.
    await env.DB.prepare(
      `UPDATE games SET verify_state = 'rejected' WHERE verify_state = 'pending'`,
    ).run();
    const [a, b] = await Promise.all([createUser(), createUser()]);
    const old: string[] = [];
    for (let i = 0; i < 5; i++) old.push((await pendingGame(a, b)).gameId);
    const expiredAt = Date.now() - VERIFY_PENDING_TTL_MS - 60_000;
    await env.DB.prepare(
      `UPDATE games SET ingested_at = ? WHERE game_id IN (SELECT value FROM json_each(?))`,
    )
      .bind(expiredAt, JSON.stringify(old))
      .run();
    const fresh = await pendingGame(a, b);

    // Handed out even before the cron runs.
    expect(await pendingList()).toEqual([
      { gameId: fresh.gameId, gitCommit: "DEV" },
    ]);

    await runCron(
      {
        scheduledTime: Date.now(),
        cron: "*/5 * * * *",
        noRetry() {},
      } as ScheduledController,
      env,
      {} as ExecutionContext,
    );
    for (const id of old) {
      expect(await gameRow(id)).toEqual({
        verify_state: "rejected",
        applied: 0,
        winner_json: null,
      });
      expect(await wonBy(id)).toEqual([]);
    }
    expect((await gameRow(fresh.gameId))!.verify_state).toBe("pending");
    expect(await pendingList()).toEqual([
      { gameId: fresh.gameId, gitCommit: "DEV" },
    ]);
    // Nothing left to expire; no strikes, no credit.
    expect(
      await expirePending(env.DB, Date.now() - VERIFY_PENDING_TTL_MS),
    ).toBe(0);
    expect(await stats(a.id, "1v1")).toBeNull();
    expect((await user(a.id))!.strikes).toBe(0);
  });

  it("a pending game whose record is gone is settled by the 404", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    const g = await pendingGame(a, b);
    // No room ever kept turns for this id, so verifierRecord() is null.
    const r = await SELF.fetch(`${BASE}/papi/verifier/game/${g.gameId}`, {
      headers: KEY,
    });
    expect(r.status).toBe(404);
    expect(await gameRow(g.gameId)).toEqual({
      verify_state: "rejected",
      applied: 0,
      winner_json: null,
    });
    expect((await pendingList()).map((p) => p.gameId)).not.toContain(g.gameId);
  });

  it("POST /verifier/abandon settles a game the job cannot replay", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    const g = await pendingGame(a, b);
    const abandon = (gameId: string, headers = KEY) =>
      SELF.fetch(`${BASE}/papi/verifier/abandon`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({ gameId }),
      });
    expect((await abandon(g.gameId, {} as typeof KEY)).status).toBe(401);
    const res = await abandon(g.gameId);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ gameId: g.gameId, status: "rejected" });
    expect((await gameRow(g.gameId))!.verify_state).toBe("rejected");
    expect(await wonBy(g.gameId)).toEqual([]);
    expect((await user(a.id))!.strikes).toBe(0);
    const again = await abandon(g.gameId);
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({
      code: "not_pending",
      verifyState: "rejected",
    });
    expect((await abandon("nonexist")).status).toBe(404);
    // A late verdict cannot resurrect it.
    expect(
      (await post({ gameId: g.gameId, winner: g.winA, statsDigest: DIGEST }))
        .status,
    ).toBe(409);
  });
});

describe("vote keys", () => {
  it("match both stored forms", () => {
    const w = ["player", "AbCdEfGh"] as ["player", string];
    expect(voteKey(w, "x")).toBe(JSON.stringify([w, "x"]));
    expect(voteMatches(voteKey(w, "x"), w, "x")).toBe(true);
    expect(voteMatches(`${JSON.stringify(w)}|x`, w, "x")).toBe(true);
    expect(voteMatches(`${JSON.stringify(w)}|y`, w, "x")).toBe(false);
    expect(voteMatches(voteKey(undefined, "x"), undefined, "x")).toBe(true);
    expect(voteMatches("junk", w, "x")).toBe(false);
  });
});
