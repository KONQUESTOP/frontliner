// Plutonium on levels claimed before Plutonium existed (migration 0013 and
// the claim paths' own back-pay), capstone skins (Frontliner Pass level 50,
// ranked level 100) that are already owned when their level is claimed, and
// the pass level 3 common skins (first copy and duplicate).

import {
  BattlePassClaimResponseSchema,
  RankedClaimResponseSchema,
} from "@openfront/shared/FrontlinerApiSchemas";
import {
  EPIC_SKIN_ID,
  LEGENDARY_SKIN_ID,
} from "@openfront/shared/FrontlinerCatalog";
import {
  BP_MAX_LEVEL,
  DUPLICATE_REFUND_CAPS,
  duplicateRefund,
  PASS_COMMON_SKINS,
  PASS_TRACKS,
  passPlutonium,
  RANKED_MAX_LEVEL,
  rankedPlutonium,
  seasonPlutonium,
} from "@openfront/shared/FrontlinerRewards";
import { STORE_PRICES } from "@openfront/shared/FrontlinerStore";
import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { currentSeason } from "../src/core/db";
import { ledgerSum, wallet } from "./gameFixtures";
import { authHeaders, createUser, tokenFor, type TestUser } from "./helpers";

const BASE = "http://localhost:8787";
const ADMIN = authHeaders("test-admin-api-key");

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

async function claimPass(
  u: TestUser,
  items: { track: string; level: number }[],
) {
  const res = await call(u, "POST", "/papi/battlepass/claim", { items });
  expect(res.status).toBe(200);
  return BattlePassClaimResponseSchema.parse(await res.json()).granted;
}

async function claimRanked(u: TestUser, levels: number[]) {
  const res = await call(u, "POST", "/papi/ranked/claim", { levels });
  expect(res.status).toBe(200);
  return RankedClaimResponseSchema.parse(await res.json()).granted;
}

/**
 * The pass Plutonium table of the 100-level season, as migration 0013 froze
 * it (FrontlinerRewards.passPlutonium before the 50-level pass).
 */
const LEGACY_FREE_PU: Record<number, number> = {
  5: 5,
  15: 5,
  35: 5,
  45: 10,
  55: 5,
  65: 5,
  85: 5,
  95: 10,
};
function legacyPassPlutonium(track: string, level: number): number {
  if (track === "free") return LEGACY_FREE_PU[level] ?? 0;
  if (LEGACY_FREE_PU[level] !== undefined) return 25;
  return level % 10 === 8 ? 20 : 0;
}
const LEGACY_MAX_LEVEL = 100;

/** A pass claim as the code before migration 0012 wrote it: no Plutonium. */
async function legacyPassClaim(u: TestUser, track: string, level: number) {
  const season = await currentSeason(env.DB, Date.now());
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO bp_claims (user_id, season_id, track, level, at) VALUES (?, ?, ?, ?, 1)`,
    ).bind(u.id, season.id, track, level),
    env.DB.prepare(
      `INSERT INTO ledger (user_id, d_caps, d_common, d_rare, reason, ref, at)
       VALUES (?, 0, 0, 0, 'bp', ?, 1)`,
    ).bind(u.id, `s${season.id}:${track}:${level}`),
  ]);
}

async function legacyRankedClaim(u: TestUser, level: number) {
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO ranked_claims (user_id, level, at) VALUES (?, ?, 1)`,
    ).bind(u.id, level),
    env.DB.prepare(
      `INSERT INTO ledger (user_id, d_caps, d_common, d_rare, reason, ref, at)
       VALUES (?, 0, 0, 0, 'ranked', ?, 1)`,
    ).bind(u.id, `shared:${level}`),
  ]);
}

/** Runs migration 0013 again, on the data the test seeded. */
async function runBackfill() {
  const m = env.TEST_MIGRATIONS.find((x) =>
    x.name.startsWith("0013_plutonium_backfill"),
  );
  expect(m).toBeDefined();
  await env.DB.batch(m!.queries.map((q) => env.DB.prepare(q)));
}

