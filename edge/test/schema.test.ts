// WP1 acceptance: migrations re-apply cleanly, the seed is complete and
// rerunnable, and the schema's guards (CHECK constraints, the one-leader
// index, ledger_once, foreign keys) hold.

import {
  FRONTLINER_SKINS,
  SEASON_1,
} from "@openfront/shared/FrontlinerCatalog";
import { applyD1Migrations, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { changes, currentSeason, isConstraintError } from "../src/core/db";
import { applySeed, createUser } from "./helpers";

const db = () => env.DB;

async function expectConstraint(p: Promise<unknown>): Promise<void> {
  let err: unknown = null;
  try {
    await p;
  } catch (e) {
    err = e;
  }
  expect(err, "expected a constraint failure").not.toBeNull();
  expect(isConstraintError(err), String(err)).toBe(true);
}

describe("migrations", () => {
  it("re-applying every migration is a no-op", async () => {
    await applyD1Migrations(db(), env.TEST_MIGRATIONS);
    await applyD1Migrations(db(), env.TEST_MIGRATIONS);
    const tables = await db()
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`,
      )
      .all<{ name: string }>();
    const names = tables.results.map((r) => r.name);
    for (const t of [
      "users",
      "identities",
      "sessions",
      "join_passes",
      "skins",
      "wallets",
      "owned_skins",
      "equipped",
      "seasons",
      "bp_progress",
      "bp_claims",
      "ranked_progress",
      "ranked_claims",
      "crate_opens",
      "ledger",
      "clans",
      "clan_members",
      "clan_requests",
      "clan_bans",
      "games",
      "game_players",
      "player_stats",
      "clan_stats",
      "board_cache",
    ]) {
      expect(names).toContain(t);
    }
  });

  it("serves the ranked ladder from the partial ladder index", async () => {
    // The literal term buildLadder (core/economy/boards.ts) writes.
    const plan = await db()
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT s.user_id FROM player_stats s JOIN users u ON u.id = s.user_id
          WHERE s.mode = ? AND s.wins + s.losses >= 5 AND s.wins + s.losses >= ?
          ORDER BY s.elo DESC LIMIT 100`,
      )
      .bind("1v1", 5)
      .all<{ detail: string }>();
    const details = plan.results.map((r) => r.detail).join(" | ");
    expect(details).toContain("player_stats_ladder");
  });

  it("enforces foreign keys", async () => {
    const fk = await db()
      .prepare(`PRAGMA foreign_keys`)
      .first<{ foreign_keys: number }>();
    expect(fk?.foreign_keys).toBe(1);
  });
});

describe("seed", () => {
  it("inserts every catalog skin and season 1", async () => {
    const skins = await db().prepare(`SELECT * FROM skins ORDER BY id`).all<{
      id: string;
      rarity: string;
      crate_pool: string | null;
      ranked_only: number;
      url: string;
    }>();
    expect(skins.results.length).toBe(FRONTLINER_SKINS.length);
    for (const s of FRONTLINER_SKINS) {
      const row = skins.results.find((r) => r.id === s.id);
      expect(row, s.id).toBeDefined();
      expect(row!.rarity).toBe(s.rarity);
      expect(row!.crate_pool).toBe(s.cratePool);
      expect(row!.ranked_only).toBe(s.rankedOnly ? 1 : 0);
      expect(row!.url).toBe(s.url);
    }
    const season = await currentSeason(db(), SEASON_1.startsAt + 1);
    expect(season).toEqual(SEASON_1);
  });

  it("can be rerun while players own skins", async () => {
    const u = await createUser();
    await db()
      .prepare(
        `INSERT INTO owned_skins (user_id, skin_id, count, source, first_at) VALUES (?, 'field_olive', 1, 'crate', 1)`,
      )
      .bind(u.id)
      .run();
    await applySeed(db(), env.TEST_SEED_SQL);
    await applySeed(db(), env.TEST_SEED_SQL);
    const n = await db()
      .prepare(`SELECT count(*) AS n FROM skins`)
      .first<{ n: number }>();
    expect(n?.n).toBe(FRONTLINER_SKINS.length);
    const owned = await db()
      .prepare(`SELECT count FROM owned_skins WHERE user_id = ?`)
      .bind(u.id)
      .first<{ count: number }>();
    expect(owned?.count).toBe(1);
  });
});

