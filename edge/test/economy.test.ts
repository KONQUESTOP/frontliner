// WP3: battle pass, crates, ranked claims, equipment and admin grants (§5.2,
// §6.2-§6.4) against D1, through the Worker and through the core functions.

import {
  AdminBudgetResponseSchema,
  AdminLiveResponseSchema,
  BattlePassClaimResponseSchema,
  BattlePassMeResponseSchema,
  CrateHistoryResponseSchema,
  CrateOddsResponseSchema,
  CrateOpenResponseSchema,
  RankedClaimResponseSchema,
  RankedProgressResponseSchema,
  WalletSchema,
} from "@openfront/shared/FrontlinerApiSchemas";
import {
  cratePoolSkins,
  EPIC_SKIN_ID,
  LEGENDARY_SKIN_ID,
} from "@openfront/shared/FrontlinerCatalog";
import { BP_DAILY_XP_CAP } from "@openfront/shared/FrontlinerRewards";
import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { adminGrant } from "../src/core/economy/admin";
import { openCrate } from "../src/core/economy/crates";
import { HttpError } from "../src/http";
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
  return res.json();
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

describe("battle pass", () => {
  it("GET /battlepass/@me parses and starts at level 1", async () => {
    const u = await createUser();
    const res = await call(u, "GET", "/papi/battlepass/@me");
    expect(res.status).toBe(200);
    const bp = BattlePassMeResponseSchema.parse(await res.json());
    expect(bp).toMatchObject({
      level: 1,
      xp: 0,
      maxLevel: 50,
      xpPerLevel: 1000,
      premium: false,
      premiumPriceCaps: null,
      claimed: [],
      caps: 0,
      plutonium: 0,
      xpToday: 0,
      xpDailyCap: BP_DAILY_XP_CAP,
    });
    expect((await call(null, "GET", "/papi/battlepass/@me")).status).toBe(401);
  });

  it("GET /battlepass/@me reports the Plutonium a claim paid", async () => {
    const u = await createUser();
    await grant(u, { xp: 2500 }); // level 3; level 2 is the first Plutonium
    const claim = BattlePassClaimResponseSchema.parse(
      await (
        await call(u, "POST", "/papi/battlepass/claim", {
          items: [{ track: "free", level: 2 }],
        })
      ).json(),
    );
    expect(claim.granted.plutonium).toBe(5);
    const me = BattlePassMeResponseSchema.parse(
      await (await call(u, "GET", "/papi/battlepass/@me")).json(),
    );
    expect(me.plutonium).toBe(5);
  });

  it("a double claim POST credits once", async () => {
    const u = await createUser();
    await grant(u, { xp: 9500 }); // level 10
    const body = {
      items: [
        { track: "free", level: 1 },
        { track: "free", level: 10 },
      ],
    };
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        call(u, "POST", "/papi/battlepass/claim", body),
      ),
    );
    const parsed = await Promise.all(
      results.map(async (r) => {
        expect(r.status).toBe(200);
        return BattlePassClaimResponseSchema.parse(await r.json());
      }),
    );
    const granted = parsed.map((p) => p.granted);
    expect(
      granted.filter((g) => g.caps === 116 && g.commonTickets === 1),
    ).toHaveLength(1);
    expect(
      granted.filter((g) => g.caps === 0 && g.commonTickets === 0),
    ).toHaveLength(3);
    expect(await wallet(u.id)).toMatchObject({
      caps: 116,
      common_tickets: 1,
      rare_tickets: 0,
    });
    // And again, sequentially.
    const again = BattlePassClaimResponseSchema.parse(
      await (await call(u, "POST", "/papi/battlepass/claim", body)).json(),
    );
    expect(again.granted).toEqual({
      caps: 0,
      commonTickets: 0,
      rareTickets: 0,
      skins: [],
      duplicates: [],
      plutonium: 0,
    });
    expect(again.wallet).toEqual({
      caps: 116,
      commonTickets: 1,
      rareTickets: 0,
      plutonium: 0,
    });
    const me = BattlePassMeResponseSchema.parse(
      await (await call(u, "GET", "/papi/battlepass/@me")).json(),
    );
    expect(me.claimed).toEqual([
      { track: "free", level: 1 },
      { track: "free", level: 10 },
    ]);
    expect(me.level).toBe(10);
    await expectLedgerMatchesWallet(u);
  });

  it("refuses unreached levels and premium items without the pass", async () => {
    const u = await createUser();
    const r1 = await call(u, "POST", "/papi/battlepass/claim", {
      items: [{ track: "free", level: 2 }],
    });
    expect(r1.status).toBe(400);
    const r2 = await call(u, "POST", "/papi/battlepass/claim", {
      items: [{ track: "premium", level: 1 }],
    });
    expect(r2.status).toBe(400);
    await grant(u, { premium: true, xp: 24_000 }); // level 25
    const r3 = await call(u, "POST", "/papi/battlepass/claim", {
      items: [
        { track: "premium", level: 25 },
        { track: "premium", level: 2 },
      ],
    });
    expect(
      BattlePassClaimResponseSchema.parse(await r3.json()).granted,
    ).toEqual({
      caps: 348,
      commonTickets: 0,
      rareTickets: 2,
      skins: [],
      duplicates: [],
      // Premium level 2 pays 25 Plutonium on top of its CAPS.
      plutonium: 25,
    });
    expect(
      (await call(u, "POST", "/papi/battlepass/claim", { items: [] })).status,
    ).toBe(400);
  });

  it("Frontliner Pass level 50 grants the legendary skin once", async () => {
    const u = await createUser();
    await grant(u, { premium: true, xp: 49_000 }); // level 50
    const ownedRows = () =>
      env.DB.prepare(
        `SELECT skin_id, count, source FROM owned_skins WHERE user_id = ?`,
      )
        .bind(u.id)
        .all<{ skin_id: string; count: number; source: string }>();
    const body = { items: [{ track: "premium", level: 50 }] };
    const racing = await Promise.all(
      Array.from({ length: 4 }, () =>
        call(u, "POST", "/papi/battlepass/claim", body),
      ),
    );
    const granted = await Promise.all(
      racing.map(async (r) => {
        expect(r.status).toBe(200);
        return BattlePassClaimResponseSchema.parse(await r.json()).granted;
      }),
    );
    expect(granted.filter((g) => g.skins?.length)).toEqual([
      {
        caps: 0,
        commonTickets: 0,
        rareTickets: 0,
        skins: [LEGENDARY_SKIN_ID],
        duplicates: [],
        plutonium: 0,
      },
    ]);
    expect((await ownedRows()).results).toEqual([
      { skin_id: LEGENDARY_SKIN_ID, count: 1, source: "pass" },
    ]);
    // Claimed again: nothing more.
    const again = BattlePassClaimResponseSchema.parse(
      await (await call(u, "POST", "/papi/battlepass/claim", body)).json(),
    );
    expect(again.granted.skins).toEqual([]);
    expect((await ownedRows()).results).toHaveLength(1);
    // The free track's level 50 is a rare ticket, never a skin.
    const free = BattlePassClaimResponseSchema.parse(
      await (
        await call(u, "POST", "/papi/battlepass/claim", {
          items: [{ track: "free", level: 50 }],
        })
      ).json(),
    );
    expect(free.granted).toEqual({
      caps: 0,
      commonTickets: 0,
      rareTickets: 1,
      skins: [],
      duplicates: [],
      plutonium: 0,
    });
    expect((await ownedRows()).results).toHaveLength(1);
    await expectLedgerMatchesWallet(u);
  });

  it("the pass legendary needs the premium pass and level 50", async () => {
    const free = await createUser();
    await grant(free, { xp: 49_000 }); // level 50, no premium
    expect(
      (
        await call(free, "POST", "/papi/battlepass/claim", {
          items: [{ track: "premium", level: 50 }],
        })
      ).status,
    ).toBe(400);
    const short = await createUser();
    await grant(short, { premium: true, xp: 48_999 }); // level 49
    expect(
      (
        await call(short, "POST", "/papi/battlepass/claim", {
          items: [{ track: "premium", level: 50 }],
        })
      ).status,
    ).toBe(400);
    for (const u of [free, short]) {
      const n = await env.DB.prepare(
        `SELECT count(*) AS n FROM owned_skins WHERE user_id = ?`,
      )
        .bind(u.id)
        .first<{ n: number }>();
      expect(n!.n).toBe(0);
    }
  });

  it("a season row still at 100 levels reads as 50 (before migration 0024)", async () => {
    const u = await createUser();
    await grant(u, { premium: true, xp: 99_000 }); // level 100 on the old table
    await env.DB.prepare(`UPDATE seasons SET max_level = 100`).run();
    try {
      const me = BattlePassMeResponseSchema.parse(
        await (await call(u, "GET", "/papi/battlepass/@me")).json(),
      );
      expect(me).toMatchObject({ level: 50, xp: 0, maxLevel: 50 });
      for (const level of [51, 75, 100])
        expect(
          (
            await call(u, "POST", "/papi/battlepass/claim", {
              items: [{ track: "free", level }],
            })
          ).status,
          `level ${level}`,
        ).toBe(400);
    } finally {
      await env.DB.prepare(`UPDATE seasons SET max_level = 50`).run();
    }
  });

  it("premium: not for sale, insufficient balance, purchase once", async () => {
    const u = await createUser();
    const r0 = await call(u, "POST", "/papi/battlepass/premium", {});
    expect(r0.status).toBe(404);
    expect(await r0.json()).toEqual({ code: "not_for_sale" });
    await env.DB.prepare(`UPDATE seasons SET premium_price_caps = 500`).run();
    try {
      expect(
        (await call(u, "POST", "/papi/battlepass/premium", {})).status,
      ).toBe(400);
      await grant(u, { caps: 700 });
      const buys = await Promise.all(
        Array.from({ length: 3 }, () =>
          call(u, "POST", "/papi/battlepass/premium", {}),
        ),
      );
      expect(buys.map((b) => b.status).sort()).toEqual([200, 409, 409]);
      expect(await wallet(u.id)).toMatchObject({ caps: 200 });
      const me = BattlePassMeResponseSchema.parse(
        await (await call(u, "GET", "/papi/battlepass/@me")).json(),
      );
      expect(me.premium).toBe(true);
      await expectLedgerMatchesWallet(u);
    } finally {
      await env.DB.prepare(
        `UPDATE seasons SET premium_price_caps = NULL`,
      ).run();
    }
  });
});

