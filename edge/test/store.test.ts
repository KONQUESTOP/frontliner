// The daily store (POST /papi/store/purchase, GET /papi/store), Plutonium
// (pass and ranked claims, admin grants, /users/@me) and where crate tickets
// come from, against D1. The pure rules are in test/node/economyRules.test.ts.

import {
  ApiErrorCode,
  BattlePassClaimResponseSchema,
  RankedClaimResponseSchema,
  StorePurchaseResponseSchema,
  StoreRotationResponseSchema,
  WalletSchema,
} from "@openfront/shared/FrontlinerApiSchemas";
import { storeEligibleSkins } from "@openfront/shared/FrontlinerCatalog";
import {
  storeDay,
  storeRotation,
  type StoreOffer,
} from "@openfront/shared/FrontlinerStore";
import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { adminGrant } from "../src/core/economy/admin";
import {
  purchaseSkin,
  STORE_DAILY_PURCHASE_CAP,
  storeSeed,
} from "../src/core/economy/store";
import { HttpError } from "../src/http";
import { ingest, ledgerSum, wallet } from "./gameFixtures";
import { authHeaders, createUser, tokenFor, type TestUser } from "./helpers";

const BASE = "http://localhost:8787";
const ADMIN = authHeaders("test-admin-api-key");
const SEED = storeSeed(env);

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
  expect(res.status, await res.clone().text()).toBe(200);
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

const today = () => storeRotation(storeDay(Date.now()), SEED);
const offerOf = (pred: (o: StoreOffer) => boolean) => {
  const o = today().offers.find(pred);
  if (!o) throw new Error("no such offer today");
  return o;
};
const buy = (
  u: TestUser,
  o: StoreOffer,
  currency: "plutonium" | "caps" = "plutonium",
  requestId: string = crypto.randomUUID(),
  price?: number,
) =>
  call(u, "POST", "/papi/store/purchase", {
    skinId: o.skinId,
    currency,
    price: price ?? (currency === "caps" ? o.caps : o.plutonium),
    requestId,
  });

describe("GET /papi/store", () => {
  it("serves today's rotation, the same for everyone, cached until it ends", async () => {
    const res = await call(null, "GET", "/papi/store");
    expect(res.status).toBe(200);
    const body = StoreRotationResponseSchema.parse(await res.json());
    expect(body).toEqual(today());
    const maxAge = Number(
      /max-age=(\d+)/.exec(res.headers.get("cache-control") ?? "")?.[1],
    );
    expect(maxAge).toBeGreaterThanOrEqual(0);
    expect(maxAge).toBeLessThanOrEqual(300);
    expect(maxAge * 1000).toBeLessThanOrEqual(body.endsAt - Date.now() + 1000);
    const u = await createUser();
    const signedIn = StoreRotationResponseSchema.parse(
      await (await call(u, "GET", "/papi/store")).json(),
    );
    expect(signedIn).toEqual(body);
  });
});

