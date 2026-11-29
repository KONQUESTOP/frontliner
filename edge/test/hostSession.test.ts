// The host-panel lock (core/hostSession.ts): unlock with the host password,
// the per account + IP try limit, the fl_host cookie and which routes need it.

import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  hashHostPassword,
  parseHostPasswordHash,
  verifyHostPassword,
} from "../src/auth/hostPassword";
import {
  HOST_COOKIE,
  HOST_LOCK_WINDOW_MS,
  HOST_SESSION_MS,
  mintHostSession,
} from "../src/core/hostSession";
import type { Env } from "../src/env";
import worker from "../src/index";
import {
  authHeaders,
  createUser,
  hostCookieFor,
  tokenFor,
  type TestUser,
} from "./helpers";

const BASE = "http://localhost:8787";
const ORIGIN = "http://localhost:8787";
const PASSWORD = env.TEST_HOST_PASSWORD;
const DAY = 86_400_000;

interface Who extends TestUser {
  token: string;
}

async function who(role: "admin" | "user" = "admin"): Promise<Who> {
  const u = await createUser({ role, verified: true });
  return { ...u, token: await tokenFor(u) };
}

interface Res {
  status: number;
  body: any;
  setCookie: string | null;
}

const ctx = {
  waitUntil() {},
  passThroughOnException() {},
} as unknown as ExecutionContext;

let ipN = 0;
const freshIp = () => `203.0.113.${++ipN % 250}`;

async function call(
  method: string,
  path: string,
  opts: {
    token?: string;
    cookie?: string;
    body?: unknown;
    ip?: string;
    origin?: string | null;
    env?: Env;
  } = {},
): Promise<Res> {
  const headers: Record<string, string> = opts.token
    ? authHeaders(opts.token)
    : {};
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.ip) headers["cf-connecting-ip"] = opts.ip;
  if (opts.origin !== null) headers.origin = opts.origin ?? ORIGIN;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  const req = new Request(`${BASE}${path}`, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const res = opts.env
    ? await worker.fetch(req, opts.env, ctx)
    : await SELF.fetch(req);
  const text = await res.text();
  return {
    status: res.status,
    body: text ? JSON.parse(text) : null,
    setCookie: res.headers.get("set-cookie"),
  };
}

const unlock = (u: Who, password: string, ip = "198.51.100.7", e?: Env) =>
  call("POST", "/papi/admin/host-unlock", {
    token: u.token,
    body: { password },
    ip,
    env: e,
  });

/** The `name=value` part of a Set-Cookie header. */
const cookiePair = (setCookie: string | null) =>
  (setCookie ?? "").split(";")[0];

const newTournament = () => ({
  name: "Host Cup",
  format: "duos",
  maxTeams: 4,
  regClosesAt: Date.now() + DAY,
});

describe("host password hash", () => {
  it("round-trips and rejects malformed strings", async () => {
    const s = await hashHostPassword("a long passphrase", 1000);
    expect(s).toMatch(
      /^pbkdf2-sha256\$1000\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/,
    );
    const parsed = parseHostPasswordHash(s)!;
    expect(await verifyHostPassword(parsed, "a long passphrase")).toBe(true);
    expect(await verifyHostPassword(parsed, "a long passphrasE")).toBe(false);
    expect(await verifyHostPassword(parsed, "")).toBe(false);
    for (const bad of [
      "",
      "plain",
      "pbkdf2-sha1$1000$AAAAAAAAAAA=$AAAAAAAAAAAAAAAAAAAAAA==",
      "pbkdf2-sha256$999$AAAAAAAAAAA=$AAAAAAAAAAAAAAAAAAAAAA==",
      "pbkdf2-sha256$100001$AAAAAAAAAAA=$AAAAAAAAAAAAAAAAAAAAAA==",
      "pbkdf2-sha256$1000$!!$AAAAAAAAAAAAAAAAAAAAAA==",
    ]) {
      expect(parseHostPasswordHash(bad)).toBeNull();
    }
  });
});