describe("crates", () => {
  it("1,000 parallel opens with 10 tickets give exactly 10 results; ledger = wallet", async () => {
    const u = await createUser();
    await adminGrant(env.DB, { publicId: u.publicId, tickets: { common: 10 } });
    const outcomes = await Promise.allSettled(
      Array.from({ length: 1000 }, () =>
        openCrate(env.DB, u.id, "common", crypto.randomUUID(), {
          rateLimit: false,
        }),
      ),
    );
    const ok = outcomes.filter((o) => o.status === "fulfilled");
    const failed = outcomes.filter((o) => o.status === "rejected");
    expect(ok).toHaveLength(10);
    expect(failed).toHaveLength(990);
    for (const f of failed) {
      expect((f.reason as HttpError).status).toBe(409);
      expect((f.reason as HttpError).code).toBe("no_ticket");
    }
    const opens = await env.DB.prepare(
      `SELECT count(*) AS n, count(result_skin) AS skins FROM crate_opens WHERE user_id = ?`,
    )
      .bind(u.id)
      .first<{ n: number; skins: number }>();
    expect(opens!.n).toBe(10);
    const owned = await env.DB.prepare(
      `SELECT coalesce(sum(count), 0) AS n FROM owned_skins WHERE user_id = ?`,
    )
      .bind(u.id)
      .first<{ n: number }>();
    expect(owned!.n).toBe(opens!.skins);
    expect((await wallet(u.id))!.common_tickets).toBe(0);
    await expectLedgerMatchesWallet(u);
  });

  it("the same requestId returns the same outcome, even when racing", async () => {
    const u = await createUser();
    await adminGrant(env.DB, { publicId: u.publicId, tickets: { rare: 3 } });
    const id = crypto.randomUUID();
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        openCrate(env.DB, u.id, "rare", id, { rateLimit: false }),
      ),
    );
    for (const r of results) expect(r.outcome).toEqual(results[0].outcome);
    expect((await wallet(u.id))!.rare_tickets).toBe(2);
    // Over HTTP, later (the replay is answered before the 1.5 s gap check).
    const res = await call(u, "POST", "/papi/crates/open", {
      kind: "rare",
      requestId: id,
    });
    expect(res.status).toBe(200);
    expect(CrateOpenResponseSchema.parse(await res.json()).outcome).toEqual(
      results[0].outcome,
    );
    // Someone else's id never reveals the result.
    const other = await createUser();
    await adminGrant(env.DB, {
      publicId: other.publicId,
      tickets: { rare: 1 },
    });
    const stolen = await call(other, "POST", "/papi/crates/open", {
      kind: "rare",
      requestId: id,
    });
    expect(stolen.status).toBe(409);
    expect((await wallet(other.id))!.rare_tickets).toBe(1);
  });

  it("no ticket gives 409; a second open inside 1.5 s gives 429", async () => {
    const u = await createUser();
    const r0 = await call(u, "POST", "/papi/crates/open", {
      kind: "common",
      requestId: crypto.randomUUID(),
    });
    expect(r0.status).toBe(409);
    expect(await r0.json()).toEqual({ code: "no_ticket" });
    await grant(u, { tickets: { common: 2 } });
    const r1 = await call(u, "POST", "/papi/crates/open", {
      kind: "common",
      requestId: crypto.randomUUID(),
    });
    expect(r1.status).toBe(200);
    const body = CrateOpenResponseSchema.parse(await r1.json());
    expect(body.wallet.commonTickets).toBe(1);
    const r2 = await call(u, "POST", "/papi/crates/open", {
      kind: "common",
      requestId: crypto.randomUUID(),
    });
    expect(r2.status).toBe(429);
    expect((await wallet(u.id))!.common_tickets).toBe(1);
    // Bad bodies.
    expect(
      (
        await call(u, "POST", "/papi/crates/open", {
          kind: "epic",
          requestId: crypto.randomUUID(),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call(u, "POST", "/papi/crates/open", {
          kind: "common",
          requestId: "x",
        })
      ).status,
    ).toBe(400);
  });

  it("duplicates add to the count and refund CAPS", async () => {
    const u = await createUser();
    await adminGrant(env.DB, { publicId: u.publicId, tickets: { common: 40 } });
    // A fixed random source: always the bonus band (rollPpm 500000, pick 0),
    // which in a common crate is the epic.
    const words = (buf: Uint32Array) => {
      buf[0] = 500_000;
    };
    const a = await openCrate(env.DB, u.id, "common", crypto.randomUUID(), {
      rateLimit: false,
      words,
    });
    const b = await openCrate(env.DB, u.id, "common", crypto.randomUUID(), {
      rateLimit: false,
      words,
    });
    expect(a.outcome).toEqual({
      kind: "skin",
      skinId: EPIC_SKIN_ID,
      rarity: "epic",
      duplicate: false,
      refundCaps: 0,
    });
    expect(b.outcome).toEqual({
      kind: "skin",
      skinId: EPIC_SKIN_ID,
      rarity: "epic",
      duplicate: true,
      refundCaps: 100,
    });
    expect(b.wallet).toEqual({
      caps: 100,
      commonTickets: 38,
      rareTickets: 0,
      plutonium: 0,
    });
    const owned = await env.DB.prepare(
      `SELECT count, source FROM owned_skins WHERE user_id = ? AND skin_id = ?`,
    )
      .bind(u.id, EPIC_SKIN_ID)
      .first();
    expect(owned).toEqual({ count: 2, source: "crate" });
    // The same band of a rare crate is the legendary, never the epic.
    await adminGrant(env.DB, { publicId: u.publicId, tickets: { rare: 1 } });
    const r = await openCrate(env.DB, u.id, "rare", crypto.randomUUID(), {
      rateLimit: false,
      words,
    });
    expect(r.outcome).toEqual({
      kind: "skin",
      skinId: LEGENDARY_SKIN_ID,
      rarity: "legendary",
      duplicate: false,
      refundCaps: 0,
    });
    // Nothing: rollPpm 0.
    const n = await openCrate(env.DB, u.id, "common", crypto.randomUUID(), {
      rateLimit: false,
      words: (buf) => {
        buf[0] = 0;
      },
    });
    expect(n.outcome).toEqual({ kind: "nothing" });
    // A same-rarity pick never yields a ranked-only skin.
    const pool = new Set(cratePoolSkins("common").map((s) => s.id));
    for (let i = 0; i < 20; i++) {
      const r = await openCrate(env.DB, u.id, "common", crypto.randomUUID(), {
        rateLimit: false,
        words: (buf) => {
          buf[0] = 600_000 + i;
        },
      });
      if (r.outcome.kind === "skin")
        expect(pool.has(r.outcome.skinId)).toBe(true);
    }
    await expectLedgerMatchesWallet(u);
  });

  it("odds and history parse", async () => {
    const oddsRes = await call(null, "GET", "/papi/crates/odds");
    expect(oddsRes.status, await oddsRes.clone().text()).toBe(200);
    const odds = CrateOddsResponseSchema.parse(await oddsRes.json());
    expect(odds.common).toMatchObject({
      nothing: 0.5,
      sameRarity: 0.49,
      bonus: 0.01,
      bonusSkin: EPIC_SKIN_ID,
      bonusRarity: "epic",
    });
    expect(odds.rare).toMatchObject({
      nothing: 0.5,
      sameRarity: 0.49,
      bonus: 0.01,
      bonusSkin: LEGENDARY_SKIN_ID,
      bonusRarity: "legendary",
    });
    expect(odds.common.pool).toEqual(cratePoolSkins("common").map((s) => s.id));
    expect(odds.rare.pool).toEqual(cratePoolSkins("rare").map((s) => s.id));
    for (const k of [odds.common, odds.rare]) {
      expect(k.observed.opens).toBe(
        k.observed.nothing + k.observed.bonus + k.observed.skin,
      );
    }
    const u = await createUser();
    await adminGrant(env.DB, { publicId: u.publicId, tickets: { common: 3 } });
    for (let i = 0; i < 3; i++) {
      await openCrate(env.DB, u.id, "common", crypto.randomUUID(), {
        rateLimit: false,
        now: Date.now() + i,
      });
    }
    const h = CrateHistoryResponseSchema.parse(
      await (await call(u, "GET", "/papi/crates/history?limit=2")).json(),
    );
    expect(h.opens).toHaveLength(2);
    expect(h.opens[0].at).toBeGreaterThanOrEqual(h.opens[1].at);
  });
});

