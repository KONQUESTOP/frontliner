// WP2: buildUserMe (4 fixtures), /users/@me GET/PATCH/DELETE, /cosmetics.json.

import { UserMeResponseSchema } from "@openfront/shared/ApiSchemas";
import { CosmeticsSchema } from "@openfront/shared/CosmeticSchemas";
import { FRONTLINER_SKINS } from "@openfront/shared/FrontlinerCatalog";
import {
  extraFlare,
  FRONTLINER_EXTRAS,
} from "@openfront/shared/FrontlinerCosmetics";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { buildCosmeticsJson } from "../src/core/cosmeticsJson";
import { currentSeason } from "../src/core/db";
import { buildUserMe, userMeJson } from "../src/core/userMe";
import { DELETED_USERNAME } from "../src/routes/profile";
import { authHeaders, createUser, tokenFor } from "./helpers";
import { call } from "./oauthStubs";

const FREE_EXTRA_FLARES = FRONTLINER_EXTRAS.filter(
  (e) => e.source.type === "free",
).map(extraFlare);

const db = () => env.DB;

async function run(sql: string, ...params: unknown[]) {
  await db()
    .prepare(sql)
    .bind(...params)
    .run();
}

let clanSeq = 0;
async function makeClan(
  leaderId: string,
  name = "Clan",
  now = Date.now(),
): Promise<string> {
  const tag = `T${(++clanSeq).toString(36).toUpperCase()}X`;
  await db().batch([
    db()
      .prepare(
        `INSERT INTO clans (tag, name, created_by, created_at) VALUES (?, ?, ?, ?)`,
      )
      .bind(tag, name, leaderId, now),
    db()
      .prepare(
        `INSERT INTO clan_members (user_id, tag, role, joined_at) VALUES (?, ?, 'leader', ?)`,
      )
      .bind(leaderId, tag, now),
  ]);
  return tag;
}

/** Parses exactly as the client and the Node game server do. */
function parseWire(me: unknown) {
  return UserMeResponseSchema.parse(JSON.parse(JSON.stringify(me)));
}