describe("Plutonium on levels claimed before it existed", () => {
  it("a pass claim pays a level 2 claimed earlier, once", async () => {
    const u = await createUser();
    await grant(u, { xp: 5_500 }); // level 6
    await legacyPassClaim(u, "free", 2);
    expect((await wallet(u.id))!.plutonium).toBe(0);
    // Claiming level 6 (no Plutonium of its own) also pays level 2's.
    const g = await claimPass(u, [{ track: "free", level: 6 }]);
    expect(g.plutonium).toBe(passPlutonium("free", 2));
    expect((await wallet(u.id))!.plutonium).toBe(5);
    // Claiming level 2 again changes nothing.
    const again = await claimPass(u, [
      { track: "free", level: 2 },
      { track: "free", level: 6 },
    ]);
    expect(again).toMatchObject({ caps: 0, plutonium: 0 });
    expect((await wallet(u.id))!.plutonium).toBe(5);
    const rows = await env.DB.prepare(
      `SELECT reason, ref, d_plutonium FROM ledger
        WHERE user_id = ? AND d_plutonium <> 0`,
    )
      .bind(u.id)
      .all();
    expect(rows.results).toEqual([
      { reason: "bp_pu", ref: "s1:free:2", d_plutonium: 5 },
    ]);
    await expectLedgerMatchesWallet(u);
  });

  it("a ranked claim pays a level 25 claimed earlier, once", async () => {
    const u = await createUser();
    await grant(u, { rankedXp: { xp: 25_000 } }); // level 26
    await legacyRankedClaim(u, 25);
    const g = await claimRanked(u, [26]);
    expect(g.plutonium).toBe(rankedPlutonium(25));
    expect((await claimRanked(u, [25, 26])).plutonium).toBe(0);
    expect((await wallet(u.id))!.plutonium).toBe(25);
    await expectLedgerMatchesWallet(u);
  });

  it("racing claims pay owed Plutonium once", async () => {
    const u = await createUser();
    await grant(u, { xp: 20_000, premium: true }); // level 21
    await legacyPassClaim(u, "premium", 18);
    const grants = await Promise.all(
      [7, 9, 11, 12].map((level) => claimPass(u, [{ track: "free", level }])),
    );
    const owed = passPlutonium("premium", 18);
    expect(owed).toBeGreaterThan(0);
    expect(grants.reduce((s, g) => s + g.plutonium, 0)).toBe(owed);
    expect((await wallet(u.id))!.plutonium).toBe(owed);
    await expectLedgerMatchesWallet(u);
  });

  it("migration 0013 back-pays every claimed level, at the 100-level table's amounts", async () => {
    const u = await createUser();
    const other = await createUser();
    await grant(u, { premium: true });
    for (const track of PASS_TRACKS)
      for (let level = 1; level <= LEGACY_MAX_LEVEL; level++)
        await legacyPassClaim(u, track, level);
    for (let level = 1; level <= RANKED_MAX_LEVEL; level++)
      await legacyRankedClaim(u, level);
    await legacyPassClaim(other, "free", 15);

    await runBackfill();
    const season = await currentSeason(env.DB, Date.now());
    const rows = await env.DB.prepare(
      `SELECT reason, ref, d_plutonium FROM ledger
        WHERE user_id = ? AND reason IN ('bp_pu', 'ranked_pu')`,
    )
      .bind(u.id)
      .all<{ reason: string; ref: string; d_plutonium: number }>();
    const got = new Map(
      rows.results.map((r) => [`${r.reason}/${r.ref}`, r.d_plutonium]),
    );
    const want = new Map<string, number>();
    for (const track of PASS_TRACKS)
      for (let level = 1; level <= LEGACY_MAX_LEVEL; level++) {
        const p = legacyPassPlutonium(track, level);
        if (p > 0) want.set(`bp_pu/s${season.id}:${track}:${level}`, p);
      }
    for (let level = 1; level <= RANKED_MAX_LEVEL; level++) {
      const p = rankedPlutonium(level);
      if (p > 0) want.set(`ranked_pu/shared:${level}`, p);
    }
    expect(got).toEqual(want);
    // The 100-level season paid 50 + 400 on the pass, as the 50-level does.
    expect(seasonPlutonium("free") + seasonPlutonium("premium")).toBe(450);
    const total = 450 + 4 * 25;
    expect((await wallet(u.id))!.plutonium).toBe(total);
    expect((await wallet(other.id))!.plutonium).toBe(5);

    // Idempotent: a second run pays nothing more, and neither does a later
    // claim on any level the migration paid.
    await runBackfill();
    expect((await wallet(u.id))!.plutonium).toBe(total);
    // A later claim does pay the 50-level table's Plutonium levels that were
    // claimed under the 100-level table and paid nothing then (a level's
    // Plutonium is owed by its ref): the carry-over of the remap.
    let carry = 0;
    for (const track of PASS_TRACKS)
      for (let level = 1; level <= BP_MAX_LEVEL; level++)
        if (legacyPassPlutonium(track, level) === 0)
          carry += passPlutonium(track, level);
    await grant(u, { xp: 99_000, rankedXp: { xp: 99_000 } });
    expect((await claimPass(u, [{ track: "free", level: 5 }])).plutonium).toBe(
      carry,
    );
    expect((await claimPass(u, [{ track: "free", level: 5 }])).plutonium).toBe(
      0,
    );
    expect((await claimRanked(u, [100])).plutonium).toBe(0);
    expect((await wallet(u.id))!.plutonium).toBe(total + carry);
    await expectLedgerMatchesWallet(u);
    await expectLedgerMatchesWallet(other);
  });
});