describe("host unlock", () => {
  it("opens a 12 h HttpOnly, Strict session cookie on /papi", async () => {
    const adm = await who();
    const before = await call("GET", "/papi/admin/host-status", {
      token: adm.token,
    });
    expect(before.body).toMatchObject({
      unlocked: false,
      expiresAt: null,
      configured: true,
    });

    const res = await unlock(adm, PASSWORD, freshIp());
    expect(res.status).toBe(200);
    expect(res.body.unlocked).toBe(true);
    expect(res.body.expiresAt).toBeGreaterThan(
      Date.now() + HOST_SESSION_MS - 60_000,
    );
    const sc = res.setCookie ?? "";
    expect(sc.startsWith(`${HOST_COOKIE}=`)).toBe(true);
    expect(sc).toContain("HttpOnly");
    expect(sc).toContain("SameSite=Strict");
    expect(sc).toContain("Path=/papi;");
    expect(sc).toContain(`Max-Age=${HOST_SESSION_MS / 1000}`);
    // The password and its hash never come back.
    expect(JSON.stringify(res.body)).not.toContain(PASSWORD);

    const cookie = cookiePair(res.setCookie);
    const status = await call("GET", "/papi/admin/host-status", {
      token: adm.token,
      cookie,
    });
    expect(status.body.unlocked).toBe(true);
    expect(status.body.expiresAt).toBe(res.body.expiresAt);

    const me = await call("GET", "/papi/tournaments/me", {
      token: adm.token,
      cookie,
    });
    expect(me.body.host).toEqual({
      unlocked: true,
      expiresAt: res.body.expiresAt,
    });

    // The cookie opens the host actions; without it they are locked.
    expect(
      (
        await call("GET", "/papi/tournaments/admin", {
          token: adm.token,
          cookie,
        })
      ).status,
    ).toBe(200);
    const locked = await call("GET", "/papi/tournaments/admin", {
      token: adm.token,
    });
    expect(locked.status).toBe(403);
    expect(locked.body.code).toBe("host_locked");

    // Lock clears it.
    const lock = await call("POST", "/papi/admin/host-lock", { cookie });
    expect(lock.status).toBe(200);
    expect(lock.setCookie).toContain(`${HOST_COOKIE}=;`);
    expect(lock.setCookie).toContain("Max-Age=0");
  });

  it("only an admin account may unlock, from the site's origin", async () => {
    const user = await who("user");
    const r1 = await unlock(user, PASSWORD, freshIp());
    expect(r1.status).toBe(403);
    expect(r1.body.code).toBe("forbidden");
    expect(r1.setCookie).toBeNull();

    const key = await call("POST", "/papi/admin/host-unlock", {
      token: env.ADMIN_API_KEY,
      body: { password: PASSWORD },
    });
    expect(key.status).toBe(403);
    expect(key.body.code).toBe("account_only");

    const anon = await call("POST", "/papi/admin/host-unlock", {
      body: { password: PASSWORD },
    });
    expect(anon.status).toBe(401);

    const adm = await who();
    const cross = await call("POST", "/papi/admin/host-unlock", {
      token: adm.token,
      body: { password: PASSWORD },
      origin: "https://evil.example",
    });
    expect(cross.status).toBe(403);
    expect(cross.body.code).toBe("bad_origin");

    expect(
      (await call("GET", "/papi/admin/host-status", { token: user.token }))
        .status,
    ).toBe(403);
  });

  it("locks an account + IP after 5 wrong passwords for 15 minutes", async () => {
    const adm = await who();
    const ip = freshIp();
    for (let i = 1; i <= 4; i++) {
      const r = await unlock(adm, "wrong password!", ip);
      expect(r.status).toBe(401);
      expect(r.body).toMatchObject({ code: "bad_password", remaining: 5 - i });
      expect(r.setCookie).toBeNull();
    }
    const fifth = await unlock(adm, "wrong password!", ip);
    expect(fifth.status).toBe(429);
    expect(fifth.body.code).toBe("host_unlock_locked");
    const retryAt = fifth.body.retryAt as number;
    expect(retryAt).toBeGreaterThan(Date.now() + HOST_LOCK_WINDOW_MS - 60_000);
    expect(retryAt).toBeLessThanOrEqual(Date.now() + HOST_LOCK_WINDOW_MS);

    // Locked: even the right password is refused, without a cookie.
    const right = await unlock(adm, PASSWORD, ip);
    expect(right.status).toBe(429);
    expect(right.body.retryAt).toBe(retryAt);
    expect(right.setCookie).toBeNull();

    // Another IP of the same account counts on its own.
    expect((await unlock(adm, PASSWORD, freshIp())).status).toBe(200);

    // Once the window has passed the key may try again; success resets it.
    await env.DB.prepare(
      `UPDATE host_unlock_attempts SET window_start = window_start - ?`,
    )
      .bind(HOST_LOCK_WINDOW_MS + 1)
      .run();
    expect((await unlock(adm, "wrong password!", ip)).body.remaining).toBe(4);
    expect((await unlock(adm, PASSWORD, ip)).status).toBe(200);
    expect((await unlock(adm, "wrong password!", ip)).body.remaining).toBe(4);
  });

  it("parallel guesses cannot pass the limit", async () => {
    const adm = await who();
    const ip = freshIp();
    const results = await Promise.all(
      Array.from({ length: 12 }, () => unlock(adm, "wrong password!", ip)),
    );
    expect(results.filter((r) => r.status === 401)).toHaveLength(4);
    expect(results.filter((r) => r.status === 429)).toHaveLength(8);
  });
});