describe("buildUserMe", () => {
  it("fixture 1: a brand-new Discord account", async () => {
    const u = await createUser({ username: "Fresh" });
    await run(
      `INSERT INTO identities (provider, provider_user_id, user_id, display_name, avatar, discriminator, linked_at)
       VALUES ('discord', ?, ?, 'freshie', NULL, '0', ?)`,
      `d-${u.id}`,
      u.id,
      Date.now(),
    );
    const me = await buildUserMe(db(), u.id);
    const parsed = parseWire(userMeJson(me!));
    const season = await currentSeason(db());
    expect(parsed.user.discord).toEqual({
      id: `d-${u.id}`,
      avatar: null,
      username: "freshie",
      global_name: null,
      discriminator: "0",
    });
    expect(parsed.user.google).toBeUndefined();
    expect(parsed.player).toMatchObject({
      publicId: u.publicId,
      adfree: true,
      canCreatePublicLobbies: false,
      username: "Fresh",
      // Only the free prototype flags, crown and effect.
      flares: FREE_EXTRA_FLARES,
      friends: [],
      subscription: null,
      currency: { soft: 0, hard: 0 },
      clans: [],
      clanRequests: [],
      leaderboard: {},
      frontliner: {
        season: season.id,
        bp: { level: 1, xp: 0, premium: false },
        tickets: { common: 0, rare: 0 },
        ranked: { level: 1, xp: 0 },
      },
    });
    expect(parsed.ban).toBeUndefined();
    // A Member until every verification check passes.
    expect(parsed.player.trustTier).toBe("untrusted");
    expect(parsed.player.verification).toMatchObject({
      level: "member",
      verified: false,
      status: "none",
      checks: {
        discordLinked: true,
        // "d-<uuid>" is not a snowflake: no age.
        discordAgeDays: null,
        discordAgeOk: false,
        emailVerified: null,
        games: 0,
        gamesRequired: 1,
        notLinked: true,
        goodStanding: true,
      },
      requirements: { discordAgeDays: 30, games: 1 },
    });
  });

  it("a Verified account is trustTier trusted with the verified level", async () => {
    const u = await createUser({ verified: true });
    const parsed = parseWire(userMeJson((await buildUserMe(db(), u.id))!));
    expect(parsed.player.trustTier).toBe("trusted");
    expect(parsed.player.verification).toMatchObject({
      level: "verified",
      verified: true,
      status: "verified",
    });
    // A flag overrides a stored 'verified'.
    await run(`UPDATE users SET role = 'flagged' WHERE id = ?`, u.id);
    const flagged = parseWire(userMeJson((await buildUserMe(db(), u.id))!));
    expect(flagged.player.trustTier).toBe("untrusted");
    expect(flagged.player.verification?.checks.goodStanding).toBe(false);
  });

  it("fixture 2: a Google-only account with no username", async () => {
    const u = await createUser({ caps: 75, common: 2, rare: 1 });
    await run(`UPDATE users SET username = NULL WHERE id = ?`, u.id);
    await run(
      `INSERT INTO identities (provider, provider_user_id, user_id, email, linked_at)
       VALUES ('google', ?, ?, 'me@example.com', ?)`,
      `g-${u.id}`,
      u.id,
      Date.now(),
    );
    const parsed = parseWire(userMeJson((await buildUserMe(db(), u.id))!));
    expect(parsed.user).toEqual({ google: { email: "me@example.com" } });
    expect(parsed.player.username).toBeNull();
    expect(parsed.player.currency).toEqual({ soft: 75, hard: 0 });
    expect(parsed.player.frontliner?.tickets).toEqual({ common: 2, rare: 1 });
  });

  it("fixture 3: a veteran with both identities, skins, a clan, stats and progress", async () => {
    const u = await createUser({ caps: 1234 });
    const now = Date.now();
    const season = await currentSeason(db(), now);
    await db().batch([
      db()
        .prepare(
          `INSERT INTO identities (provider, provider_user_id, user_id, display_name, avatar, discriminator, linked_at)
           VALUES ('discord', ?, ?, 'vet', 'a1b2', '0', ?)`,
        )
        .bind(`d-${u.id}`, u.id, now),
      db()
        .prepare(
          `INSERT INTO identities (provider, provider_user_id, user_id, email, linked_at)
           VALUES ('google', ?, ?, NULL, ?)`,
        )
        .bind(`g-${u.id}`, u.id, now + 1),
      db()
        .prepare(
          `INSERT INTO owned_skins (user_id, skin_id, count, source, first_at) VALUES
             (?1, 'field_olive', 2, 'crate', ?2), (?1, 'sovereign_aurum', 1, 'crate', ?2 + 1)`,
        )
        .bind(u.id, now),
      db()
        .prepare(
          `UPDATE bp_progress SET xp = 12500, premium = 1 WHERE user_id = ? AND season_id = ?`,
        )
        .bind(u.id, season.id),
      db()
        .prepare(`INSERT INTO ranked_progress (user_id, xp) VALUES (?1, 2350)`)
        .bind(u.id),
      db()
        .prepare(
          `INSERT INTO player_stats (user_id, mode, wins, losses, elo, peak_elo) VALUES
             (?1, '1v1', 5, 2, 1043.6, 1050), (?1, 'ffa', 1, 9, 980.2, 1000)`,
        )
        .bind(u.id),
    ]);
    const tag = await makeClan(u.id, "Vet Squad", now);
    const mate = await createUser();
    await run(
      `INSERT INTO clan_members (user_id, tag, role, joined_at) VALUES (?, ?, 'member', ?)`,
      mate.id,
      tag,
      now,
    );
    const other = await createUser();
    const otherTag = await makeClan(other.id, "Others");
    // A request can only exist for a clan the user is not in; fixture data only.
    await run(
      `INSERT INTO clan_requests (user_id, tag, created_at) VALUES (?, ?, ?)`,
      u.id,
      otherTag,
      now,
    );

    const parsed = parseWire(
      userMeJson((await buildUserMe(db(), u.id, { now }))!),
    );
    expect(parsed.user.discord?.avatar).toBe("a1b2");
    expect(parsed.user.google).toEqual({ email: "" });
    expect(parsed.player.flares).toEqual([
      "skin:field_olive",
      "skin:sovereign_aurum",
      // Derived from progress: the free items, and pass level 13 unlocks the
      // level 5 effect and the level 9 flag (nothing at ranked level 3).
      "flag:flag_frontline",
      "flag:flag_outpost",
      "flag:flag_vanguard",
      "crown:crown_bronze",
      "effect:effect_spark",
      "effect:effect_shockwave",
    ]);
    expect(parsed.player.currency).toEqual({ soft: 1234, hard: 0 });
    expect(parsed.player.clans).toEqual([
      {
        tag,
        name: "Vet Squad",
        role: "leader",
        joinedAt: new Date(now).toISOString(),
        memberCount: 2,
      },
    ]);
    expect(parsed.player.clanRequests).toEqual([
      { tag: otherTag, name: "Others", createdAt: new Date(now).toISOString() },
    ]);
    expect(parsed.player.leaderboard).toEqual({
      oneVone: { elo: 1044 },
      ffa: { elo: 980 },
    });
    expect(parsed.player.frontliner).toEqual({
      season: season.id,
      // 12,500 XP at 1,000 per level: level 13, 500 into it.
      bp: { level: 13, xp: 500, premium: true },
      tickets: { common: 0, rare: 0 },
      // The one track 1v1 and 2v2 share.
      ranked: { level: 3, xp: 350 },
      // Made by the test helper, never signed in: no welcome bonus yet.
      welcomeBonus: null,
    });
  });

  it("fixture 4: a banned account carries the ban; a max-level pass", async () => {
    const u = await createUser({ role: "banned" });
    const season = await currentSeason(db());
    await run(
      `UPDATE bp_progress SET xp = 10000000 WHERE user_id = ? AND season_id = ?`,
      u.id,
      season.id,
    );
    const parsed = parseWire(userMeJson((await buildUserMe(db(), u.id))!));
    expect(parsed.ban).toEqual({
      category: "banned",
      reason: null,
      expiresAt: null,
    });
    expect(parsed.user).toEqual({});
    expect(parsed.player.frontliner?.bp).toEqual({
      level: season.maxLevel,
      xp: 0,
      premium: false,
    });
  });

  it("resolves null for a missing or deleted user", async () => {
    expect(await buildUserMe(db(), crypto.randomUUID())).toBeNull();
    const u = await createUser();
    await run(`UPDATE users SET deleted_at = 1 WHERE id = ?`, u.id);
    expect(await buildUserMe(db(), u.id)).toBeNull();
  });

  it("sends currency as decimal strings on the wire", () => {
    const json = userMeJson({
      user: {},
      steamLicence: false,
      steamLicenceSince: null,
      noticesSeen: [],
      pendingMessages: [],
      player: {
        publicId: "x",
        adfree: true,
        canCreatePublicLobbies: false,
        achievements: { singleplayerMap: [], player: [] },
        friends: [],
        subscription: null,
        currency: { soft: 7, hard: 0 },
      },
    } as never) as { player: { currency: unknown } };
    expect(json.player.currency).toEqual({ soft: "7", hard: "0" });
  });
});