describe("a capstone skin that is already owned", () => {
  it("the Frontliner Pass legendary pays its store price in Plutonium", async () => {
    const u = await createUser();
    // Already owned: from the store, a crate or a grant, all the same row.
    await grant(u, { xp: 49_000, premium: true, skin: LEGENDARY_SKIN_ID });
    const g = await claimPass(u, [{ track: "premium", level: 50 }]);
    expect(g.skins).toEqual([LEGENDARY_SKIN_ID]);
    expect(g.duplicates).toEqual([LEGENDARY_SKIN_ID]);
    expect(g.plutonium).toBe(STORE_PRICES.legendary);
    expect((await wallet(u.id))!.plutonium).toBe(STORE_PRICES.legendary);
    const owned = await env.DB.prepare(
      `SELECT count FROM owned_skins WHERE user_id = ? AND skin_id = ?`,
    )
      .bind(u.id, LEGENDARY_SKIN_ID)
      .first<{ count: number }>();
    expect(owned?.count).toBe(2);
    // The refund rides on the level's own ledger row; a repeat pays nothing.
    const row = await env.DB.prepare(
      `SELECT d_plutonium FROM ledger WHERE user_id = ? AND reason = 'bp' AND ref = 's1:premium:50'`,
    )
      .bind(u.id)
      .first<{ d_plutonium: number }>();
    expect(row?.d_plutonium).toBe(STORE_PRICES.legendary);
    expect(
      (await claimPass(u, [{ track: "premium", level: 50 }])).plutonium,
    ).toBe(0);
    await expectLedgerMatchesWallet(u);
  });

  it("a first copy pays no refund", async () => {
    const u = await createUser();
    await grant(u, { xp: 49_000, premium: true });
    const g = await claimPass(u, [{ track: "premium", level: 50 }]);
    expect(g).toMatchObject({
      skins: [LEGENDARY_SKIN_ID],
      duplicates: [],
      plutonium: 0,
    });
  });

  it("a ranked common already owned pays no Plutonium (only level 100 does)", async () => {
    const u = await createUser();
    await grant(u, { rankedXp: { xp: 9_000 }, skin: "field_olive" }); // level 10
    const g = await claimRanked(u, [10]);
    expect(g).toMatchObject({
      skins: ["field_olive"],
      duplicates: [],
      plutonium: 0,
    });
  });

  it("the ranked epic pays its store price in Plutonium", async () => {
    const u = await createUser();
    await grant(u, { rankedXp: { xp: 99_000 }, skin: EPIC_SKIN_ID });
    const g = await claimRanked(u, [99, 100]);
    expect(g.skins).toEqual([EPIC_SKIN_ID]);
    expect(g.duplicates).toEqual([EPIC_SKIN_ID]);
    // Level 100 also pays its own 25 (owed: 25, 50 and 75 were never claimed).
    expect(g.plutonium).toBe(STORE_PRICES.epic + rankedPlutonium(100));
    await expectLedgerMatchesWallet(u);
  });
});