describe("ranked progression", () => {
  const progress = async (u: TestUser) =>
    RankedProgressResponseSchema.parse(
      await (await call(u, "GET", "/papi/ranked/progress/@me")).json(),
    );

  it("claims ranked levels once: CAPS and skins", async () => {
    const u = await createUser();
    expect(await progress(u)).toEqual({ level: 1, xp: 0, claimed: [] });
    await grant(u, { rankedXp: { xp: 9_250 } }); // level 10, 250 in
    expect(await progress(u)).toEqual({ level: 10, xp: 250, claimed: [] });
    expect(
      (await call(u, "POST", "/papi/ranked/claim", { levels: [11] })).status,
    ).toBe(400);
    const levels = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const [r1, r2] = await Promise.all([
      call(u, "POST", "/papi/ranked/claim", { levels }),
      // An older client still names a mode: ignored, same track.
      call(u, "POST", "/papi/ranked/claim", { mode: "2v2", levels }),
    ]);
    const g = [
      RankedClaimResponseSchema.parse(await r1.json()).granted,
      RankedClaimResponseSchema.parse(await r2.json()).granted,
    ];
    // 8 x 25 + 100 (level 5) = 300 CAPS and field_olive at level 10.
    expect(g).toContainEqual({
      caps: 300,
      skins: ["field_olive"],
      duplicates: [],
      plutonium: 0,
    });
    expect(g).toContainEqual({
      caps: 0,
      skins: [],
      duplicates: [],
      plutonium: 0,
    });
    expect((await wallet(u.id))!.caps).toBe(300);
    expect((await progress(u)).claimed).toEqual(levels);
    await expectLedgerMatchesWallet(u);
  });

  it("levels claimed on the old per-mode tracks do not pay again", async () => {
    const u = await createUser();
    await grant(u, { rankedXp: { xp: 4_000 } }); // level 5
    // A claim made before migration 0006 (its ledger ref was "1v1:3").
    await env.DB.prepare(
      `INSERT INTO ranked_claims (user_id, level, at) VALUES (?, 3, 1)`,
    )
      .bind(u.id)
      .run();
    const res = await call(u, "POST", "/papi/ranked/claim", {
      levels: [1, 2, 3, 4, 5],
    });
    // 25 x 3 + 100 (level 5); level 3 is skipped.
    expect(RankedClaimResponseSchema.parse(await res.json()).granted).toEqual({
      caps: 175,
      skins: [],
      duplicates: [],
      plutonium: 0,
    });
    expect((await progress(u)).claimed).toEqual([1, 2, 3, 4, 5]);
  });
});