describe("GET/PATCH/DELETE /users/@me", () => {
  it("GET needs a valid token and returns the parsed shape", async () => {
    expect((await call("/papi/users/@me")).status).toBe(401);
    expect(
      (await call("/papi/users/@me", { headers: authHeaders("nope") })).status,
    ).toBe(401);
    const u = await createUser({ caps: 10 });
    const res = await call("/papi/users/@me", {
      headers: authHeaders(await tokenFor(u)),
    });
    expect(res.status).toBe(200);
    const raw = (await res.json()) as { player: { currency: unknown } };
    expect(raw.player.currency).toEqual({ soft: "10", hard: "0" });
    expect(UserMeResponseSchema.parse(raw).player.publicId).toBe(u.publicId);
  });

  it("GET is 403 for a banned token and 401 once the account is deleted", async () => {
    const b = await createUser({ role: "banned" });
    expect(
      (
        await call("/papi/users/@me", {
          headers: authHeaders(await tokenFor(b)),
        })
      ).status,
    ).toBe(403);
    const u = await createUser();
    const t = await tokenFor(u);
    await run(`UPDATE users SET deleted_at = 1 WHERE id = ?`, u.id);
    expect(
      (await call("/papi/users/@me", { headers: authHeaders(t) })).status,
    ).toBe(401);
  });

  async function patch(token: string, body: unknown) {
    return call("/papi/users/@me", {
      method: "PATCH",
      headers: { ...authHeaders(token), "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  it("PATCH sets a valid username and refuses bad ones", async () => {
    const u = await createUser();
    const t = await tokenFor(u);
    const ok = await patch(t, { username: "  New   Name " });
    expect(ok.status).toBe(200);
    expect(UserMeResponseSchema.parse(await ok.json()).player.username).toBe(
      "New Name",
    );
    expect((await patch(t, { username: "ab" })).status).toBe(400);
    expect((await patch(t, { username: "x".repeat(21) })).status).toBe(400);
    expect((await patch(t, {})).status).toBe(400);
    const bad = await patch(t, { username: "<script>" });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ code: "username_invalid" });
    const profane = await patch(t, { username: "nazi lord" });
    expect(profane.status).toBe(400);
    expect(await profane.json()).toEqual({ code: "username_profane" });
    const row = await db()
      .prepare(`SELECT username FROM users WHERE id = ?`)
      .bind(u.id)
      .first<{ username: string }>();
    expect(row?.username).toBe("New Name");
  });

  it("PATCH spends the mutation bucket", async () => {
    const u = await createUser();
    const t = await tokenFor(u);
    await run(
      `UPDATE users SET rl_tokens = 0, rl_at = ? WHERE id = ?`,
      Date.now() + 60_000,
      u.id,
    );
    expect((await patch(t, { username: "Bucket" })).status).toBe(429);
  });

  it("PATCH refuses a user banned after their JWT was minted", async () => {
    const u = await createUser({ username: "Before Ban" });
    const t = await tokenFor(u); // role "user" in the claims
    await run(`UPDATE users SET role = 'banned' WHERE id = ?`, u.id);
    const res = await patch(t, { username: "Evasion" });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "forbidden" });
    const row = await db()
      .prepare(`SELECT username FROM users WHERE id = ?`)
      .bind(u.id)
      .first<{ username: string }>();
    expect(row?.username).toBe("Before Ban");
  });

  it("DELETE soft-deletes and scrubs the account", async () => {
    const u = await createUser({ username: "Leaving" });
    const t = await tokenFor(u);
    const now = Date.now();
    const leader = await createUser();
    const tag = await makeClan(leader.id);
    await db().batch([
      db()
        .prepare(
          `INSERT INTO identities (provider, provider_user_id, user_id, email, linked_at)
           VALUES ('google', ?, ?, 'bye@example.com', ?)`,
        )
        .bind(`g-del-${u.id}`, u.id, now),
      db()
        .prepare(
          `INSERT INTO sessions (id, user_id, provider, secret_hash, created_at, expires_at)
           VALUES (?, ?, 'google', 'h', ?, ?)`,
        )
        .bind(`sess-${u.id}`, u.id, now, now + 1e9),
      db()
        .prepare(
          `INSERT INTO clan_members (user_id, tag, role, joined_at) VALUES (?, ?, 'member', ?)`,
        )
        .bind(u.id, tag, now),
      db()
        .prepare(
          `INSERT INTO games (game_id, bucket, private, human_count, stats_agreed, git_commit, ingested_at)
           VALUES (?, 'ffa', 0, 2, 1, 'DEV', ?)`,
        )
        .bind(`G${u.id.slice(0, 7)}`, now),
      db()
        .prepare(
          `INSERT INTO game_players (game_id, client_id, user_id, username, won)
           VALUES (?, 'c1', ?, 'Leaving', 1)`,
        )
        .bind(`G${u.id.slice(0, 7)}`, u.id),
    ]);

    const res = await call("/papi/users/@me", {
      method: "DELETE",
      headers: authHeaders(t),
    });
    expect(res.status).toBe(204);
    expect(res.headers.getSetCookie().join()).toContain("fl_rt=;");

    const row = await db()
      .prepare(`SELECT * FROM users WHERE id = ?`)
      .bind(u.id)
      .first<{ deleted_at: number | null; username: string | null }>();
    expect(row?.deleted_at).not.toBeNull();
    expect(row?.username).toBeNull();
    for (const table of [
      "identities",
      "sessions",
      "clan_members",
      "clan_requests",
    ]) {
      const n = await db()
        .prepare(`SELECT count(*) AS n FROM ${table} WHERE user_id = ?`)
        .bind(u.id)
        .first<{ n: number }>();
      expect(n?.n, table).toBe(0);
    }
    const gp = await db()
      .prepare(`SELECT username FROM game_players WHERE user_id = ?`)
      .bind(u.id)
      .first<{ username: string }>();
    expect(gp?.username).toBe(DELETED_USERNAME);
    // The wallet and history rows stay (soft delete); the account is gone.
    expect(
      (await call("/papi/users/@me", { headers: authHeaders(t) })).status,
    ).toBe(401);
    expect(
      (
        await call("/papi/users/@me", {
          method: "DELETE",
          headers: authHeaders(t),
        })
      ).status,
    ).toBe(401);
  });

  it("DELETE refuses a clan leader until they transfer", async () => {
    const u = await createUser();
    const t = await tokenFor(u);
    await makeClan(u.id);
    const res = await call("/papi/users/@me", {
      method: "DELETE",
      headers: authHeaders(t),
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ code: "leader_must_transfer" });
    const row = await db()
      .prepare(`SELECT deleted_at FROM users WHERE id = ?`)
      .bind(u.id)
      .first<{ deleted_at: number | null }>();
    expect(row?.deleted_at).toBeNull();
    const m = await db()
      .prepare(`SELECT count(*) AS n FROM clan_members WHERE user_id = ?`)
      .bind(u.id)
      .first<{ n: number }>();
    expect(m?.n).toBe(1);
  });
});

