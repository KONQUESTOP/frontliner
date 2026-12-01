// The one-time welcome bonus (src/core/economy/welcome.ts): paid once per
// real account at sign-in or refresh, never twice (also when requests race),
// never to a bot, and never to an account linked to one that already got it.

import { FrontlinerUserMeSchema } from "@openfront/shared/FrontlinerApiSchemas";
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { newSessionStatement } from "../src/auth/sessions";
import {
  grantWelcomeBonus,
  resetWelcomeCache,
  WELCOME_BONUS_CAPS,
} from "../src/core/economy/welcome";
import { buildUserMe } from "../src/core/userMe";
import {
  CROWDED_GROUP_ACCOUNTS,
  deviceHash,
  recordSignalsStatements,
} from "../src/core/verification";
import { cleanup } from "../src/cron";
import { ipGroup } from "../src/http";
import { authHeaders, createUser, type TestUser, tokenFor } from "./helpers";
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

const db = () => env.DB;

let netSeq = 0;
/** An IP in a /24 no other test in this file uses. */
function uniqueIp(): string {
  netSeq++;
  return `192.168.${netSeq & 255}.9`;
}

let snowSeq = 0;
/** A Discord id (a snowflake 90 days old, unique low bits). */
function snowflake(): string {
  const ms = BigInt(Date.now() - 90 * 86_400_000 - 1420070400000);
  return ((ms << 22n) | BigInt(++snowSeq & 0x3fffff)).toString();
}

async function userForDiscord(id: string): Promise<string> {
  const row = await db()
    .prepare(
      `SELECT user_id FROM identities WHERE provider = 'discord' AND provider_user_id = ?`,
    )
    .bind(id)
    .first<{ user_id: string }>();
  if (!row) throw new Error("no account for " + id);
  return row.user_id;
}

/** Signs a new (or the same) Discord account in; returns its id and session. */
async function discordSignIn(
  discordId: string,
  opts: { ip?: string; cookies?: string[] } = {},
) {
  providerState.discordUser = {
    id: discordId,
    username: "welcome" + snowSeq,
    verified: true,
  };
  const { session } = await signIn("discord", {
    ip: opts.ip ?? uniqueIp(),
    cookies: opts.cookies,
  });
  return { uid: await userForDiscord(discordId), session };
}

async function caps(userId: string): Promise<number> {
  const w = await db()
    .prepare(`SELECT caps FROM wallets WHERE user_id = ?`)
    .bind(userId)
    .first<{ caps: number }>();
  return w?.caps ?? 0;
}

async function welcomeRows(userId: string) {
  return (
    await db()
      .prepare(
        `SELECT d_caps, note FROM ledger WHERE user_id = ? AND reason = 'welcome_bonus'`,
      )
      .bind(userId)
      .all<{ d_caps: number; note: string }>()
  ).results;
}

async function expectLedgerMatchesWallet(userId: string) {
  const l = await db()
    .prepare(
      `SELECT coalesce(sum(d_caps), 0) AS caps FROM ledger WHERE user_id = ?`,
    )
    .bind(userId)
    .first<{ caps: number }>();
  expect(l?.caps).toBe(await caps(userId));
}

/** A refresh-token cookie value for an existing account. */
async function sessionFor(userId: string): Promise<string> {
  const { session, stmt } = await newSessionStatement(db(), {
    userId,
    provider: "discord",
    now: Date.now(),
    userAgent: null,
  });
  await stmt.run();
  return `${session.id}.${session.secret}`;
}

function refresh(rt: string, ip: string, cookies: string[] = []) {
  return call("/papi/auth/refresh", {
    method: "POST",
    ip,
    headers: {
      origin: ORIGIN,
      cookie: [`fl_rt=${rt}`, ...cookies].join("; "),
    },
  });
}