describe("host session cookie", () => {
  it("is bound to its account, signed and expiring", async () => {
    const a = await who();
    const b = await who();
    const cookieA = cookiePair(
      (await unlock(a, PASSWORD, freshIp())).setCookie,
    );
    const ok = (token: string, cookie?: string) =>
      call("GET", "/papi/tournaments/admin", { token, cookie });

    expect((await ok(a.token, cookieA)).status).toBe(200);
    // Another admin cannot reuse it.
    const stolen = await ok(b.token, cookieA);
    expect(stolen.status).toBe(403);
    expect(stolen.body.code).toBe("host_locked");

    // Tampered: a payload naming b under a's signature.
    const value = cookieA.slice(HOST_COOKIE.length + 1);
    const [, sig] = value.split(".");
    const forged = btoa(
      JSON.stringify({ uid: b.id, pw: "x", exp: Date.now() + DAY }),
    )
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    expect((await ok(b.token, `${HOST_COOKIE}=${forged}.${sig}`)).status).toBe(
      403,
    );
    const flipped = value.slice(0, -2) + (value.endsWith("AA") ? "BB" : "AA");
    expect((await ok(a.token, `${HOST_COOKIE}=${flipped}`)).status).toBe(403);
    expect((await ok(a.token, `${HOST_COOKIE}=garbage`)).status).toBe(403);

    // Expired.
    const old = await mintHostSession(
      env,
      a.id,
      Date.now() - HOST_SESSION_MS - 1000,
    );
    expect((await ok(a.token, `${HOST_COOKIE}=${old.token}`)).status).toBe(403);

    // A new password ends every open session.
    const rotated = {
      ...(env as unknown as Env),
      HOST_PANEL_PASSWORD_HASH: await hashHostPassword(
        "another password",
        1000,
      ),
    };
    const r = await call("GET", "/papi/tournaments/admin", {
      token: a.token,
      cookie: cookieA,
      env: rotated,
    });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("host_locked");
  });

  it("never lets a non-admin through, cookie or not", async () => {
    const user = await who("user");
    const cookie = await hostCookieFor(user);
    const r = await call("POST", "/papi/tournaments/admin", {
      token: user.token,
      cookie,
      body: newTournament(),
    });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("forbidden");
    const m = await call(
      "GET",
      "/papi/tournaments/admin/matches?tournament=x",
      {
        token: user.token,
        cookie,
      },
    );
    expect(m.status).toBe(403);
    expect(m.body.code).toBe("forbidden");
  });
});

