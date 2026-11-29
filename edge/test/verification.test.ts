// Account verification (src/core/verification.ts): the five checks, alt
// links, sticky statuses, triggers, admin routes, account delete, cron and
// the promise that a Discord email address is never stored or logged.

import { GameType } from "@openfront/engine-api/game/GameTypes";
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deviceId } from "../src/auth/cookies";
import { DISCORD_SCOPE } from "../src/auth/discord";
import type { AccountVerificationRow } from "../src/core/db";
import { buildClanSkillBoards } from "../src/core/economy/boards";
import { applyVerdict } from "../src/core/economy/verify";
import {
  CROWDED_GROUP_ACCOUNTS,
  deviceHash,
  discordAgeDays,
  discordBlockHash,
  discordCreatedAt,
  evaluateAfterGame,
  evaluateVerification,
  GAMES_REQUIRED,
  recordSignalsStatements,
  GAMES_PER_DAY_COUNTED,
  isHostingNetwork,
  networkRiskStatement,
  recheckLinks,
  resetRefreshThrottle,
  SIGNAL_RETENTION_MS,
  SIGNAL_WINDOW_MS,
  verificationJson,
} from "../src/core/verification";
import { cleanup } from "../src/cron";
import { ipGroup } from "../src/http";
import { ingest } from "./gameFixtures";
import {
  authHeaders,
  createUser,
  seedVerified,
  tokenFor,
  type TestUser,
} from "./helpers";
import {
  call,
  cookieMap,
  installProviderStubs,
  ORIGIN,
  providerState,
  resetProviderState,
  signIn,
  startLogin,
} from "./oauthStubs";

const DAY = 86_400_000;
const DISCORD_EPOCH = 1420070400000;
const db = () => env.DB;

/** A Discord snowflake created `days` ago (unique low bits). */
let snowSeq = 0;
function snowflake(days: number, now = Date.now()): string {
  const ms = BigInt(now - days * DAY - DISCORD_EPOCH);
  return ((ms << 22n) | BigInt(++snowSeq & 0x3fffff)).toString();
}

let netSeq = 0;
/** An IP in a /24 no other test uses. */
function uniqueIp(): string {
  netSeq++;
  return `172.${16 + ((netSeq >> 8) & 15)}.${netSeq & 255}.7`;
}

async function row(userId: string) {
  return db()
    .prepare(`SELECT * FROM account_verification WHERE user_id = ?`)
    .bind(userId)
    .first<AccountVerificationRow>();
}

async function status(userId: string) {
  return (await row(userId))?.status ?? "none";
}

async function addDiscord(u: TestUser, ageDays = 60): Promise<string> {
  const id = snowflake(ageDays);
  await db()
    .prepare(
      `INSERT INTO identities (provider, provider_user_id, user_id, display_name, discriminator, linked_at)
       VALUES ('discord', ?, ?, 'd', '0', ?)`,
    )
    .bind(id, u.id, Date.now())
    .run();
  return id;
}

async function setEmailVerified(u: TestUser, v: 0 | 1 | null) {
  await db()
    .prepare(
      `INSERT INTO account_verification (user_id, email_verified) VALUES (?1, ?2)
       ON CONFLICT (user_id) DO UPDATE SET email_verified = ?2`,
    )
    .bind(u.id, v)
    .run();
}

let gameSeq = 0;
/**
 * `n` games for the user, each on its own UTC day (so the per-day cap does
 * not bite); applied = 1 and public unless said otherwise.
 */
async function addGames(
  u: TestUser,
  n: number,
  applied = 1,
  opts: { private?: boolean; day?: number } = {},
) {
  const stmts: D1PreparedStatement[] = [];
  for (let i = 0; i < n; i++) {
    const gid = `vg${++gameSeq}x${Math.floor(Math.random() * 1e6)}`;
    const started = opts.day ?? Date.now() - (gameSeq % 5000) * DAY;
    stmts.push(
      db()
        .prepare(
          `INSERT INTO games (game_id, bucket, private, started_at, human_count, stats_agreed, git_commit, applied, ingested_at)
           VALUES (?, 'ffa', ?, ?, 2, 1, 'DEV', ?, ?)`,
        )
        .bind(gid, opts.private ? 1 : 0, started, applied, Date.now()),
      db()
        .prepare(
          `INSERT INTO game_players (game_id, client_id, user_id, username, won)
           VALUES (?, 'c1', ?, 'x', 0)`,
        )
        .bind(gid, u.id),
    );
  }
  if (stmts.length > 0) await db().batch(stmts);
}

/** An account that passes checks 1, 2, 3 and 5. */
async function candidate(opts: { games?: number; ageDays?: number } = {}) {
  const u = await createUser();
  await addDiscord(u, opts.ageDays ?? 60);
  await setEmailVerified(u, 1);
  await addGames(u, opts.games ?? GAMES_REQUIRED);
  return u;
}

async function signal(
  u: TestUser,
  s: { ip?: string; dev?: string },
  at = Date.now(),
) {
  await db().batch(
    recordSignalsStatements(
      db(),
      u.id,
      { ipGroup: s.ip ?? null, deviceHash: s.dev ?? null },
      at,
    ),
  );
}

const evaluate = (u: TestUser, now = Date.now()) =>
  evaluateVerification(db(), u.id, now);