describe("CHECK constraints", () => {
  it("wallet balances never go negative", async () => {
    const u = await createUser({ caps: 10, common: 1, rare: 0 });
    await expectConstraint(
      db()
        .prepare(`UPDATE wallets SET caps = caps - 11 WHERE user_id = ?`)
        .bind(u.id)
        .run(),
    );
    await expectConstraint(
      db()
        .prepare(
          `UPDATE wallets SET common_tickets = common_tickets - 2 WHERE user_id = ?`,
        )
        .bind(u.id)
        .run(),
    );
    await expectConstraint(
      db()
        .prepare(
          `UPDATE wallets SET rare_tickets = rare_tickets - 1 WHERE user_id = ?`,
        )
        .bind(u.id)
        .run(),
    );
    const w = await db()
      .prepare(
        `SELECT caps, common_tickets, rare_tickets FROM wallets WHERE user_id = ?`,
      )
      .bind(u.id)
      .first();
    expect(w).toEqual({ caps: 10, common_tickets: 1, rare_tickets: 0 });
  });

  it("a violation rolls the whole batch back", async () => {
    const u = await createUser({ common: 0 });
    await expectConstraint(
      db().batch([
        db()
          .prepare(
            `INSERT INTO ledger (user_id, d_common, reason, ref, at) VALUES (?, -1, 'crate', 'r1', 1)`,
          )
          .bind(u.id),
        db()
          .prepare(
            `UPDATE wallets SET common_tickets = common_tickets - 1 WHERE user_id = ?`,
          )
          .bind(u.id),
      ]),
    );
    const n = await db()
      .prepare(`SELECT count(*) AS n FROM ledger WHERE user_id = ?`)
      .bind(u.id)
      .first<{ n: number }>();
    expect(n?.n).toBe(0);
  });

  it("rejects values outside each enum", async () => {
    const u = await createUser();
    const bad: [string, unknown[]][] = [
      [`UPDATE users SET role = 'superuser' WHERE id = ?`, [u.id]],
      [
        `INSERT INTO identities (provider, provider_user_id, user_id, linked_at) VALUES ('steam', 'x', ?, 1)`,
        [u.id],
      ],
      [
        `INSERT INTO skins (id, rarity, url) VALUES ('x', 'mythic', '/x.png')`,
        [],
      ],
      [
        `INSERT INTO skins (id, rarity, url, crate_pool) VALUES ('y', 'rare', '/y.png', 'epic')`,
        [],
      ],
      [`INSERT INTO bp_claims VALUES (?, 1, 'gold', 1, 1)`, [u.id]],
      [`INSERT INTO ranked_progress (user_id, xp) VALUES (?, -1)`, [u.id]],
      [
        `INSERT INTO crate_opens (id, user_id, kind, roll_ppm, at) VALUES ('c', ?, 'epic', 1, 1)`,
        [u.id],
      ],
      [
        `INSERT INTO games (game_id, bucket, private, human_count, stats_agreed, git_commit, ingested_at) VALUES ('g', 'battle', 0, 2, 1, 'DEV', 1)`,
        [],
      ],
      [
        `INSERT INTO games (game_id, bucket, private, human_count, stats_agreed, git_commit, ingested_at, verify_state) VALUES ('g', 'ffa', 0, 2, 1, 'DEV', 1, 'maybe')`,
        [],
      ],
      [`INSERT INTO player_stats (user_id, mode) VALUES (?, 'team')`, [u.id]],
    ];
    for (const [sql, params] of bad) {
      await expectConstraint(
        db()
          .prepare(sql)
          .bind(...params)
          .run(),
      );
    }
  });

  it("clan tags are 2..5 uppercase characters", async () => {
    const u = await createUser();
    for (const tag of ["A", "TOOLONG", "abc"]) {
      await expectConstraint(
        db()
          .prepare(
            `INSERT INTO clans (tag, name, created_by, created_at) VALUES (?, 'n', ?, 1)`,
          )
          .bind(tag, u.id)
          .run(),
      );
    }
    await db()
      .prepare(
        `INSERT INTO clans (tag, name, created_by, created_at) VALUES ('ABC12', 'n', ?, 1)`,
      )
      .bind(u.id)
      .run();
    await expectConstraint(
      db()
        .prepare(`INSERT INTO clan_members VALUES (?, 'ABC12', 'captain', 1)`)
        .bind(u.id)
        .run(),
    );
  });
});