describe("host actions", () => {
  it("need the session for accounts, not for the API key", async () => {
    const adm = await who();
    const paths: [string, string, unknown?][] = [
      ["GET", "/papi/tournaments/admin"],
      ["POST", "/papi/tournaments/admin", newTournament()],
      ["PATCH", "/papi/tournaments/admin/nope", { name: "Renamed Cup" }],
      [
        "POST",
        "/papi/tournaments/admin/teams/nope/status",
        { status: "approved" },
      ],
      ["DELETE", "/papi/tournaments/admin/teams/nope"],
      ["GET", "/papi/tournaments/admin/matches?tournament=kon-quest-duos-2026"],
      [
        "POST",
        "/papi/tournaments/admin/matches",
        {
          tournament: "kon-quest-duos-2026",
          label: "Final",
          config: { gameMap: "World", gameMode: "Free For All", maxPlayers: 8 },
        },
      ],
      ["PATCH", "/papi/tournaments/admin/matches/nope", { label: "x" }],
      ["POST", "/papi/tournaments/admin/matches/nope/open"],
      ["POST", "/papi/tournaments/admin/matches/nope/start"],
      ["POST", "/papi/tournaments/admin/matches/nope/cancel"],
      ["GET", "/papi/tournaments/admin/matches/nope/roster"],
    ];
    for (const [method, path, body] of paths) {
      const r = await call(method, path, { token: adm.token, body });
      expect(r.status, `${method} ${path}`).toBe(403);
      expect(r.body.code, `${method} ${path}`).toBe("host_locked");
    }
    // The API key (scripts) needs no cookie.
    const key = await call("POST", "/papi/tournaments/admin", {
      token: env.ADMIN_API_KEY,
      body: newTournament(),
    });
    expect(key.status).toBe(201);
    expect(
      (
        await call(
          "GET",
          "/papi/tournaments/admin/matches?tournament=kon-quest-duos-2026",
          { token: env.ADMIN_API_KEY },
        )
      ).status,
    ).toBe(200);
    // With the session the same account gets through.
    const cookie = await hostCookieFor(adm);
    const ok = await call("POST", "/papi/tournaments/admin", {
      token: adm.token,
      cookie,
      body: newTournament(),
    });
    expect(ok.status).toBe(201);
  });
});

describe("without HOST_PANEL_PASSWORD_HASH", () => {
  it("fails closed", async () => {
    const adm = await who();
    const unset = {
      ...(env as unknown as Env),
      HOST_PANEL_PASSWORD_HASH: undefined,
    };
    const r = await unlock(adm, PASSWORD, freshIp(), unset);
    expect(r.status).toBe(503);
    expect(r.body.code).toBe("host_password_not_configured");
    expect(r.body.message).toBe("host password not configured");
    expect(r.setCookie).toBeNull();

    // A session opened while it was set no longer verifies.
    const cookie = await hostCookieFor(adm);
    const act = await call("GET", "/papi/tournaments/admin", {
      token: adm.token,
      cookie,
      env: unset,
    });
    expect(act.status).toBe(403);
    expect(act.body.code).toBe("host_locked");
    const status = await call("GET", "/papi/admin/host-status", {
      token: adm.token,
      cookie,
      env: unset,
    });
    expect(status.body).toMatchObject({ unlocked: false, configured: false });

    // A malformed secret counts as unset.
    const bad = { ...unset, HOST_PANEL_PASSWORD_HASH: "hunter2" };
    expect((await unlock(adm, "hunter2", freshIp(), bad)).status).toBe(503);

    // Scripts with the API key keep working.
    const key = await call("GET", "/papi/tournaments/admin", {
      token: env.ADMIN_API_KEY,
      env: unset,
    });
    expect(key.status).toBe(200);
  });
});
