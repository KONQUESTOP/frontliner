// WP3: keeping public reads and the */5 cron inside the D1 free budget
// (5M rows read per day): the crate odds counters and the board refresh gate.

import { CrateOddsResponseSchema } from "@openfront/shared/FrontlinerApiSchemas";
import { LEGENDARY_SKIN_ID } from "@openfront/shared/FrontlinerCatalog";
import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  BOARD_FORCE_REFRESH_MS,
  BOARD_REFRESH_MIN_MS,
  BOARDS_DIRTY_KEY,
  refreshBoards,
} from "../src/core/economy/boards";
import { CRATE_ODDS_KEY, refreshCrateOdds } from "../src/core/economy/crates";
import { ingest } from "./gameFixtures";
import { createUser } from "./helpers";

const BASE = "http://localhost:8787";

async function addOpens(
  userId: string,
  results: (string | null)[],
): Promise<void> {
  await env.DB.batch(
    results.map((skin) =>
      env.DB.prepare(
        `INSERT INTO crate_opens (id, user_id, kind, roll_ppm, result_skin, at)
         VALUES (?, ?, 'common', 0, ?, ?)`,
      ).bind(crypto.randomUUID(), userId, skin, Date.now()),
    ),
  );
}

async function odds() {
  const res = await SELF.fetch(`${BASE}/papi/crates/odds`);
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toBe("public, max-age=60");
  return CrateOddsResponseSchema.parse(await res.json()).observed;
}

describe("GET /crates/odds", () => {
  it("serves the cron's counters and never scans crate_opens itself", async () => {
    const u = await createUser();
    await addOpens(u.id, [null, null, LEGENDARY_SKIN_ID, "some_skin"]);
    // The first request ever builds the counters once.
    expect(await odds()).toEqual({
      opens: 4,
      nothing: 2,
      legendary: 1,
      skin: 1,
    });
    // Later opens show up only after the cron adds them.
    await addOpens(u.id, [null, "some_skin"]);
    expect((await odds()).opens).toBe(4);
    await refreshCrateOdds(env.DB);
    expect(await odds()).toEqual({
      opens: 6,
      nothing: 3,
      legendary: 1,
      skin: 2,
    });
    // A refresh with nothing new changes nothing (only new rowids are read).
    await refreshCrateOdds(env.DB);
    expect((await odds()).opens).toBe(6);
    const row = await env.DB.prepare(
      `SELECT json FROM board_cache WHERE key = ?`,
    )
      .bind(CRATE_ODDS_KEY)
      .first<{ json: string }>();
    expect(JSON.parse(row!.json)).toMatchObject({ opens: 6 });
  });
});

describe("board refresh gate", () => {
  it("rebuilds only when something changed and the boards are old enough", async () => {
    const t0 = Date.now();
    // Nothing built yet: always builds.
    expect(await refreshBoards(env.DB, t0)).toBe(true);
    // No game since: skipped until the hourly forced rebuild.
    expect(await refreshBoards(env.DB, t0 + BOARD_REFRESH_MIN_MS)).toBe(false);
    expect(await refreshBoards(env.DB, t0 + BOARD_FORCE_REFRESH_MS - 1)).toBe(
      false,
    );
    const t1 = t0 + BOARD_FORCE_REFRESH_MS;
    expect(await refreshBoards(env.DB, t1)).toBe(true);

    // A game ingested after the build: rebuilt once the boards are 15 min old.
    const [a, b] = await Promise.all([createUser(), createUser()]);
    await ingest({ players: [{ user: a }, { user: b }], winner: 0 });
    await env.DB.prepare(`UPDATE games SET ingested_at = ?`)
      .bind(t1 + 1)
      .run();
    expect(await refreshBoards(env.DB, t1 + BOARD_REFRESH_MIN_MS - 1)).toBe(
      false,
    );
    const t2 = t1 + BOARD_REFRESH_MIN_MS;
    expect(await refreshBoards(env.DB, t2)).toBe(true);
    expect(await refreshBoards(env.DB, t2 + BOARD_REFRESH_MIN_MS)).toBe(false);

    // A verdict that changed stats marks the boards dirty without a games row.
    await env.DB.prepare(
      `INSERT INTO board_cache (key, json, at) VALUES (?, '{}', ?)
       ON CONFLICT (key) DO UPDATE SET at = excluded.at`,
    )
      .bind(BOARDS_DIRTY_KEY, t2 + 1)
      .run();
    expect(await refreshBoards(env.DB, t2 + BOARD_REFRESH_MIN_MS)).toBe(true);

    // force always rebuilds.
    expect(
      await refreshBoards(env.DB, t2 + BOARD_REFRESH_MIN_MS + 1, {
        force: true,
      }),
    ).toBe(true);
  });
});