function adminCall(
  path: string,
  init: { method?: string; body?: unknown; token?: string } = {},
) {
  const headers: Record<string, string> = {
    authorization: `Bearer ${init.token ?? env.ADMIN_API_KEY}`,
  };
  if (init.body !== undefined) headers["content-type"] = "application/json";
  return call(path, {
    method: init.method ?? "GET",
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

beforeEach(() => {
  installProviderStubs();
  resetProviderState();
});

// --- 1. Discord account age ---------------------------------------------------------

describe("check 1: Discord account age", () => {
  it("reads the creation time from the snowflake", () => {
    // Discord's documented example id.
    expect(discordCreatedAt("175928847299117063")).toBe(1462015105796);
    expect(discordCreatedAt("not-a-snowflake")).toBeNull();
    expect(discordAgeDays(null, Date.now())).toBeNull();
    const now = Date.now();
    expect(discordAgeDays(snowflake(29, now), now)).toBe(29);
    expect(discordAgeDays(snowflake(31, now), now)).toBe(31);
  });

  it("29 days fails, 31 days passes", async () => {
    const young = await candidate({ ageDays: 29 });
    const old = await candidate({ ageDays: 31 });
    expect((await evaluate(young))?.status).toBe("none");
    expect((await evaluate(old))?.status).toBe("verified");
    expect((await row(old.id))?.source).toBe("auto");
  });

  it("a Google-only account (no Discord) never auto-verifies", async () => {
    const u = await createUser();
    await setEmailVerified(u, 1);
    await addGames(u, GAMES_REQUIRED);
    expect((await evaluate(u))?.status).toBe("none");
  });
});

// --- 2. Email verified, never stored ------------------------------------------------

describe("check 2: Discord email verified", () => {
  afterEach(() => vi.restoreAllMocks());

  it("asks for `identify email`", async () => {
    expect(DISCORD_SCOPE).toBe("identify email");
    const s = await startLogin("discord", { redirectUri: `${ORIGIN}/` });
    expect(s.location.searchParams.get("scope")).toBe("identify email");
  });

  it("keeps only the verified flag: the address never reaches D1 or the logs", async () => {
    const secret = `secret-${crypto.randomUUID()}@example.com`;
    const logged: string[] = [];
    for (const k of ["log", "warn", "error", "info", "debug"] as const) {
      vi.spyOn(console, k).mockImplementation((...args: unknown[]) => {
        logged.push(args.map((a) => String(a)).join(" "));
      });
    }
    const id = snowflake(90);
    providerState.discordUser = {
      id,
      username: "mailer",
      verified: true,
      email: secret,
    };
    const { session } = await signIn("discord", { ip: uniqueIp() });
    expect(session).not.toBe("");
    const ident = await db()
      .prepare(
        `SELECT user_id, email FROM identities WHERE provider = 'discord' AND provider_user_id = ?`,
      )
      .bind(id)
      .first<{ user_id: string; email: string | null }>();
    expect(ident?.email).toBeNull();
    expect((await row(ident!.user_id))?.email_verified).toBe(1);

    // Scan every table for the address (and its local part).
    const tables = await db()
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'`,
      )
      .all<{ name: string }>();
    for (const t of tables.results) {
      const rows = await db().prepare(`SELECT * FROM "${t.name}"`).all();
      const dump = JSON.stringify(rows.results);
      expect(dump, t.name).not.toContain(secret);
      expect(dump, t.name).not.toContain(secret.split("@")[0]);
    }
    expect(logged.join("\n")).not.toContain(secret);
  });

  it("an unverified Discord email stores 0, and a later sign-in updates it", async () => {
    const id = snowflake(90);
    providerState.discordUser = { id, username: "u", verified: false };
    await signIn("discord", { ip: uniqueIp() });
    const uid = (await db()
      .prepare(
        `SELECT user_id FROM identities WHERE provider = 'discord' AND provider_user_id = ?`,
      )
      .bind(id)
      .first<{ user_id: string }>())!.user_id;
    expect((await row(uid))?.email_verified).toBe(0);
    providerState.discordUser = { id, username: "u", verified: true };
    await signIn("discord", { ip: uniqueIp() });
    expect((await row(uid))?.email_verified).toBe(1);
  });

  it("no email flag yet (null) fails; 0 fails", async () => {
    const a = await createUser();
    await addDiscord(a);
    await addGames(a, GAMES_REQUIRED);
    expect((await evaluate(a))?.status).toBe("none");
    expect((await row(a.id))?.email_verified).toBeNull();
    await setEmailVerified(a, 0);
    expect((await evaluate(a))?.status).toBe("none");
    await setEmailVerified(a, 1);
    expect((await evaluate(a))?.status).toBe("verified");
  });
});

// --- 3. Credited games ---------------------------------------------------------------

describe("check 3: credited games", () => {
  it(`${GAMES_REQUIRED - 1} applied games stay a Member, the ${GAMES_REQUIRED}th verifies`, async () => {
    const u = await candidate({ games: GAMES_REQUIRED - 1 });
    expect((await evaluate(u))?.status).toBe("none");
    expect((await row(u.id))?.games).toBe(GAMES_REQUIRED - 1);
    await addGames(u, 1);
    expect((await evaluate(u))?.status).toBe("verified");
  });

  it("games that were not applied (singleplayer, same network, ...) do not count", async () => {
    const u = await candidate({ games: 0 });
    await addGames(u, 20, 0);
    expect((await evaluate(u))?.status).toBe("none");
    expect((await row(u.id))?.games).toBe(0);
  });

  it("the count is capped at the requirement", async () => {
    const u = await candidate({ games: 0, ageDays: 5 });
    await addGames(u, 14);
    await evaluate(u);
    expect((await row(u.id))?.games).toBe(GAMES_REQUIRED);
  });
});

// --- 4. Alt links --------------------------------------------------------------------

describe("check 4: not linked to another account", () => {
  it("same device: the first verifies, the second goes to review", async () => {
    const dev = await deviceHash(env, crypto.randomUUID());
    const a = await candidate();
    const b = await candidate();
    await signal(a, { dev });
    await signal(b, { dev });
    expect((await evaluate(a))?.status).toBe("verified");
    const rb = await evaluate(b);
    expect(rb?.status).toBe("needs_review");
    expect(rb?.review_since).not.toBeNull();
    // The verified one is never downgraded.
    expect(await status(a.id)).toBe("verified");
  });

  it("same uncrowded ip group links two accounts", async () => {
    const grp = await ipGroup(env, uniqueIp());
    const a = await candidate();
    const b = await candidate();
    await signal(a, { ip: grp });
    await signal(b, { ip: grp });
    expect((await evaluate(a))?.status).toBe("verified");
    expect((await evaluate(b))?.status).toBe("needs_review");
  });

  it(`an ip group with more than ${CROWDED_GROUP_ACCOUNTS} Verified accounts is a shared network: no link`, async () => {
    const grp = await ipGroup(env, uniqueIp());
    for (let i = 0; i <= CROWDED_GROUP_ACCOUNTS; i++) {
      const o = await createUser();
      await signal(o, { ip: grp });
      await seedVerified(db(), o.id);
    }
    const a = await candidate();
    const b = await candidate();
    await signal(a, { ip: grp });
    await signal(b, { ip: grp });
    expect((await evaluate(a))?.status).toBe("verified");
    expect((await evaluate(b))?.status).toBe("verified");
  });

  it("throwaway, unverified or Google-only accounts never make a network crowded", async () => {
    const grp = await ipGroup(env, uniqueIp());
    // A farmer signs 2x the threshold of throwaways in from home...
    for (let i = 0; i < 2 * CROWDED_GROUP_ACCOUNTS + 2; i++) {
      await signal(await createUser(), { ip: grp });
    }
    // ...the ip signal still links the main and the alt.
    const main = await candidate();
    const alt = await candidate();
    await signal(main, { ip: grp });
    await signal(alt, { ip: grp });
    expect((await evaluate(main))?.status).toBe("verified");
    const r = await evaluate(alt);
    expect(r?.status).toBe("needs_review");
    expect(r?.review_reason).toBe("network");
  });

  it("a crowded group does not hide a device link", async () => {
    const grp = await ipGroup(env, uniqueIp());
    const dev = await deviceHash(env, crypto.randomUUID());
    const others = await Promise.all(
      Array.from({ length: CROWDED_GROUP_ACCOUNTS + 1 }, () => createUser()),
    );
    for (const o of others) await signal(o, { ip: grp });
    const a = await candidate();
    const b = await candidate();
    await signal(a, { ip: grp, dev });
    await signal(b, { ip: grp, dev });
    expect((await evaluate(a))?.status).toBe("verified");
    expect((await evaluate(b))?.status).toBe("needs_review");
  });

  it("signals older than the 30-day window do not link", async () => {
    const dev = await deviceHash(env, crypto.randomUUID());
    const a = await candidate();
    const b = await candidate();
    await signal(a, { dev }, Date.now() - SIGNAL_WINDOW_MS - DAY);
    await seedVerified(db(), a.id);
    await signal(b, { dev });
    expect((await evaluate(b))?.status).toBe("verified");
  });

  it("a link to a banned or flagged account goes to review (ban evasion)", async () => {
    for (const role of ["banned", "flagged"] as const) {
      const dev = await deviceHash(env, crypto.randomUUID());
      const bad = await createUser({ role });
      const b = await candidate();
      await signal(bad, { dev });
      await signal(b, { dev });
      expect((await evaluate(b))?.status, role).toBe("needs_review");
    }
  });

  it("a link to an account still in 'none' does not block", async () => {
    const dev = await deviceHash(env, crypto.randomUUID());
    const member = await createUser();
    const b = await candidate();
    await signal(member, { dev });
    await signal(b, { dev });
    expect((await evaluate(b))?.status).toBe("verified");
    // ...but now that member is blocked when it qualifies.
    await addDiscord(member);
    await setEmailVerified(member, 1);
    await addGames(member, GAMES_REQUIRED);
    expect((await evaluate(member))?.status).toBe("needs_review");
  });

  it("a deleted linked account stops blocking", async () => {
    const dev = await deviceHash(env, crypto.randomUUID());
    const a = await candidate();
    await signal(a, { dev });
    await seedVerified(db(), a.id);
    await db()
      .prepare(`UPDATE users SET deleted_at = ? WHERE id = ?`)
      .bind(Date.now(), a.id)
      .run();
    const b = await candidate();
    await signal(b, { dev });
    expect((await evaluate(b))?.status).toBe("verified");
  });

  it("two linked accounts racing: at most one verifies", async () => {
    for (let round = 0; round < 5; round++) {
      const dev = await deviceHash(env, crypto.randomUUID());
      const pair = [await candidate(), await candidate()];
      for (const u of pair) await signal(u, { dev });
      await Promise.all(pair.map((u) => evaluate(u)));
      const statuses = await Promise.all(pair.map((u) => status(u.id)));
      expect(statuses.filter((s) => s === "verified")).toHaveLength(1);
      expect(statuses.filter((s) => s === "needs_review")).toHaveLength(1);
    }
  });

  it("the device cookie links two Discord accounts signed in from one browser", async () => {
    const start = await startLogin("discord", { redirectUri: `${ORIGIN}/` });
    const did = cookieMap(start.res).fl_did.value;
    const cookies = [`fl_did=${did}`];
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      const sf = snowflake(90);
      providerState.discordUser = {
        id: sf,
        username: `fam${i}`,
        verified: true,
      };
      await signIn("discord", { ip: uniqueIp(), cookies });
      ids.push(
        (await db()
          .prepare(
            `SELECT user_id FROM identities WHERE provider = 'discord' AND provider_user_id = ?`,
          )
          .bind(sf)
          .first<{ user_id: string }>())!.user_id,
      );
    }
    const stored = await db()
      .prepare(
        `SELECT user_id, hash FROM account_signals WHERE kind = 'dev' AND user_id IN (?, ?)`,
      )
      .bind(ids[0], ids[1])
      .all<{ user_id: string; hash: string }>();
    expect(stored.results).toHaveLength(2);
    expect(stored.results[0].hash).toBe(await deviceHash(env, did));
    expect(stored.results[0].hash).not.toContain(did);
    for (const id of ids) {
      await addGames({ id } as TestUser, GAMES_REQUIRED);
    }
    const s0 = await evaluateVerification(db(), ids[0], Date.now());
    const s1 = await evaluateVerification(db(), ids[1], Date.now());
    expect([s0?.status, s1?.status]).toEqual(["verified", "needs_review"]);
  });
});

// --- 5. Good standing -------------------------------------------------------------------

describe("check 5: good standing", () => {
  it("banned and flagged accounts never auto-verify", async () => {
    for (const role of ["banned", "flagged"] as const) {
      const u = await candidate();
      await db()
        .prepare(`UPDATE users SET role = ? WHERE id = ?`)
        .bind(role, u.id)
        .run();
      expect((await evaluate(u))?.status).toBe("none");
    }
  });
});

// --- Sticky statuses and admin ------------------------------------------------------

describe("sticky statuses", () => {
  it("verified, needs_review and revoked are not re-evaluated (no write)", async () => {
    const u = await candidate();
    await evaluate(u);
    const before = await row(u.id);
    await evaluate(u, Date.now() + 5 * DAY);
    expect(await row(u.id)).toEqual(before);
    for (const s of ["needs_review", "revoked"] as const) {
      await db()
        .prepare(`UPDATE account_verification SET status = ? WHERE user_id = ?`)
        .bind(s, u.id)
        .run();
      expect((await evaluate(u))?.status).toBe(s);
    }
  });
});

describe("admin verification routes", () => {
  it("need admin: 401 without a token, 403 for a plain user", async () => {
    const u = await createUser();
    const plain = await tokenFor(u);
    for (const [path, method] of [
      ["/papi/admin/verification/review", "GET"],
      [`/papi/admin/verification/${u.publicId}`, "GET"],
      ["/papi/admin/verification/verify", "POST"],
      ["/papi/admin/verification/revoke", "POST"],
      ["/papi/admin/verification/restore", "POST"],
    ] as const) {
      const anon = await call(path, { method });
      expect(anon.status, path).toBe(401);
      const res = await call(path, {
        method,
        headers: { ...authHeaders(plain), "content-type": "application/json" },
        body:
          method === "POST"
            ? JSON.stringify({ publicId: u.publicId, reason: "x" })
            : undefined,
      });
      expect(res.status, path).toBe(403);
    }
    // An admin account's JWT works too.
    const admin = await createUser({ role: "admin" });
    const ok = await adminCall(`/papi/admin/verification/${u.publicId}`, {
      token: await tokenFor(admin),
    });
    expect(ok.status).toBe(200);
  });

  it("lists the review queue with linked accounts, and never a hash, email or IP", async () => {
    const ip = uniqueIp();
    const grp = await ipGroup(env, ip);
    const did = crypto.randomUUID();
    const dev = await deviceHash(env, did);
    const a = await candidate();
    const b = await candidate();
    await signal(a, { dev, ip: grp });
    await signal(b, { dev, ip: grp });
    await evaluate(a);
    await evaluate(b);

    const res = await adminCall("/papi/admin/verification/review");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const text = await res.text();
    for (const secret of [grp, dev, did, ip, a.id, b.id]) {
      expect(text).not.toContain(secret);
    }
    const body = JSON.parse(text) as {
      items: Array<{
        publicId: string;
        status: string;
        linked: Array<{ publicId: string; status: string; kinds: string[] }>;
      }>;
      next: string | null;
    };
    const item = body.items.find((i) => i.publicId === b.publicId)!;
    expect(item.status).toBe("needs_review");
    expect(item.linked).toEqual([
      expect.objectContaining({
        publicId: a.publicId,
        status: "verified",
        kinds: ["device", "network"],
      }),
    ]);
    expect(body.items.map((i) => i.publicId)).not.toContain(a.publicId);

    const one = await adminCall(`/papi/admin/verification/${a.publicId}`);
    const oneBody = (await one.json()) as { status: string; linked: unknown[] };
    expect(oneBody.status).toBe("verified");
    expect(oneBody.linked).toHaveLength(1);
    expect((await adminCall("/papi/admin/verification/nobody00")).status).toBe(
      404,
    );
  });

  it("verify from review; revoke needs a reason and is sticky; restore re-evaluates", async () => {
    const dev = await deviceHash(env, crypto.randomUUID());
    const a = await candidate();
    const b = await candidate();
    await signal(a, { dev });
    await signal(b, { dev });
    await evaluate(a);
    await evaluate(b);
    expect(await status(b.id)).toBe("needs_review");

    const v = await adminCall("/papi/admin/verification/verify", {
      method: "POST",
      body: { publicId: b.publicId, reason: "siblings, separate players" },
    });
    expect(v.status).toBe(200);
    const rb = await row(b.id);
    expect(rb).toMatchObject({
      status: "verified",
      source: "admin",
      decided_by: "api_key",
      reason: "siblings, separate players",
      review_since: null,
    });

    for (const body of [
      { publicId: a.publicId },
      { publicId: a.publicId, reason: "  " },
    ]) {
      const bad = await adminCall("/papi/admin/verification/revoke", {
        method: "POST",
        body,
      });
      expect(bad.status).toBe(400);
    }
    const r = await adminCall("/papi/admin/verification/revoke", {
      method: "POST",
      body: { publicId: a.publicId, reason: "alt farm" },
    });
    expect(r.status).toBe(200);
    expect(await status(a.id)).toBe("revoked");
    // Revoked never auto-reverifies (login, refresh, ingest).
    await evaluate(a, Date.now() + DAY);
    await evaluateAfterGame(db(), [a.id], Date.now());
    expect(await status(a.id)).toBe("revoked");
    const me = (await (
      await call("/papi/users/@me", { headers: authHeaders(await tokenFor(a)) })
    ).json()) as {
      player: {
        trustTier: string;
        verification: { checks: { goodStanding: boolean } };
      };
    };
    expect(me.player.trustTier).toBe("untrusted");
    expect(me.player.verification.checks.goodStanding).toBe(false);

    // Restore: back to the automatic checks. b (admin-verified, linked)
    // still blocks, so a goes to review rather than straight to verified.
    const back = await adminCall("/papi/admin/verification/restore", {
      method: "POST",
      body: { publicId: a.publicId },
    });
    expect(back.status).toBe(200);
    expect(await status(a.id)).toBe("needs_review");

    // Without a link, restore verifies right away.
    const c = await candidate();
    await adminCall("/papi/admin/verification/revoke", {
      method: "POST",
      body: { publicId: c.publicId, reason: "mistake" },
    });
    await adminCall("/papi/admin/verification/restore", {
      method: "POST",
      body: { publicId: c.publicId },
    });
    expect(await status(c.id)).toBe("verified");
    // Admin decisions mark the boards dirty.
    const dirty = await db()
      .prepare(`SELECT at FROM board_cache WHERE key = 'boards:dirty'`)
      .first<{ at: number }>();
    expect(dirty?.at).toBeGreaterThan(Date.now() - 60_000);
  });
});

// --- Triggers ---------------------------------------------------------------------------

describe("triggers", () => {
  it("the Discord callback evaluates (and verifies a ready account)", async () => {
    const sf = snowflake(120);
    providerState.discordUser = { id: sf, username: "vet", verified: true };
    await signIn("discord", { ip: uniqueIp() });
    const uid = (await db()
      .prepare(
        `SELECT user_id FROM identities WHERE provider = 'discord' AND provider_user_id = ?`,
      )
      .bind(sf)
      .first<{ user_id: string }>())!.user_id;
    expect(await status(uid)).toBe("none");
    await addGames({ id: uid } as TestUser, GAMES_REQUIRED);
    await signIn("discord", { ip: uniqueIp() });
    expect(await status(uid)).toBe("verified");
  });

  it("refresh re-evaluates at most every 10 minutes per isolate, writes nothing when nothing changed, and sets the device cookie", async () => {
    resetRefreshThrottle();
    const sf = snowflake(120);
    providerState.discordUser = { id: sf, username: "fresh", verified: true };
    const ip = uniqueIp();
    const { session } = await signIn("discord", { ip });
    const uid = (await db()
      .prepare(
        `SELECT user_id FROM identities WHERE provider = 'discord' AND provider_user_id = ?`,
      )
      .bind(sf)
      .first<{ user_id: string }>())!.user_id;
    await addGames({ id: uid } as TestUser, GAMES_REQUIRED - 1);

    let rt = session;
    const refresh = async () => {
      const res = await call("/papi/auth/refresh", {
        method: "POST",
        ip,
        headers: { origin: ORIGIN, cookie: `fl_rt=${rt}` },
      });
      const next = cookieMap(res).fl_rt?.value;
      if (next) rt = next;
      return res;
    };
    const r1 = await refresh();
    expect(r1.status).toBe(200);
    const did = cookieMap(r1).fl_did;
    expect(did.attrs).toEqual(
      expect.arrayContaining([
        "HttpOnly",
        "SameSite=Lax",
        "Path=/papi/auth",
        `Max-Age=${400 * 86400}`,
      ]),
    );
    // Evaluated: 9 games stored, still a Member.
    const after1 = await row(uid);
    expect(after1).toMatchObject({ status: "none", games: GAMES_REQUIRED - 1 });
    // The 10th game lands, but this isolate evaluated moments ago: throttled.
    await addGames({ id: uid } as TestUser, 1);
    expect((await refresh()).status).toBe(200);
    expect(await status(uid)).toBe("none");
    // Due again: verifies.
    resetRefreshThrottle();
    expect((await refresh()).status).toBe(200);
    expect(await status(uid)).toBe("verified");
  });

  it("a due refresh that changes nothing writes no verification row", async () => {
    resetRefreshThrottle();
    const sf = snowflake(5); // too young: can never pass yet
    providerState.discordUser = { id: sf, username: "young", verified: true };
    const ip = uniqueIp();
    const { session } = await signIn("discord", { ip });
    const uid = (await db()
      .prepare(
        `SELECT user_id FROM identities WHERE provider = 'discord' AND provider_user_id = ?`,
      )
      .bind(sf)
      .first<{ user_id: string }>())!.user_id;
    const before = await row(uid);
    const res = await call("/papi/auth/refresh", {
      method: "POST",
      ip,
      headers: { origin: ORIGIN, cookie: `fl_rt=${session}` },
    });
    expect(res.status).toBe(200);
    expect(await row(uid)).toEqual(before);
  });

  it("the device cookie is HttpOnly, Secure outside plain-http dev, SameSite=Lax, long-lived", async () => {
    const s = await startLogin("discord", { redirectUri: `${ORIGIN}/` });
    const c = cookieMap(s.res).fl_did;
    expect(c.value).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(c.attrs).toEqual(
      expect.arrayContaining([
        "HttpOnly",
        "SameSite=Lax",
        "Path=/papi/auth",
        `Max-Age=${400 * 86400}`,
      ]),
    );
    // Secure everywhere but plain-http dev.
    const prod = deviceId(
      { GAME_ENV: "prod", PUBLIC_ORIGIN: "https://frontliner.example" },
      new Request("https://frontliner.example/papi/auth/refresh"),
    );
    expect(prod.setCookie).toContain("; Secure;");
    expect(prod.setCookie).toContain("HttpOnly");
    // A valid cookie is kept; a malformed one is replaced.
    const again = await startLogin("discord", {
      redirectUri: `${ORIGIN}/`,
      cookies: [`fl_did=${c.value}`],
    });
    expect(cookieMap(again.res).fl_did).toBeUndefined();
    const bad = await startLogin("discord", {
      redirectUri: `${ORIGIN}/`,
      cookies: ["fl_did=short"],
    });
    expect(cookieMap(bad.res).fl_did.value).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it("ingest evaluates the credited accounts only", async () => {
    const ready = await candidate({ games: GAMES_REQUIRED - 1 });
    const other = await candidate({ games: GAMES_REQUIRED - 1 });
    const guest = await candidate({ games: GAMES_REQUIRED - 1 });
    const { res } = await ingest({
      players: [
        { user: ready },
        { user: other },
        { user: guest, unauthed: true },
      ],
      winner: 0,
    });
    expect(res.status).toBe("stored");
    expect(await status(ready.id)).toBe("verified");
    expect(await status(other.id)).toBe("verified");
    // Not credited (unauthenticated client): never evaluated.
    expect(await row(guest.id)).toMatchObject({
      status: "none",
      evaluated_at: null,
    });
  });

  it("an ineligible game (singleplayer) neither counts nor evaluates", async () => {
    const u = await candidate({ games: GAMES_REQUIRED - 1 });
    const v = await candidate({ games: GAMES_REQUIRED - 1 });
    await ingest({
      gameType: GameType.Singleplayer,
      players: [{ user: u }, { user: v }],
      winner: 0,
    });
    expect(await status(u.id)).toBe("none");
    await evaluate(u);
    expect(await status(u.id)).toBe("none");
  });

  it("a verifier verdict that credits a ranked game evaluates too", async () => {
    const a = await candidate({ games: GAMES_REQUIRED - 1 });
    const b = await candidate({ games: GAMES_REQUIRED - 1 });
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
    // Pending: not credited yet.
    expect(await status(a.id)).toBe("none");
    const v = await applyVerdict(
      db(),
      built.record.info.gameID,
      ["player", built.clientIds[0]],
      "d".repeat(64),
    );
    expect(v.status).toBe("verified");
    expect(await status(a.id)).toBe("verified");
    expect(await status(b.id)).toBe("verified");
  });

  it("an already-verified account costs no write after a game", async () => {
    const u = await candidate();
    await evaluate(u);
    const before = await row(u.id);
    await evaluateAfterGame(db(), [u.id], Date.now() + DAY);
    expect(await row(u.id)).toEqual(before);
  });
});

// --- Gates (unit) and delete, cron ------------------------------------------------------

describe("account delete", () => {
  it("a revoked account keeps its signals and row (until the cron prunes them) and leaves a Discord block", async () => {
    const u = await candidate();
    const sf = (await db()
      .prepare(`SELECT provider_user_id FROM identities WHERE user_id = ?`)
      .bind(u.id)
      .first<{ provider_user_id: string }>())!.provider_user_id;
    await signal(u, { dev: await deviceHash(env, crypto.randomUUID()) });
    await evaluate(u);
    await adminCall("/papi/admin/verification/revoke", {
      method: "POST",
      body: { publicId: u.publicId, reason: "cheating" },
    });
    const del = await call("/papi/users/@me", {
      method: "DELETE",
      headers: authHeaders(await tokenFor(u)),
    });
    expect(del.status).toBe(204);
    for (const t of ["account_signals", "account_verification"]) {
      const n = await db()
        .prepare(`SELECT count(*) AS n FROM ${t} WHERE user_id = ?`)
        .bind(u.id)
        .first<{ n: number }>();
      expect(n?.n, t).toBe(1);
    }
    const block = await db()
      .prepare(
        `SELECT discord_hash, reason FROM verification_blocks WHERE discord_hash = ?`,
      )
      .bind(await discordBlockHash(env, sf))
      .first<{ discord_hash: string; reason: string }>();
    expect(block).not.toBeNull();
    expect(block!.discord_hash).not.toContain(sf);
    expect(block!.reason).toBe("revoked");

    // Re-created with the same Discord account: straight to review.
    providerState.discordUser = { id: sf, username: "again", verified: true };
    await signIn("discord", { ip: uniqueIp() });
    const fresh = (await db()
      .prepare(
        `SELECT user_id FROM identities WHERE provider = 'discord' AND provider_user_id = ?`,
      )
      .bind(sf)
      .first<{ user_id: string }>())!.user_id;
    expect(fresh).not.toBe(u.id);
    expect(await status(fresh)).toBe("needs_review");
    expect((await row(fresh))?.review_reason).toBe("discord_block");

    // Once the signals age out, the cron drops the kept row as well.
    await cleanup(db(), Date.now() + SIGNAL_RETENTION_MS + DAY);
    for (const t of ["account_signals", "account_verification"]) {
      const n = await db()
        .prepare(`SELECT count(*) AS n FROM ${t} WHERE user_id = ?`)
        .bind(u.id)
        .first<{ n: number }>();
      expect(n?.n, t).toBe(0);
    }
  });

  it("a plain account leaves no block and drops its signals and row", async () => {
    const u = await candidate();
    const sf = (await db()
      .prepare(`SELECT provider_user_id FROM identities WHERE user_id = ?`)
      .bind(u.id)
      .first<{ provider_user_id: string }>())!.provider_user_id;
    await evaluate(u);
    await call("/papi/users/@me", {
      method: "DELETE",
      headers: authHeaders(await tokenFor(u)),
    });
    const block = await db()
      .prepare(`SELECT 1 FROM verification_blocks WHERE discord_hash = ?`)
      .bind(await discordBlockHash(env, sf))
      .first();
    expect(block).toBeNull();
    for (const t of ["account_signals", "account_verification"]) {
      const n = await db()
        .prepare(`SELECT count(*) AS n FROM ${t} WHERE user_id = ?`)
        .bind(u.id)
        .first<{ n: number }>();
      expect(n?.n, t).toBe(0);
    }
  });
});

describe("cron", () => {
  it("prunes signals older than 90 days", async () => {
    const u = await createUser();
    const now = Date.now();
    await signal(u, { dev: "old" }, now - SIGNAL_RETENTION_MS - DAY);
    await signal(u, { dev: "new" }, now - DAY);
    await cleanup(db(), now);
    const left = await db()
      .prepare(`SELECT hash FROM account_signals WHERE user_id = ?`)
      .bind(u.id)
      .all<{ hash: string }>();
    expect(left.results.map((r) => r.hash)).toEqual(["new"]);
  });

  it("a repeat signal within a day changes no row", async () => {
    const u = await createUser();
    const now = Date.now();
    await signal(u, { dev: "same" }, now);
    const res = await db().batch(
      recordSignalsStatements(
        db(),
        u.id,
        { ipGroup: null, deviceHash: "same" },
        now + 1000,
      ),
    );
    expect(res[0].meta.changes).toBe(0);
    const later = await db().batch(
      recordSignalsStatements(
        db(),
        u.id,
        { ipGroup: null, deviceHash: "same" },
        now + 2 * DAY,
      ),
    );
    expect(later[0].meta.changes).toBe(1);
  });
});

// --- Hardening (audit findings) ------------------------------------------------------

async function verifiedAt(u: TestUser, at: number) {
  await db()
    .prepare(
      `UPDATE account_verification SET verified_at = ?, evaluated_at = ? WHERE user_id = ?`,
    )
    .bind(at, at, u.id)
    .run();
}

async function dirtyAt(): Promise<number | null> {
  return (
    (
      await db()
        .prepare(`SELECT at FROM board_cache WHERE key = 'boards:dirty'`)
        .first<{ at: number }>()
    )?.at ?? null
  );
}

describe("verified accounts are re-checked when a link shows up later", () => {
  it("an alt verified from a clean setup, then seen with the main's device, goes to review", async () => {
    const main = await candidate();
    await signal(main, { dev: await deviceHash(env, crypto.randomUUID()) });
    expect((await evaluate(main))?.status).toBe("verified");
    await verifiedAt(main, Date.now() - DAY);
    const alt = await candidate();
    await signal(alt, { dev: await deviceHash(env, crypto.randomUUID()) });
    expect((await evaluate(alt))?.status).toBe("verified");

    // The alt is now played from the main's browser.
    const mainDev = (await db()
      .prepare(
        `SELECT hash FROM account_signals WHERE user_id = ? AND kind = 'dev'`,
      )
      .bind(main.id)
      .first<{ hash: string }>())!.hash;
    await signal(alt, { dev: mainDev });
    const now = Date.now();
    expect(await recheckLinks(db(), [alt.id], now)).toBe(1);
    expect(await row(alt.id)).toMatchObject({
      status: "needs_review",
      review_reason: "linked_later",
    });
    // The older account stays, and the boards drop the alt.
    expect(await status(main.id)).toBe("verified");
    expect(await dirtyAt()).toBe(now);
  });

  it("the re-check runs from the older account's side too", async () => {
    const grp = await ipGroup(env, uniqueIp());
    const main = await candidate();
    expect((await evaluate(main))?.status).toBe("verified");
    await verifiedAt(main, Date.now() - 2 * DAY);
    const alt = await candidate();
    expect((await evaluate(alt))?.status).toBe("verified");
    await signal(alt, { ip: grp });
    await signal(main, { ip: grp });
    await recheckLinks(db(), [main.id], Date.now());
    expect(await status(alt.id)).toBe("needs_review");
    expect(await status(main.id)).toBe("verified");
  });

  it("an admin-verified account is left alone", async () => {
    const dev = await deviceHash(env, crypto.randomUUID());
    const a = await candidate();
    await evaluate(a);
    await verifiedAt(a, Date.now() - DAY);
    const b = await createUser();
    await seedVerified(db(), b.id);
    await signal(a, { dev });
    await signal(b, { dev });
    expect(await recheckLinks(db(), [b.id], Date.now())).toBe(0);
    expect(await status(b.id)).toBe("verified");
  });

  it("a refresh that brings a new signal runs the re-check", async () => {
    resetRefreshThrottle();
    const ip = uniqueIp();
    const grp = await ipGroup(env, ip);
    const main = await candidate();
    await signal(main, { ip: grp });
    await evaluate(main);
    await verifiedAt(main, Date.now() - DAY);

    const sf = snowflake(200);
    providerState.discordUser = { id: sf, username: "alt", verified: true };
    const { session } = await signIn("discord", { ip: uniqueIp() });
    const alt = (await db()
      .prepare(
        `SELECT user_id FROM identities WHERE provider = 'discord' AND provider_user_id = ?`,
      )
      .bind(sf)
      .first<{ user_id: string }>())!.user_id;
    await addGames({ id: alt } as TestUser, GAMES_REQUIRED);
    expect((await evaluateVerification(db(), alt, Date.now()))?.status).toBe(
      "verified",
    );
    // Same session, now from the main's home network.
    const res = await call("/papi/auth/refresh", {
      method: "POST",
      ip,
      headers: { origin: ORIGIN, cookie: `fl_rt=${session}` },
    });
    expect(res.status).toBe(200);
    expect(await status(alt)).toBe("needs_review");
  });

  it("game connections link too: a main and alt playing from one network", async () => {
    const grp = await ipGroup(env, uniqueIp());
    const main = await candidate();
    await evaluate(main);
    await verifiedAt(main, Date.now() - DAY);
    const alt = await candidate();
    await evaluate(alt);
    // Signed in through a VPN, but the games come from home.
    await ingest({
      players: [
        { user: main, ipGroup: grp },
        { user: alt, ipGroup: grp },
      ],
      winner: 0,
    });
    expect(
      (
        await db()
          .prepare(
            `SELECT count(*) AS n FROM account_signals WHERE kind = 'ip' AND hash = ?`,
          )
          .bind(grp)
          .first<{ n: number }>()
      )?.n,
    ).toBe(2);
    expect(await status(alt.id)).toBe("needs_review");
    expect(await status(main.id)).toBe("verified");
  });

  it("an unverified account linked only through a game connection goes to review", async () => {
    const grp = await ipGroup(env, uniqueIp());
    const main = await candidate();
    await evaluate(main);
    const alt = await candidate({ games: GAMES_REQUIRED - 1 });
    const other = await createUser();
    await ingest({
      players: [
        { user: main, ipGroup: grp },
        { user: alt, ipGroup: grp },
        { user: other },
      ],
      winner: 0,
    });
    expect(await row(alt.id)).toMatchObject({
      status: "needs_review",
      review_reason: "network",
    });
  });
});

describe("games that count", () => {
  it("private lobbies never count; matchmade games do", async () => {
    const u = await candidate({ games: 0 });
    await addGames(u, 20, 1, { private: true });
    expect((await evaluate(u))?.status).toBe("none");
    expect((await row(u.id))?.games).toBe(0);
    await db()
      .prepare(
        `UPDATE games SET matchmade = 1 WHERE game_id IN (
           SELECT game_id FROM game_players WHERE user_id = ?)`,
      )
      .bind(u.id)
      .run();
    expect((await evaluate(u))?.status).toBe("verified");
  });

  it(`at most ${GAMES_PER_DAY_COUNTED} games a UTC day count, so it takes two days or more`, async () => {
    const u = await candidate({ games: 0 });
    const day = Date.UTC(2026, 10, 1, 12);
    await addGames(u, 30, 1, { day });
    expect((await evaluate(u))?.status).toBe("none");
    expect((await row(u.id))?.games).toBe(GAMES_PER_DAY_COUNTED);
    await addGames(u, GAMES_REQUIRED - GAMES_PER_DAY_COUNTED, 1, {
      day: day + DAY,
    });
    expect((await evaluate(u))?.status).toBe("verified");
  });

  it("after a game, a large lobby costs a handful of queries", async () => {
    const users: TestUser[] = [];
    for (let i = 0; i < 30; i++) users.push(await candidate({ games: 3 }));
    const ready = await candidate({ games: GAMES_REQUIRED });
    const ids = [...users, ready].map((u) => u.id);
    const spy = vi.spyOn(env.DB, "prepare");
    try {
      await evaluateAfterGame(db(), ids, Date.now());
      // count + store counts + one full evaluation (about 6) for `ready`.
      expect(spy.mock.calls.length).toBeGreaterThan(0);
      expect(spy.mock.calls.length).toBeLessThanOrEqual(12);
    } finally {
      spy.mockRestore();
    }
    expect(await status(ready.id)).toBe("verified");
    for (const u of users) {
      expect(await row(u.id)).toMatchObject({ status: "none", games: 3 });
    }
  });
});

describe("deleting an account under review or flagged", () => {
  for (const kind of ["needs_review", "flagged"] as const) {
    it(`${kind}: leaves a Discord block and keeps the signals, so it neither comes back clean nor stops linking`, async () => {
      const dev = await deviceHash(env, crypto.randomUUID());
      const u = await candidate();
      await signal(u, { dev });
      if (kind === "needs_review") {
        const v = await candidate();
        await signal(v, { dev });
        await evaluate(v); // v verifies, u then goes to review
        expect((await evaluate(u))?.status).toBe("needs_review");
        await db()
          .prepare(
            `UPDATE account_verification SET status = 'none' WHERE user_id = ?`,
          )
          .bind(v.id)
          .run();
        await db()
          .prepare(`DELETE FROM account_signals WHERE user_id = ?`)
          .bind(v.id)
          .run();
      } else {
        await db()
          .prepare(`UPDATE users SET role = 'flagged' WHERE id = ?`)
          .bind(u.id)
          .run();
      }
      const sf = (await db()
        .prepare(`SELECT provider_user_id FROM identities WHERE user_id = ?`)
        .bind(u.id)
        .first<{ provider_user_id: string }>())!.provider_user_id;
      const del = await call("/papi/users/@me", {
        method: "DELETE",
        headers: authHeaders(await tokenFor(u)),
      });
      expect(del.status).toBe(204);
      const block = await db()
        .prepare(
          `SELECT reason FROM verification_blocks WHERE discord_hash = ?`,
        )
        .bind(await discordBlockHash(env, sf))
        .first<{ reason: string }>();
      expect(block?.reason).toBe(kind);

      // Another account on that device is still linked to the deleted one.
      const other = await candidate();
      await signal(other, { dev });
      expect((await evaluate(other))?.status).toBe("needs_review");

      // The same Discord account signs up again: review, flagged as a block.
      providerState.discordUser = { id: sf, username: "back", verified: true };
      await signIn("discord", { ip: uniqueIp() });
      const fresh = (await db()
        .prepare(
          `SELECT user_id FROM identities WHERE provider = 'discord' AND provider_user_id = ?`,
        )
        .bind(sf)
        .first<{ user_id: string }>())!.user_id;
      expect(await row(fresh)).toMatchObject({
        status: "needs_review",
        review_reason: "discord_block",
      });
    });
  }
});

describe("network risk", () => {
  it("classifies hosting and VPN networks from Cloudflare's ASN facts", () => {
    expect(isHostingNetwork(undefined)).toBeNull();
    expect(isHostingNetwork({})).toBeNull();
    expect(
      isHostingNetwork({ asn: 6939, asOrganization: "Hurricane Electric" }),
    ).toBe(true);
    expect(isHostingNetwork({ asn: 14061 })).toBe(true);
    expect(
      isHostingNetwork({ asn: 1, asOrganization: "Example VPN Ltd" }),
    ).toBe(true);
    expect(
      isHostingNetwork({ asn: 3320, asOrganization: "Deutsche Telekom AG" }),
    ).toBe(false);
  });

  it("only hosting sign-ins: review instead of auto-verify; one home sign-in clears it for good", async () => {
    const at = (cf: { asn: number; asOrganization: string }) =>
      new Request("https://x.test/", { cf } as RequestInit);
    const u = await candidate();
    await db().batch([
      networkRiskStatement(
        db(),
        u.id,
        at({ asn: 9009, asOrganization: "M247" }),
      )!,
    ]);
    expect((await row(u.id))?.network_risk).toBe(1);
    const r = await evaluate(u);
    expect(r).toMatchObject({
      status: "needs_review",
      review_reason: "network_risk",
    });

    const v = await candidate();
    await db().batch([
      networkRiskStatement(
        db(),
        v.id,
        at({ asn: 9009, asOrganization: "M247" }),
      )!,
      networkRiskStatement(
        db(),
        v.id,
        at({ asn: 3320, asOrganization: "Deutsche Telekom AG" }),
      )!,
    ]);
    const again = await db().batch([
      networkRiskStatement(
        db(),
        v.id,
        at({ asn: 9009, asOrganization: "M247" }),
      )!,
    ]);
    expect(again[0].meta.changes).toBe(0);
    expect((await row(v.id))?.network_risk).toBe(0);
    expect((await evaluate(v))?.status).toBe("verified");
    expect(
      networkRiskStatement(db(), v.id, new Request("https://x.test/")),
    ).toBeNull();
  });
});

describe("what the checklist says for each review reason", () => {
  const base = {
    status: "needs_review" as const,
    email_verified: 1 as const,
    games: 10,
  };
  const sf = snowflake(100);
  it("a Discord block is a standing problem, not a link", () => {
    const c = verificationJson(
      { ...base, review_reason: "discord_block" },
      sf,
      "user",
      Date.now(),
    ).checks;
    expect(c).toMatchObject({ notLinked: true, goodStanding: false });
  });
  it("network risk fails neither check (the status note explains it)", () => {
    const c = verificationJson(
      { ...base, review_reason: "network_risk" },
      sf,
      "user",
      Date.now(),
    ).checks;
    expect(c).toMatchObject({ notLinked: true, goodStanding: true });
  });
  it("device, network, later links and old rows are links", () => {
    for (const reason of ["device", "network", "linked_later", null] as const) {
      const c = verificationJson(
        { ...base, review_reason: reason },
        sf,
        "user",
        Date.now(),
      ).checks;
      expect(c, String(reason)).toMatchObject({
        notLinked: false,
        goodStanding: true,
      });
    }
  });
  it("the reason is never sent to the player", () => {
    const v = verificationJson(
      { ...base, review_reason: "device" },
      sf,
      "user",
      Date.now(),
    );
    expect(JSON.stringify(v)).not.toContain("device");
  });
});

describe("boards", () => {
  it("an automatic verification marks the boards dirty", async () => {
    const u = await candidate();
    const now = Date.now() + 12345;
    await evaluateVerification(db(), u.id, now);
    expect(await dirtyAt()).toBe(now);
  });

  it("the clan skill board lists only Verified, unflagged members", async () => {
    const tag = `V${Math.floor(Math.random() * 9000 + 1000)}`;
    const ok = await createUser();
    const alt = await createUser();
    const flagged = await createUser({ role: "flagged" });
    await seedVerified(db(), ok.id);
    await seedVerified(db(), flagged.id);
    const stmts: D1PreparedStatement[] = [
      db()
        .prepare(
          `INSERT INTO clans (tag, name, description, is_open, created_by, created_at) VALUES (?, 'Vclan', '', 1, ?, ?)`,
        )
        .bind(tag, ok.id, Date.now()),
    ];
    for (const [u, role] of [
      [ok, "leader"],
      [alt, "member"],
      [flagged, "member"],
    ] as const) {
      stmts.push(
        db()
          .prepare(
            `INSERT INTO clan_members (user_id, tag, role, joined_at) VALUES (?, ?, ?, ?)`,
          )
          .bind(u.id, tag, role, Date.now()),
        db()
          .prepare(
            `INSERT INTO clan_stats (tag, user_id, mode, wins, games) VALUES (?, ?, 'ffa', 5, 9)`,
          )
          .bind(tag, u.id),
      );
    }
    await db().batch(stmts);
    const boards = await buildClanSkillBoards(db());
    const clan = boards.ffa.find((c) => c.tag === tag);
    expect(clan?.members.map((m) => m.player)).toEqual([ok.publicId]);
  });
});