describe("clan_one_leader and one clan per player", () => {
  async function clanWith(roles: ("leader" | "officer" | "member")[]) {
    const users = await Promise.all(roles.map(() => createUser()));
    const tag = `T${Math.floor(Math.random() * 9000 + 1000)}`;
    await db()
      .prepare(
        `INSERT INTO clans (tag, name, created_by, created_at) VALUES (?, 'Clan', ?, 1)`,
      )
      .bind(tag, users[0].id)
      .run();
    await db().batch(
      users.map((u, i) =>
        db()
          .prepare(`INSERT INTO clan_members VALUES (?, ?, ?, 1)`)
          .bind(u.id, tag, roles[i]),
      ),
    );
    return { tag, users };
  }

  it("refuses a second leader", async () => {
    const { tag, users } = await clanWith(["leader", "member"]);
    await expectConstraint(
      db()
        .prepare(
          `UPDATE clan_members SET role = 'leader' WHERE user_id = ? AND tag = ?`,
        )
        .bind(users[1].id, tag)
        .run(),
    );
    const other = await createUser();
    await expectConstraint(
      db()
        .prepare(`INSERT INTO clan_members VALUES (?, ?, 'leader', 1)`)
        .bind(other.id, tag)
        .run(),
    );
  });

  it("transfers when the batch demotes first", async () => {
    const { tag, users } = await clanWith(["leader", "officer"]);
    await db().batch([
      db()
        .prepare(
          `UPDATE clan_members SET role = 'officer' WHERE user_id = ? AND tag = ?`,
        )
        .bind(users[0].id, tag),
      db()
        .prepare(
          `UPDATE clan_members SET role = 'leader' WHERE user_id = ? AND tag = ?`,
        )
        .bind(users[1].id, tag),
    ]);
    const leaders = await db()
      .prepare(
        `SELECT user_id FROM clan_members WHERE tag = ? AND role = 'leader'`,
      )
      .bind(tag)
      .all<{ user_id: string }>();
    expect(leaders.results.map((r) => r.user_id)).toEqual([users[1].id]);
  });

  it("rolls back a batch that promotes first", async () => {
    const { tag, users } = await clanWith(["leader", "officer"]);
    await expectConstraint(
      db().batch([
        db()
          .prepare(
            `UPDATE clan_members SET role = 'leader' WHERE user_id = ? AND tag = ?`,
          )
          .bind(users[1].id, tag),
        db()
          .prepare(
            `UPDATE clan_members SET role = 'officer' WHERE user_id = ? AND tag = ?`,
          )
          .bind(users[0].id, tag),
      ]),
    );
    const roles = await db()
      .prepare(
        `SELECT user_id, role FROM clan_members WHERE tag = ? ORDER BY role`,
      )
      .bind(tag)
      .all<{ user_id: string; role: string }>();
    expect(roles.results).toEqual([
      { user_id: users[0].id, role: "leader" },
      { user_id: users[1].id, role: "officer" },
    ]);
  });

  it("a player is in at most one clan", async () => {
    const a = await clanWith(["leader"]);
    const b = await clanWith(["leader"]);
    await expectConstraint(
      db()
        .prepare(`INSERT INTO clan_members VALUES (?, ?, 'member', 1)`)
        .bind(a.users[0].id, b.tag)
        .run(),
    );
  });

  it("disbanding cascades to members, requests and bans", async () => {
    const { tag, users } = await clanWith(["leader", "member"]);
    const req = await createUser();
    await db().batch([
      db()
        .prepare(`INSERT INTO clan_requests VALUES (?, ?, 1)`)
        .bind(req.id, tag),
      db()
        .prepare(`INSERT INTO clan_bans VALUES (?, ?, ?, NULL, 1)`)
        .bind(tag, req.id, users[0].id),
    ]);
    await db().prepare(`DELETE FROM clans WHERE tag = ?`).bind(tag).run();
    for (const t of ["clan_members", "clan_requests", "clan_bans"]) {
      const n = await db()
        .prepare(`SELECT count(*) AS n FROM ${t} WHERE tag = ?`)
        .bind(tag)
        .first<{ n: number }>();
      expect(n?.n, t).toBe(0);
    }
  });
});