describe("/cosmetics.json", () => {
  it("parses with CosmeticsSchema and lists every catalog skin, none for sale", async () => {
    const res = await call("/papi/cosmetics.json");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
    const raw = await res.json();
    const parsed = CosmeticsSchema.parse(raw);
    expect(Object.keys(parsed.skins ?? {}).sort()).toEqual(
      FRONTLINER_SKINS.map((s) => s.id).sort(),
    );
    for (const s of FRONTLINER_SKINS) {
      const entry = parsed.skins![s.id];
      expect(entry).toMatchObject({
        name: s.id,
        rarity: s.rarity,
        url: s.url,
        product: null,
      });
      expect(entry.priceSoft).toBeUndefined();
      expect(entry.priceHard).toBeUndefined();
    }
    expect(raw).toEqual(buildCosmeticsJson());
    // The prototype flags and crowns (effects are not drawn in game yet).
    expect(Object.keys(parsed.flags).sort()).toEqual(
      FRONTLINER_EXTRAS.filter((e) => e.kind === "flag")
        .map((e) => e.id)
        .sort(),
    );
    expect(Object.keys(parsed.crowns ?? {}).sort()).toEqual(
      FRONTLINER_EXTRAS.filter((e) => e.kind === "crown")
        .map((e) => e.id)
        .sort(),
    );
  });

  it("404s the upstream-only catalog routes", async () => {
    for (const p of [
      "/papi/cluster.json",
      "/papi/map_weights",
      "/papi/custom_tribes",
    ]) {
      expect((await call(p)).status).toBe(404);
    }
  });
});