describe("equipment", () => {
  it("only owned skins can be equipped", async () => {
    const u = await createUser();
    const r1 = await call(u, "PUT", "/papi/users/@me/equipped", {
      skin: "field_olive",
    });
    expect(r1.status).toBe(403);
    expect(await r1.json()).toEqual({ code: "not_owned" });
    await grant(u, { skin: "field_olive" });
    expect(
      (
        await call(u, "PUT", "/papi/users/@me/equipped", {
          skin: "field_olive",
        })
      ).status,
    ).toBe(204);
    const row = await env.DB.prepare(
      `SELECT item FROM equipped WHERE user_id = ? AND slot = 'skin'`,
    )
      .bind(u.id)
      .first();
    expect(row).toEqual({ item: "field_olive" });
    expect(
      (await call(u, "PUT", "/papi/users/@me/equipped", { skin: null })).status,
    ).toBe(204);
    expect(
      await env.DB.prepare(`SELECT 1 FROM equipped WHERE user_id = ?`)
        .bind(u.id)
        .first(),
    ).toBeNull();
  });
});

describe("admin", () => {
  it("grant needs the admin key or a current admin role", async () => {
    const u = await createUser();
    const body = { publicId: u.publicId, caps: 10 };
    expect((await call(null, "POST", "/papi/admin/grant", body)).status).toBe(
      401,
    );
    expect((await call(u, "POST", "/papi/admin/grant", body)).status).toBe(403);
    const admin = await createUser({ role: "admin" });
    const res = await call(admin, "POST", "/papi/admin/grant", {
      ...body,
      tickets: { common: 1, rare: 2 },
      skin: "field_olive",
    });
    expect(res.status).toBe(200);
    const out = (await res.json()) as { publicId: string; wallet: unknown };
    expect(out.publicId).toBe(u.publicId);
    expect(WalletSchema.parse(out.wallet)).toEqual({
      caps: 10,
      commonTickets: 1,
      rareTickets: 2,
      plutonium: 0,
    });
    expect(
      (
        await call(
          null,
          "POST",
          "/papi/admin/grant",
          { publicId: "nobody", caps: 1 },
          ADMIN,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await call(
          null,
          "POST",
          "/papi/admin/grant",
          { publicId: u.publicId, skin: "nope" },
          ADMIN,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await call(
          null,
          "POST",
          "/papi/admin/grant",
          { publicId: u.publicId, caps: -5 },
          ADMIN,
        )
      ).status,
    ).toBe(400);
    await expectLedgerMatchesWallet(u);
  });

  it("a grant with a requestId is applied once, and records who and why", async () => {
    const u = await createUser();
    const requestId = crypto.randomUUID();
    const body = {
      publicId: u.publicId,
      plutonium: 500,
      caps: 7,
      skin: "field_olive",
      xp: 1000,
      rankedXp: { xp: 1000 },
      note: "tournament:spring-cup:1st",
      requestId,
    };
    // A retry after a timeout, and a racing duplicate.
    const outs = await Promise.all(
      [0, 1, 2].map(async () => {
        const res = await call(null, "POST", "/papi/admin/grant", body, ADMIN);
        expect(res.status).toBe(200);
        return (await res.json()) as { applied: boolean; wallet: unknown };
      }),
    );
    expect(outs.filter((o) => o.applied)).toHaveLength(1);
    for (const o of outs)
      expect(WalletSchema.parse(o.wallet)).toMatchObject({
        plutonium: 500,
        caps: 7,
      });
    const owned = await env.DB.prepare(
      `SELECT count FROM owned_skins WHERE user_id = ? AND skin_id = 'field_olive'`,
    )
      .bind(u.id)
      .first<{ count: number }>();
    expect(owned?.count).toBe(1);
    const bp = await env.DB.prepare(
      `SELECT xp FROM bp_progress WHERE user_id = ?`,
    )
      .bind(u.id)
      .first<{ xp: number }>();
    expect(bp?.xp).toBe(1000);
    const ranked = await env.DB.prepare(
      `SELECT xp FROM ranked_progress WHERE user_id = ?`,
    )
      .bind(u.id)
      .first<{ xp: number }>();
    expect(ranked?.xp).toBe(1000);
    const rows = await env.DB.prepare(
      `SELECT ref, actor, note, d_plutonium FROM ledger WHERE user_id = ? AND reason = 'admin'`,
    )
      .bind(u.id)
      .all();
    expect(rows.results).toEqual([
      {
        ref: requestId,
        actor: "api_key",
        note: "tournament:spring-cup:1st",
        d_plutonium: 500,
      },
    ]);

    // A signed-in admin is recorded by id; no requestId is a new grant each time.
    const admin = await createUser({ role: "admin" });
    for (let i = 0; i < 2; i++) {
      const res = await call(admin, "POST", "/papi/admin/grant", {
        publicId: u.publicId,
        plutonium: 1,
      });
      expect(((await res.json()) as { applied: boolean }).applied).toBe(true);
    }
    const byAdmin = await env.DB.prepare(
      `SELECT count(*) AS n FROM ledger WHERE user_id = ? AND reason = 'admin' AND actor = ?`,
    )
      .bind(u.id, `user:${admin.id}`)
      .first<{ n: number }>();
    expect(byAdmin?.n).toBe(2);
    expect((await wallet(u.id))!.plutonium).toBe(502);
    expect(
      (
        await call(
          null,
          "POST",
          "/papi/admin/grant",
          { publicId: u.publicId, caps: 1, requestId: "not-a-uuid" },
          ADMIN,
        )
      ).status,
    ).toBe(400);
    await expectLedgerMatchesWallet(u);
  });

  it("live and budget come from the directory; season creation", async () => {
    const live = await call(null, "GET", "/papi/admin/live", undefined, ADMIN);
    expect(
      AdminLiveResponseSchema.parse(await live.json()).count,
    ).toBeGreaterThanOrEqual(0);
    const budget = await call(
      null,
      "GET",
      "/papi/admin/budget",
      undefined,
      ADMIN,
    );
    AdminBudgetResponseSchema.parse(await budget.json());
    expect((await call(null, "GET", "/papi/admin/live")).status).toBe(401);

    const latest = await env.DB.prepare(
      `SELECT max(ends_at) AS e FROM seasons`,
    ).first<{ e: number }>();
    const overlap = await call(
      null,
      "POST",
      "/papi/admin/season",
      { startsAt: latest!.e - 1, endsAt: latest!.e + 10 },
      ADMIN,
    );
    expect(overlap.status).toBe(409);
    const ok = await call(
      null,
      "POST",
      "/papi/admin/season",
      {
        startsAt: latest!.e,
        endsAt: latest!.e + 90 * 86_400_000,
        premiumPriceCaps: 1000,
      },
      ADMIN,
    );
    expect(ok.status).toBe(201);
    expect(await ok.json()).toMatchObject({
      startsAt: latest!.e,
      maxLevel: 50,
      premiumPriceCaps: 1000,
    });
  });
});

describe("rate limits and accounts", () => {
  it("an empty mutation bucket gives 429; a deleted account gives 401", async () => {
    const u = await createUser();
    await env.DB.prepare(
      `UPDATE users SET rl_tokens = 0, rl_at = ? WHERE id = ?`,
    )
      .bind(Date.now() + 60_000, u.id)
      .run();
    const r = await call(u, "POST", "/papi/battlepass/claim", {
      items: [{ track: "free", level: 1 }],
    });
    expect(r.status).toBe(429);
    const d = await createUser();
    await env.DB.prepare(`UPDATE users SET deleted_at = ? WHERE id = ?`)
      .bind(Date.now(), d.id)
      .run();
    expect((await call(d, "GET", "/papi/battlepass/@me")).status).toBe(401);
  });
});