describe("ledger_once", () => {
  it("allows each (user, reason, ref) once", async () => {
    const u = await createUser();
    const ins = (ref: string) =>
      db()
        .prepare(
          `INSERT INTO ledger (user_id, d_caps, reason, ref, at) VALUES (?, 50, 'bp', ?, 1)`,
        )
        .bind(u.id, ref);
    await ins("s1:free:1").run();
    await expectConstraint(ins("s1:free:1").run());
    await ins("s1:free:2").run();
    const other = await createUser();
    await db()
      .prepare(
        `INSERT INTO ledger (user_id, d_caps, reason, ref, at) VALUES (?, 50, 'bp', 's1:free:1', 1)`,
      )
      .bind(other.id)
      .run();
  });

  it("ON CONFLICT DO NOTHING guards a credit (the §6.3 claim pattern)", async () => {
    const u = await createUser();
    const claim = (now: number) => [
      db()
        .prepare(
          `INSERT INTO ledger (user_id, d_caps, reason, ref, at) VALUES (?, 50, 'bp', 's1:free:1', ?) ON CONFLICT DO NOTHING`,
        )
        .bind(u.id, now),
      db()
        .prepare(
          `UPDATE wallets SET caps = caps + 50 WHERE user_id = ?1
             AND EXISTS (SELECT 1 FROM ledger WHERE user_id = ?1 AND reason = 'bp' AND ref = 's1:free:1' AND at = ?2)`,
        )
        .bind(u.id, now),
    ];
    const first = await db().batch(claim(1000));
    expect(changes(first[0])).toBe(1);
    const second = await db().batch(claim(2000));
    expect(changes(second[0])).toBe(0);
    expect(changes(second[1])).toBe(0);
    const w = await db()
      .prepare(`SELECT caps FROM wallets WHERE user_id = ?`)
      .bind(u.id)
      .first<{ caps: number }>();
    expect(w?.caps).toBe(50);
  });
});

describe("foreign keys", () => {
  it("owned skins must exist in the catalog", async () => {
    const u = await createUser();
    await expectConstraint(
      db()
        .prepare(
          `INSERT INTO owned_skins VALUES (?, 'no_such_skin', 1, 'admin', 1)`,
        )
        .bind(u.id)
        .run(),
    );
  });

  it("deleting a user cascades to identities, sessions and wallet", async () => {
    const u = await createUser();
    await db().batch([
      db()
        .prepare(
          `INSERT INTO identities (provider, provider_user_id, user_id, linked_at) VALUES ('discord', ?, ?, 1)`,
        )
        .bind(`d-${u.id}`, u.id),
      db()
        .prepare(
          `INSERT INTO sessions (id, user_id, provider, secret_hash, created_at, expires_at) VALUES (?, ?, 'discord', 'h', 1, 2)`,
        )
        .bind(`s-${u.id}`, u.id),
    ]);
    await db().prepare(`DELETE FROM users WHERE id = ?`).bind(u.id).run();
    for (const t of ["identities", "sessions", "wallets"]) {
      const n = await db()
        .prepare(`SELECT count(*) AS n FROM ${t} WHERE user_id = ?`)
        .bind(u.id)
        .first<{ n: number }>();
      expect(n?.n, t).toBe(0);
    }
  });
});