describe("the level 3 common skins", () => {
  async function ownedSkin(u: TestUser, skinId: string) {
    return env.DB.prepare(
      `SELECT count, source FROM owned_skins WHERE user_id = ? AND skin_id = ?`,
    )
      .bind(u.id, skinId)
      .first<{ count: number; source: string }>();
  }

  it("a first copy lands on both tracks, with no CAPS", async () => {
    const u = await createUser();
    await grant(u, { xp: 2_000, premium: true }); // level 3
    const g = await claimPass(u, [
      { track: "free", level: 3 },
      { track: "premium", level: 3 },
    ]);
    expect(g).toMatchObject({
      caps: 0,
      commonTickets: 0,
      rareTickets: 0,
      skins: [PASS_COMMON_SKINS.free, PASS_COMMON_SKINS.premium],
      duplicates: [],
      plutonium: 0,
    });
    // Listed only when a skin was already owned.
    expect(g.refunded).toBeUndefined();
    expect(await ownedSkin(u, "field_olive")).toEqual({
      count: 1,
      source: "pass",
    });
    expect(await ownedSkin(u, "desert_ops")).toEqual({
      count: 1,
      source: "pass",
    });
    await expectLedgerMatchesWallet(u);
  });

  it("already owned (e.g. from a crate) it lands as a duplicate and pays the crate refund in CAPS", async () => {
    const u = await createUser();
    await grant(u, { xp: 2_000, skin: "field_olive" }); // level 3
    const before = (await wallet(u.id))!.caps;
    const g = await claimPass(u, [{ track: "free", level: 3 }]);
    expect(g).toMatchObject({
      caps: DUPLICATE_REFUND_CAPS.common,
      skins: ["field_olive"],
      duplicates: [],
      refunded: ["field_olive"],
      plutonium: 0,
    });
    expect(duplicateRefund("field_olive")).toBe(25);
    expect((await wallet(u.id))!.caps).toBe(before + 25);
    expect((await ownedSkin(u, "field_olive"))?.count).toBe(2);
    // A repeat pays nothing and adds no copy.
    const again = await claimPass(u, [{ track: "free", level: 3 }]);
    expect(again).toMatchObject({ caps: 0, skins: [] });
    expect(again.refunded).toBeUndefined();
    expect((await ownedSkin(u, "field_olive"))?.count).toBe(2);
    await expectLedgerMatchesWallet(u);
  });

  it("level 2 pays the Plutonium that level 3 used to", async () => {
    const u = await createUser();
    await grant(u, { xp: 2_000, premium: true }); // level 3
    const g = await claimPass(u, [
      { track: "free", level: 2 },
      { track: "premium", level: 2 },
    ]);
    expect(g.plutonium).toBe(5 + 25);
    expect(g.caps).toBe(116 + 348);
    await expectLedgerMatchesWallet(u);
  });
});