describe("POST /papi/store/purchase", () => {
  it("buys with Plutonium once per requestId, ledgered", async () => {
    const u = await createUser();
    await grant(u, { plutonium: 2000, note: "tournament:test-cup:1st" });
    const top = offerOf((o) => o.rarity === "epic" || o.rarity === "legendary");
    const id = crypto.randomUUID();
    // Racing replays of one request: charged once.
    const racing = await Promise.all(
      Array.from({ length: 4 }, () => buy(u, top, "plutonium", id)),
    );
    const parsed = await Promise.all(
      racing.map(async (r) => {
        expect(r.status, await r.clone().text()).toBe(200);
        return StorePurchaseResponseSchema.parse(await r.json());
      }),
    );
    for (const p of parsed) {
      expect(p).toMatchObject({
        skinId: top.skinId,
        currency: "plutonium",
        price: top.plutonium,
      });
    }
    const w = (await wallet(u.id))!;
    expect(w.plutonium).toBe(2000 - top.plutonium);
    expect(w.caps).toBe(0);
    // No tickets from the store.
    expect([w.common_tickets, w.rare_tickets]).toEqual([0, 0]);
    const owned = await env.DB.prepare(
      `SELECT count, source FROM owned_skins WHERE user_id = ? AND skin_id = ?`,
    )
      .bind(u.id, top.skinId)
      .first();
    expect(owned).toEqual({ count: 1, source: "store" });
    const rows = await env.DB.prepare(
      `SELECT d_plutonium, d_caps, reason, ref FROM ledger WHERE user_id = ? AND reason = 'store'`,
    )
      .bind(u.id)
      .all();
    expect(rows.results).toEqual([
      { d_plutonium: -top.plutonium, d_caps: 0, reason: "store", ref: id },
    ]);
    // The same requestId later: the recorded purchase, nothing charged.
    const again = await buy(u, top, "plutonium", id);
    expect(again.status).toBe(200);
    expect((await wallet(u.id))!.plutonium).toBe(2000 - top.plutonium);
    // A new request for the owned skin: refused, nothing charged.
    const dup = await buy(u, top);
    expect(dup.status).toBe(409);
    expect(await dup.json()).toEqual({ code: ApiErrorCode.AlreadyOwned });
    expect((await wallet(u.id))!.plutonium).toBe(2000 - top.plutonium);
    await expectLedgerMatchesWallet(u);
  });

  it("buys a CAPS offer with CAPS, and refuses CAPS where the offer is Plutonium only", async () => {
    const u = await createUser();
    await grant(u, { caps: 15000 });
    const capsCommon = offerOf((o) => o.rarity === "common" && o.caps !== null);
    expect(capsCommon.caps).toBe(3000);
    const res = await buy(u, capsCommon, "caps");
    expect(res.status, await res.clone().text()).toBe(200);
    const body = StorePurchaseResponseSchema.parse(await res.json());
    expect(body.wallet).toMatchObject({ caps: 12000, plutonium: 0 });

    const capsRare = offerOf((o) => o.rarity === "rare" && o.caps !== null);
    expect(capsRare.caps).toBe(9000);
    expect((await buy(u, capsRare, "caps")).status).toBe(200);
    expect((await wallet(u.id))!.caps).toBe(3000);

    for (const o of today().offers.filter((x) => x.caps === null)) {
      const r = await buy(u, o, "caps", crypto.randomUUID(), 3000);
      expect(r.status, o.skinId).toBe(409);
      expect(await r.json()).toEqual({ code: ApiErrorCode.PriceMismatch });
    }
    expect((await wallet(u.id))!.caps).toBe(3000);
    await expectLedgerMatchesWallet(u);
  });

  it("refuses a skin outside today's rotation, a wrong price and a short balance", async () => {
    const u = await createUser();
    await grant(u, { plutonium: 80 });
    const offered = new Set(today().offers.map((o) => o.skinId));
    const outside = storeEligibleSkins("rare").find((s) => !offered.has(s.id))!;
    const r1 = await call(u, "POST", "/papi/store/purchase", {
      skinId: outside.id,
      currency: "plutonium",
      price: 100,
      requestId: crypto.randomUUID(),
    });
    expect(r1.status).toBe(409);
    expect(await r1.json()).toEqual({ code: ApiErrorCode.NotInRotation });
    // A ranked-only common is never sold.
    const r2 = await call(u, "POST", "/papi/store/purchase", {
      skinId: "trench_line",
      currency: "plutonium",
      price: 75,
      requestId: crypto.randomUUID(),
    });
    expect(r2.status).toBe(409);

    const common = offerOf((o) => o.rarity === "common");
    const cheap = await buy(u, common, "plutonium", crypto.randomUUID(), 1);
    expect(cheap.status).toBe(409);
    expect(await cheap.json()).toEqual({ code: ApiErrorCode.PriceMismatch });

    const rare = offerOf((o) => o.rarity === "rare");
    const short = await buy(u, rare); // 100 > 80
    expect(short.status).toBe(400);
    expect(await short.json()).toEqual({
      code: ApiErrorCode.InsufficientBalance,
    });
    expect((await wallet(u.id))!.plutonium).toBe(80);
    expect(
      await env.DB.prepare(
        `SELECT 1 FROM owned_skins WHERE user_id = ? AND skin_id = ?`,
      )
        .bind(u.id, rare.skinId)
        .first(),
    ).toBeNull();
    // 75 fits.
    expect((await buy(u, common)).status).toBe(200);
    expect((await wallet(u.id))!.plutonium).toBe(5);
    await expectLedgerMatchesWallet(u);
  });

  it("validates against the rotation of the moment it is made", async () => {
    const u = await createUser();
    await adminGrant(env.DB, { publicId: u.publicId, plutonium: 2000 });
    const now = Date.now();
    const day = storeDay(now);
    const rot = storeRotation(day, SEED);
    // A skin from today that tomorrow does not offer, bought "tomorrow".
    const tomorrow = storeRotation(day + 1, SEED);
    const gone = rot.offers.find(
      (o) => !tomorrow.offers.some((t) => t.skinId === o.skinId),
    )!;
    await expect(
      purchaseSkin(
        env.DB,
        u.id,
        SEED,
        {
          skinId: gone.skinId,
          currency: "plutonium",
          price: gone.plutonium,
          requestId: crypto.randomUUID(),
        },
        { now: rot.endsAt },
      ),
    ).rejects.toMatchObject({ status: 409, code: ApiErrorCode.NotInRotation });
    // Another seed is another rotation.
    expect(storeRotation(day, "other-seed")).not.toEqual(rot);
  });

  it("caps purchases per UTC day", async () => {
    const u = await createUser();
    await adminGrant(env.DB, { publicId: u.publicId, plutonium: 5000 });
    const day = storeDay(Date.now());
    // Purchases already made today (of skins outside the rotation).
    const others = storeEligibleSkins("rare").slice(
      0,
      STORE_DAILY_PURCHASE_CAP,
    );
    await env.DB.batch(
      others.map((s) =>
        env.DB.prepare(
          `INSERT INTO store_purchases (id, user_id, day, skin_id, currency, price, at)
           VALUES (?, ?, ?, ?, 'plutonium', 100, ?)`,
        ).bind(crypto.randomUUID(), u.id, day, s.id, Date.now()),
      ),
    );
    const o = today().offers.find(
      (x) => !others.some((s) => s.id === x.skinId),
    )!;
    let caught: unknown = null;
    try {
      await purchaseSkin(env.DB, u.id, SEED, {
        skinId: o.skinId,
        currency: "plutonium",
        price: o.plutonium,
        requestId: crypto.randomUUID(),
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(HttpError);
    expect(caught).toMatchObject({
      status: 429,
      code: ApiErrorCode.DailyLimit,
    });
    expect((await wallet(u.id))!.plutonium).toBe(5000);
  });

  it("needs a signed-in account and a valid body", async () => {
    const o = today().offers[0];
    expect((await buy(null as unknown as TestUser, o)).status).toBe(401);
    const u = await createUser();
    const bad = await call(u, "POST", "/papi/store/purchase", {
      skinId: o.skinId,
      currency: "gold",
      price: 1,
      requestId: "not-a-uuid",
    });
    expect(bad.status).toBe(400);
  });

  it("refuses the old, pre-tripling CAPS prices with price_mismatch", async () => {
    const u = await createUser();
    await grant(u, { plutonium: 5000, caps: 20000 });
    const oldCaps = { common: 1000, rare: 3000 } as const;
    for (const o of today().offers) {
      if (o.caps === null) continue;
      const rarity = o.rarity as "common" | "rare";
      expect(o.caps).toBe(oldCaps[rarity] * 3);
      const c = await buy(u, o, "caps", crypto.randomUUID(), oldCaps[rarity]);
      expect(c.status, o.skinId).toBe(409);
      expect(await c.json()).toEqual({ code: ApiErrorCode.PriceMismatch });
    }
    expect(await wallet(u.id)).toMatchObject({ plutonium: 5000, caps: 20000 });
    await expectLedgerMatchesWallet(u);
  });

  it("never reveals another account's purchase by its requestId", async () => {
    const [a, b] = [await createUser(), await createUser()];
    await adminGrant(env.DB, { publicId: a.publicId, plutonium: 300 });
    const o = offerOf((x) => x.rarity === "common");
    const id = crypto.randomUUID();
    expect((await buy(a, o, "plutonium", id)).status).toBe(200);
    const r = await buy(b, o, "plutonium", id);
    expect(r.status).toBe(409);
    expect((await wallet(b.id))!.plutonium).toBe(0);
  });
});

describe("Plutonium sources", () => {
  it("admin grants are ledgered (with the note) and show as currency.hard", async () => {
    const u = await createUser();
    const out = (await grant(u, {
      plutonium: 250,
      note: "tournament:winter-cup:2nd",
    })) as { wallet: unknown };
    expect(WalletSchema.parse(out.wallet)).toMatchObject({ plutonium: 250 });
    const row = await env.DB.prepare(
      `SELECT d_plutonium, note, actor FROM ledger WHERE user_id = ? AND reason = 'admin'`,
    )
      .bind(u.id)
      .first<{ d_plutonium: number; note: string; actor: string }>();
    expect(row).toEqual({
      d_plutonium: 250,
      note: "tournament:winter-cup:2nd",
      actor: "api_key",
    });
    const me = (await (await call(u, "GET", "/papi/users/@me")).json()) as {
      player: { currency: { soft: string; hard: string } };
    };
    expect(me.player.currency.hard).toBe("250");
    // Not the admin key and not an admin: refused.
    const self = await call(u, "POST", "/papi/admin/grant", {
      publicId: u.publicId,
      plutonium: 1000,
    });
    expect(self.status).toBe(403);
    // Bounded and validated.
    for (const body of [
      { plutonium: -1 },
      { plutonium: 100_001 },
      { plutonium: 1, note: "no;semicolons" },
    ]) {
      const r = await call(
        null,
        "POST",
        "/papi/admin/grant",
        { publicId: u.publicId, ...body },
        ADMIN,
      );
      expect(r.status, JSON.stringify(body)).toBe(400);
    }
    await expectLedgerMatchesWallet(u);
  });

  it("pass levels pay their Plutonium once, on top of their CAPS", async () => {
    const u = await createUser();
    await grant(u, { premium: true, xp: 17_000 }); // level 18
    const items = [
      { track: "free", level: 5 },
      { track: "free", level: 15 },
      { track: "premium", level: 5 },
      { track: "premium", level: 8 },
      { track: "premium", level: 18 },
      { track: "free", level: 10 },
    ];
    const res = await call(u, "POST", "/papi/battlepass/claim", { items });
    const body = BattlePassClaimResponseSchema.parse(await res.json());
    // Free 5 + 5; premium 25 + 20 + 20.
    expect(body.granted.plutonium).toBe(5 + 5 + 25 + 20 + 20);
    expect(body.granted.caps).toBe(50 * 2 + 150 * 3);
    expect(body.granted.commonTickets).toBe(1);
    expect(body.wallet.plutonium).toBe(75);
    const again = BattlePassClaimResponseSchema.parse(
      await (await call(u, "POST", "/papi/battlepass/claim", { items })).json(),
    );
    expect(again.granted.plutonium).toBe(0);
    expect((await wallet(u.id))!.plutonium).toBe(75);
    await expectLedgerMatchesWallet(u);
  });

  it("ranked pays 25 Plutonium every 25 levels", async () => {
    const u = await createUser();
    await grant(u, { rankedXp: { xp: 49_000 } }); // level 50
    const levels = Array.from({ length: 50 }, (_, i) => i + 1);
    const res = await call(u, "POST", "/papi/ranked/claim", { levels });
    const g = RankedClaimResponseSchema.parse(await res.json()).granted;
    expect(g.plutonium).toBe(50);
    const w = (await wallet(u.id))!;
    expect(w.plutonium).toBe(50);
    // Ranked never pays a ticket.
    expect([w.common_tickets, w.rare_tickets]).toEqual([0, 0]);
    await expectLedgerMatchesWallet(u);
  });
});

describe("crate tickets come only from the pass", () => {
  it("a new account, ingested games and ranked games grant none", async () => {
    const a = await createUser({ verified: true });
    const b = await createUser({ verified: true });
    for (const u of [a, b]) {
      const w = (await wallet(u.id))!;
      expect([w.common_tickets, w.rare_tickets]).toEqual([0, 0]);
    }
    await ingest({ players: [{ user: a }, { user: b }], winner: 0 });
    await ingest(
      {
        rankedType: "1v1",
        players: [{ user: a }, { user: b }],
        winner: 1,
        durationS: 400,
      },
      { matchmade: true },
    );
    for (const u of [a, b]) {
      const w = (await wallet(u.id))!;
      expect([w.common_tickets, w.rare_tickets]).toEqual([0, 0]);
      const l = (await ledgerSum(u.id))!;
      expect([l.common, l.rare]).toEqual([0, 0]);
    }
  });
});