async function adminWelcome(publicId: string) {
  const res = await call(`/papi/admin/verification/${publicId}`, {
    headers: { authorization: `Bearer ${env.ADMIN_API_KEY}` },
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { welcomeBonus: unknown }).welcomeBonus;
}

async function publicIdOf(userId: string): Promise<string> {
  return (await db()
    .prepare(`SELECT public_id FROM users WHERE id = ?`)
    .bind(userId)
    .first<{ public_id: string }>())!.public_id;
}

/** A fresh fl_did cookie (as the login start sets it). */
async function deviceCookie(): Promise<{ did: string; cookies: string[] }> {
  const start = await startLogin("discord", { redirectUri: `${ORIGIN}/` });
  const did = cookieMap(start.res).fl_did.value;
  return { did, cookies: [`fl_did=${did}`] };
}

/** DELETE /users/@me with the account's own token (from a refresh). */
async function deleteAccount(rt: string) {
  const r = await refresh(rt, uniqueIp());
  expect(r.status).toBe(200);
  const { jwt } = (await r.json()) as { jwt: string };
  const res = await call("/papi/users/@me", {
    method: "DELETE",
    headers: { ...authHeaders(jwt), origin: ORIGIN },
  });
  expect(res.status).toBe(204);
}

beforeEach(() => {
  installProviderStubs();
  resetProviderState();
  resetWelcomeCache();
});

describe("welcome bonus", () => {
  it("is 3,000 CAPS", () => {
    expect(WELCOME_BONUS_CAPS).toBe(3000);
  });

  it("a first sign-in pays it once; later sign-ins and refreshes pay nothing", async () => {
    const sf = snowflake();
    const ip = uniqueIp();
    const { uid, session } = await discordSignIn(sf, { ip });
    expect(await caps(uid)).toBe(3000);
    expect(await welcomeRows(uid)).toEqual([{ d_caps: 3000, note: "granted" }]);
    const me = await buildUserMe(db(), uid);
    const fl = FrontlinerUserMeSchema.parse(me!.player.frontliner);
    expect(fl.welcomeBonus).toMatchObject({ caps: 3000 });
    expect(await adminWelcome(me!.player.publicId)).toMatchObject({
      status: "granted",
      caps: 3000,
    });

    resetWelcomeCache();
    await discordSignIn(sf, { ip });
    resetWelcomeCache();
    expect((await refresh(session, ip)).status).toBe(200);
    resetWelcomeCache();
    expect((await refresh(session, ip)).status).toBe(200);
    expect(await caps(uid)).toBe(3000);
    expect(await welcomeRows(uid)).toHaveLength(1);
    await expectLedgerMatchesWallet(uid);
  });

  it("an existing account is back-paid at its next refresh, on top of its balance", async () => {
    const u = await createUser({ caps: 500 });
    expect((await buildUserMe(db(), u.id))!.player.frontliner).toMatchObject({
      welcomeBonus: null,
    });
    await db()
      .prepare(
        `INSERT INTO ledger (user_id, d_caps, reason, ref, at) VALUES (?, 500, 'admin', 'seed', 0)`,
      )
      .bind(u.id)
      .run();
    const rt = await sessionFor(u.id);
    expect((await refresh(rt, uniqueIp())).status).toBe(200);
    expect(await caps(u.id)).toBe(3500);
    expect(await welcomeRows(u.id)).toEqual([
      { d_caps: 3000, note: "granted" },
    ]);
    await expectLedgerMatchesWallet(u.id);
  });

  it("racing refreshes (two tabs) and racing grants pay it once", async () => {
    const u = await createUser();
    const rt = await sessionFor(u.id);
    const ip = uniqueIp();
    const res = await Promise.all(
      Array.from({ length: 4 }, () => refresh(rt, ip)),
    );
    for (const r of res) expect(r.status).toBe(200);
    expect(await caps(u.id)).toBe(3000);
    expect(await welcomeRows(u.id)).toHaveLength(1);

    const v = await createUser();
    const out = await Promise.all(
      Array.from({ length: 6 }, () => grantWelcomeBonus(env, v.id, Date.now())),
    );
    expect(out.filter((o) => o.grantedNow)).toHaveLength(1);
    expect(await caps(v.id)).toBe(3000);
    // Once settled, a later call pays nothing (cache or not).
    resetWelcomeCache();
    expect((await grantWelcomeBonus(env, v.id, Date.now())).grantedNow).toBe(
      false,
    );
    expect(await caps(v.id)).toBe(3000);
    await expectLedgerMatchesWallet(v.id);
  });

  it("never pays a bot, a banned, flagged or deleted account", async () => {
    const bot = await createUser();
    await db()
      .prepare(`UPDATE users SET is_bot = 1 WHERE id = ?`)
      .bind(bot.id)
      .run();
    const banned = await createUser({ role: "banned" });
    const flagged = await createUser({ role: "flagged" });
    const deleted = await createUser();
    await db()
      .prepare(`UPDATE users SET deleted_at = ? WHERE id = ?`)
      .bind(Date.now(), deleted.id)
      .run();
    for (const u of [bot, banned, flagged, deleted]) {
      const out = await grantWelcomeBonus(env, u.id, Date.now());
      expect(out, u.username).toEqual({ row: null, grantedNow: false });
      expect(await caps(u.id)).toBe(0);
      expect(await welcomeRows(u.id)).toEqual([]);
    }
  });

  it("also pays one Common and one Rare crate ticket, once; a linked alt gets none", async () => {
    const tickets = (uid: string) =>
      db()
        .prepare(
          `SELECT common_tickets AS c, rare_tickets AS r FROM wallets WHERE user_id = ?`,
        )
        .bind(uid)
        .first<{ c: number; r: number }>();
    const logged = (uid: string) =>
      db()
        .prepare(
          `SELECT d_common AS c, d_rare AS r FROM ledger WHERE user_id = ? AND reason = 'welcome_bonus'`,
        )
        .bind(uid)
        .first<{ c: number; r: number }>();
    const { cookies } = await deviceCookie();
    const sf = snowflake();
    const ip = uniqueIp();
    const main = await discordSignIn(sf, { ip, cookies });
    expect(await tickets(main.uid)).toEqual({ c: 1, r: 1 });
    expect(await logged(main.uid)).toEqual({ c: 1, r: 1 });
    resetWelcomeCache();
    await discordSignIn(sf, { ip, cookies });
    expect(await tickets(main.uid)).toEqual({ c: 1, r: 1 });
    const alt = await discordSignIn(snowflake(), { ip: uniqueIp(), cookies });
    expect(await tickets(alt.uid)).toEqual({ c: 0, r: 0 });
    expect(await logged(alt.uid)).toEqual({ c: 0, r: 0 });
  });

  it("skips an alt signed in from the same browser (device cookie), for good", async () => {
    const { cookies } = await deviceCookie();
    const main = await discordSignIn(snowflake(), { ip: uniqueIp(), cookies });
    expect(await caps(main.uid)).toBe(3000);
    const altIp = uniqueIp();
    const alt = await discordSignIn(snowflake(), { ip: altIp, cookies });
    expect(await caps(alt.uid)).toBe(0);
    expect(await welcomeRows(alt.uid)).toEqual([
      { d_caps: 0, note: "skipped:linked" },
    ]);
    expect(await adminWelcome(await publicIdOf(alt.uid))).toMatchObject({
      status: "skipped_linked",
      caps: 0,
    });
    expect((await buildUserMe(db(), alt.uid))!.player.frontliner).toMatchObject(
      { welcomeBonus: null },
    );
    // Moving to a clean browser and network later changes nothing.
    resetWelcomeCache();
    expect((await refresh(alt.session, uniqueIp())).status).toBe(200);
    expect(await caps(alt.uid)).toBe(0);
    await expectLedgerMatchesWallet(alt.uid);

    // An unrelated player (own browser, own network) still gets it.
    const other = await discordSignIn(snowflake(), { ip: uniqueIp() });
    expect(await caps(other.uid)).toBe(3000);
  });

  it("skips an alt on the same uncrowded network", async () => {
    const ip = uniqueIp();
    const main = await discordSignIn(snowflake(), { ip });
    expect(await caps(main.uid)).toBe(3000);
    // Another browser (no fl_did cookie: a new device id), same /24.
    const sameNet = ip.replace(/\.9$/, ".77");
    const alt = await discordSignIn(snowflake(), { ip: sameNet });
    expect(await caps(alt.uid)).toBe(0);
    expect(await welcomeRows(alt.uid)).toEqual([
      { d_caps: 0, note: "skipped:linked" },
    ]);
  });

  it("a crowded (shared) network links nothing", async () => {
    const ip = uniqueIp();
    const grp = await ipGroup(env, ip);
    const now = Date.now();
    // More than CROWDED_GROUP_ACCOUNTS verified accounts on it, one of them paid.
    const crowd: TestUser[] = [];
    for (let i = 0; i <= CROWDED_GROUP_ACCOUNTS; i++) {
      crowd.push(await createUser({ verified: true }));
    }
    await db().batch(
      crowd.flatMap((u) =>
        recordSignalsStatements(
          db(),
          u.id,
          { ipGroup: grp, deviceHash: null },
          now,
        ),
      ),
    );
    expect((await grantWelcomeBonus(env, crowd[0].id, now)).grantedNow).toBe(
      true,
    );
    const newcomer = await discordSignIn(snowflake(), { ip });
    expect(await caps(newcomer.uid)).toBe(3000);
  });

  it("two linked accounts racing: exactly one is paid", async () => {
    const [a, b] = [await createUser(), await createUser()];
    const dev = await deviceHash(env, crypto.randomUUID());
    const now = Date.now();
    await db().batch([
      ...recordSignalsStatements(
        db(),
        a.id,
        { ipGroup: null, deviceHash: dev },
        now,
      ),
      ...recordSignalsStatements(
        db(),
        b.id,
        { ipGroup: null, deviceHash: dev },
        now,
      ),
    ]);
    const out = await Promise.all([
      grantWelcomeBonus(env, a.id, now),
      grantWelcomeBonus(env, b.id, now),
      grantWelcomeBonus(env, a.id, now),
      grantWelcomeBonus(env, b.id, now),
    ]);
    expect(out.filter((o) => o.grantedNow)).toHaveLength(1);
    expect((await caps(a.id)) + (await caps(b.id))).toBe(3000);
    expect(
      [...(await welcomeRows(a.id)), ...(await welcomeRows(b.id))]
        .map((r) => r.note)
        .sort(),
    ).toEqual(["granted", "skipped:linked"]);
  });

  it("a link older than the signal window does not count", async () => {
    const [a, b] = [await createUser(), await createUser()];
    const dev = await deviceHash(env, crypto.randomUUID());
    const now = Date.now();
    const old = now - 31 * 86_400_000;
    await db().batch(
      recordSignalsStatements(
        db(),
        a.id,
        { ipGroup: null, deviceHash: dev },
        old,
      ),
    );
    expect((await grantWelcomeBonus(env, a.id, old)).grantedNow).toBe(true);
    await db().batch(
      recordSignalsStatements(
        db(),
        b.id,
        { ipGroup: null, deviceHash: dev },
        now,
      ),
    );
    expect((await grantWelcomeBonus(env, b.id, now)).grantedNow).toBe(true);
  });

  it("deleting the account and signing in again with the same Discord or Google pays nothing", async () => {
    const sf = snowflake();
    const main = await discordSignIn(sf, { ip: uniqueIp() });
    expect(await caps(main.uid)).toBe(3000);
    // A Google identity linked after the bonus is covered too.
    const gid = "g-welcome-" + sf;
    await db()
      .prepare(
        `INSERT INTO identities (provider, provider_user_id, user_id, linked_at) VALUES ('google', ?, ?, ?)`,
      )
      .bind(gid, main.uid, Date.now())
      .run();
    await deleteAccount(main.session);

    // Clean browser, clean network, same Discord account: a new user, no bonus.
    resetWelcomeCache();
    const again = await discordSignIn(sf, { ip: uniqueIp() });
    expect(again.uid).not.toBe(main.uid);
    expect(await caps(again.uid)).toBe(0);
    expect(await welcomeRows(again.uid)).toEqual([
      { d_caps: 0, note: "skipped:claimed" },
    ]);
    resetWelcomeCache();
    expect((await refresh(again.session, uniqueIp())).status).toBe(200);
    expect(await caps(again.uid)).toBe(0);
    await expectLedgerMatchesWallet(again.uid);

    // The same for the Google identity that was linked to the deleted account.
    providerState.googleClaims = { sub: gid, email: gid + "@example.com" };
    await signIn("google", { ip: uniqueIp() });
    const g = await db()
      .prepare(
        `SELECT user_id FROM identities WHERE provider = 'google' AND provider_user_id = ?`,
      )
      .bind(gid)
      .first<{ user_id: string }>();
    expect(g).not.toBeNull();
    expect(g!.user_id).not.toBe(main.uid);
    expect(await caps(g!.user_id)).toBe(0);

    // A skipped alt cannot re-roll by deleting and recreating either.
    const { cookies } = await deviceCookie();
    const m2 = await discordSignIn(snowflake(), { ip: uniqueIp(), cookies });
    expect(await caps(m2.uid)).toBe(3000);
    const altSf = snowflake();
    const alt = await discordSignIn(altSf, { ip: uniqueIp(), cookies });
    expect(await caps(alt.uid)).toBe(0);
    await deleteAccount(alt.session);
    resetWelcomeCache();
    const alt2 = await discordSignIn(altSf, { ip: uniqueIp() });
    expect(await caps(alt2.uid)).toBe(0);

    // An account deleted before it was ever decided leaves no claim.
    const fresh = await createUser();
    await db()
      .prepare(
        `INSERT INTO identities (provider, provider_user_id, user_id, linked_at) VALUES ('discord', ?, ?, ?)`,
      )
      .bind("never-" + sf, fresh.id, Date.now())
      .run();
    const del = await call("/papi/users/@me", {
      method: "DELETE",
      headers: { ...authHeaders(await tokenFor(fresh)), origin: ORIGIN },
    });
    expect(del.status).toBe(204);
    const claims = await db()
      .prepare(`SELECT count(*) AS n FROM welcome_claims WHERE user_id = ?`)
      .bind(fresh.id)
      .first<{ n: number }>();
    expect(claims!.n).toBe(0);
  });

  it("deleting a paid account does not free its device or network for a new alt", async () => {
    // Same browser (device cookie), new Discord account after the delete.
    const { cookies } = await deviceCookie();
    const main = await discordSignIn(snowflake(), { ip: uniqueIp(), cookies });
    expect(await caps(main.uid)).toBe(3000);
    await deleteAccount(main.session);
    resetWelcomeCache();
    const alt = await discordSignIn(snowflake(), { ip: uniqueIp(), cookies });
    expect(await caps(alt.uid)).toBe(0);
    expect(await welcomeRows(alt.uid)).toEqual([
      { d_caps: 0, note: "skipped:linked" },
    ]);
    await expectLedgerMatchesWallet(alt.uid);

    // Same uncrowded network, cookies cleared.
    const ip = uniqueIp();
    const m2 = await discordSignIn(snowflake(), { ip });
    expect(await caps(m2.uid)).toBe(3000);
    await deleteAccount(m2.session);
    resetWelcomeCache();
    const alt2 = await discordSignIn(snowflake(), { ip });
    expect(await caps(alt2.uid)).toBe(0);

    // A signal claim older than the window does not count, like a signal.
    const old = Date.now() - 31 * 24 * 3600_000;
    const u = await createUser();
    await db().batch(
      recordSignalsStatements(
        db(),
        u.id,
        { ipGroup: await ipGroup(env, uniqueIp()), deviceHash: null },
        Date.now(),
      ),
    );
    await db()
      .prepare(
        `INSERT INTO welcome_claims (identity_hash, user_id, at)
         SELECT kind || ':' || hash, 'gone-user', ? FROM account_signals WHERE user_id = ?`,
      )
      .bind(old, u.id)
      .run();
    expect((await grantWelcomeBonus(env, u.id, Date.now())).grantedNow).toBe(
      true,
    );
  });

  it("the cron drops signal claims past retention and keeps identity claims", async () => {
    const now = Date.now();
    const ancient = now - 91 * 24 * 3600_000;
    await db().batch([
      db()
        .prepare(
          `INSERT INTO welcome_claims (identity_hash, user_id, at) VALUES (?, 'x', ?)`,
        )
        .bind("dev:prune-" + now, ancient),
      db()
        .prepare(
          `INSERT INTO welcome_claims (identity_hash, user_id, at) VALUES (?, 'x', ?)`,
        )
        .bind("idprune" + now, ancient),
    ]);
    await cleanup(db(), now);
    const left = await db()
      .prepare(
        `SELECT identity_hash FROM welcome_claims WHERE identity_hash IN (?, ?)`,
      )
      .bind("dev:prune-" + now, "idprune" + now)
      .all<{ identity_hash: string }>();
    expect(left.results.map((r) => r.identity_hash)).toEqual(["idprune" + now]);
  });
});
