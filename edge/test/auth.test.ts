// WP2: OAuth login and link, the state cookie, sessions (rotation, grace,
// theft), logout/revoke, the Origin check and the JWKS route.

import { TokenPayloadSchema } from "@openfront/shared/ApiSchemas";
import {
  AuthProvidersResponseSchema,
  AuthRefreshResponseSchema,
} from "@openfront/shared/FrontlinerApiSchemas";
import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { MAX_NEW_USERS_PER_IP_PER_DAY } from "../src/auth/accounts";
import { signBlob, verifyBlob } from "../src/auth/cookies";
import { publicJwks, verifyToken } from "../src/auth/jwt";
import {
  mintLinkToken,
  type OAuthStateCookie,
  providerConfigured,
  safeRedirectUri,
  withFragment,
} from "../src/auth/oauth";
import {
  MAX_SESSIONS_PER_USER,
  refreshSession,
  ROTATION_GRACE_MS,
  ROTATION_MIN_INTERVAL_MS,
} from "../src/auth/sessions";
import type { IdentityRow, SessionRow, UserRow } from "../src/core/db";
import { IsolateRateLimiter, limitAuth } from "../src/http";
import { router } from "../src/index";
import { authHeaders, createUser, tokenFor } from "./helpers";
import {
  BASE,
  call,
  callback,
  cookieMap,
  freshIp,
  installProviderStubs,
  ORIGIN,
  providerState,
  resetProviderState,
  signIn,
  startLogin,
  useWrongGoogleKey,
} from "./oauthStubs";

installProviderStubs();
beforeEach(() => resetProviderState());

let discordIdSeq = 5000;
function newDiscordUser(over: Partial<typeof providerState.discordUser> = {}) {
  providerState.discordUser = {
    id: String(++discordIdSeq),
    username: `dguy${discordIdSeq}`,
    ...over,
  };
  return providerState.discordUser;
}

async function identityUser(
  provider: string,
  providerUserId: string,
): Promise<UserRow | null> {
  return env.DB.prepare(
    `SELECT u.* FROM identities i JOIN users u ON u.id = i.user_id
      WHERE i.provider = ? AND i.provider_user_id = ?`,
  )
    .bind(provider, providerUserId)
    .first<UserRow>();
}

function refresh(cookie: string | null, origin: string | null = ORIGIN) {
  const headers: Record<string, string> = {};
  if (cookie !== null) headers.cookie = `fl_rt=${cookie}`;
  if (origin !== null) headers.origin = origin;
  return call("/papi/auth/refresh", { method: "POST", headers });
}

describe("JWKS", () => {
  it("serves the current key first, then the previous one", async () => {
    const res = await SELF.fetch(`${ORIGIN}/papi/.well-known/jwks.json`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
    const body = (await res.json()) as { keys: Array<Record<string, string>> };
    expect(body).toEqual(publicJwks(env));
    expect(body.keys.map((k) => k.kid)).toEqual([
      "test-current",
      "test-previous",
    ]);
    for (const k of body.keys) {
      expect(k).toMatchObject({ kty: "OKP", crv: "Ed25519", alg: "EdDSA" });
      expect(k).not.toHaveProperty("d");
    }
  });
});

describe("GET /auth/providers", () => {
  it("lists the providers that have an OAuth app", async () => {
    const res = await SELF.fetch(`${ORIGIN}/papi/auth/providers`);
    expect(res.status).toBe(200);
    const body = AuthProvidersResponseSchema.parse(await res.json());
    expect(body.providers).toEqual(["discord", "google"]);
  });

  it("drops Google while GOOGLE_CLIENT_ID is empty", () => {
    const noGoogle = { ...env, GOOGLE_CLIENT_ID: "" };
    expect(providerConfigured(noGoogle, "google")).toBe(false);
    expect(providerConfigured(noGoogle, "discord")).toBe(true);
  });
});

describe("redirect_uri and fragments", () => {
  it("keeps allow-listed origins and replaces everything else", () => {
    expect(safeRedirectUri(env, `${ORIGIN}/play?x=1#page=a`)).toBe(
      `${ORIGIN}/play?x=1#page=a`,
    );
    // GAME_ENV=dev in tests: the vite dev origin is allowed too.
    expect(safeRedirectUri(env, "http://localhost:9000/")).toBe(
      "http://localhost:9000/",
    );
    for (const bad of [
      "https://evil.example/",
      "http://localhost:8787.evil.example/",
      "javascript:alert(1)",
      "//evil.example/",
      "http://user:pw@localhost:8787/",
      "not a url",
      null,
    ]) {
      expect(safeRedirectUri(env, bad)).toBe(`${ORIGIN}/`);
    }
    expect(
      safeRedirectUri({ ...env, GAME_ENV: "prod" }, "http://localhost:9000/"),
    ).toBe(`${ORIGIN}/`);
  });

  it("merges the result into an existing fragment", () => {
    expect(withFragment(`${ORIGIN}/a#page=x`, "login", "error")).toBe(
      `${ORIGIN}/a#page=x&login=error`,
    );
    expect(withFragment(`${ORIGIN}/a#login=cancel`, "link", "google")).toBe(
      `${ORIGIN}/a#link=google`,
    );
  });
});

describe("GET /auth/login/:provider", () => {
  it("redirects to Discord with state and PKCE and sets the state cookie", async () => {
    const s = await startLogin("discord", { redirectUri: `${ORIGIN}/x` });
    expect(s.res.status).toBe(302);
    expect(s.location.origin + s.location.pathname).toBe(
      "https://discord.com/oauth2/authorize",
    );
    const q = s.location.searchParams;
    expect(q.get("client_id")).toBe(env.DISCORD_CLIENT_ID);
    // `email` only to read Discord's verified flag (account verification).
    expect(q.get("scope")).toBe("identify email");
    expect(q.get("redirect_uri")).toBe(`${ORIGIN}/papi/auth/callback/discord`);
    expect(q.get("code_challenge_method")).toBe("S256");
    expect(q.get("prompt")).toBe("none");
    expect(q.get("state")?.length).toBeGreaterThanOrEqual(43);

    const cookie = cookieMap(s.res).fl_oauth;
    expect(cookie.attrs).toEqual(
      expect.arrayContaining([
        "HttpOnly",
        "SameSite=Lax",
        "Path=/papi/auth/callback",
        "Max-Age=600",
      ]),
    );
    // http://localhost in dev: no Secure.
    expect(cookie.attrs).not.toContain("Secure");
    const payload = await verifyBlob<OAuthStateCookie>(
      env.COOKIE_SECRET,
      "oauth",
      s.stateCookie,
    );
    expect(payload).toMatchObject({
      state: q.get("state"),
      provider: "discord",
      redirect_uri: `${ORIGIN}/x`,
    });
    // The challenge is S256(verifier).
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(payload!.verifier),
    );
    const b64 = btoa(String.fromCharCode(...new Uint8Array(digest)))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    expect(q.get("code_challenge")).toBe(b64);
  });

  it("gives Google a nonce separate from the state", async () => {
    const s = await startLogin("google", { redirectUri: `${ORIGIN}/` });
    const q = s.location.searchParams;
    expect(s.location.origin).toBe("https://accounts.google.com");
    expect(q.get("scope")).toBe("openid email profile");
    expect(q.get("nonce")).toBeTruthy();
    expect(q.get("nonce")).not.toBe(q.get("state"));
  });

  it("replaces a redirect_uri that is not allow-listed", async () => {
    const s = await startLogin("discord", {
      redirectUri: "https://evil.example/steal",
    });
    const payload = await verifyBlob<OAuthStateCookie>(
      env.COOKIE_SECRET,
      "oauth",
      s.stateCookie,
    );
    expect(payload?.redirect_uri).toBe(`${ORIGIN}/`);
  });

  it("404s an unsupported provider", async () => {
    for (const p of ["steam", "apple", "token"]) {
      expect((await call(`/papi/auth/login/${p}`)).status).toBe(404);
    }
    expect((await call(`/papi/auth/google`)).status).toBe(404);
  });

  it("rate-limits one IP to 20 auth requests a minute", async () => {
    const ip = freshIp();
    const results: Response[] = [];
    for (let i = 0; i < 21; i++) {
      results.push(await call(`/papi/auth/login/discord`, { ip }));
    }
    expect(results.every((r) => r.status === 302)).toBe(true);
    // The first 20 go to Discord; the 21st is a navigation back to the game
    // with #login=error (§4.2 step 5), not a JSON 429 page.
    const hosts = results.map((r) => new URL(r.headers.get("location")!).host);
    expect(hosts.slice(0, 20).every((h) => h === "discord.com")).toBe(true);
    const limited = new URL(results[20].headers.get("location")!);
    expect(limited.origin).toBe(ORIGIN);
    expect(new URLSearchParams(limited.hash.slice(1)).get("login")).toBe(
      "error",
    );
    expect(cookieMap(results[20]).fl_oauth).toBeUndefined();
  });
});

describe("GET /auth/callback/:provider", () => {
  it("creates an account on the first Discord sign-in and a session", async () => {
    const du = newDiscordUser({ global_name: "Nice Name", avatar: "abc" });
    const ip = freshIp();
    const start = await startLogin("discord", {
      redirectUri: `${ORIGIN}/play#page=home`,
      ip,
    });
    const cb = await callback("discord", {
      stateCookie: start.stateCookie,
      state: start.state,
      code: "c1",
      ip,
    });
    expect(cb.res.status).toBe(302);
    expect(cb.location.toString()).toBe(`${ORIGIN}/play#page=home`);
    const cookies = cookieMap(cb.res);
    expect(cookies.fl_oauth.attrs).toContain("Max-Age=0");
    expect(cookies.fl_rt.value).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(cookies.fl_rt.attrs).toEqual(
      expect.arrayContaining([
        "HttpOnly",
        "SameSite=Lax",
        "Path=/papi/auth",
        "Max-Age=2592000",
      ]),
    );

    // The token exchange carried the PKCE verifier and the client secret.
    const tokenCall = providerState.calls.find((c) =>
      c.url.includes("oauth2/token"),
    );
    const form = new URLSearchParams(tokenCall?.body);
    expect(form.get("code")).toBe("c1");
    expect(form.get("client_secret")).toBe(env.DISCORD_CLIENT_SECRET);
    expect(form.get("code_verifier")).toBeTruthy();

    const user = await identityUser("discord", du.id);
    expect(user).toMatchObject({ role: "user", username: "Nice Name" });
    expect(user?.public_id).toMatch(/^[0-9A-Za-z]{10}$/);
    expect(user?.created_ip_hash).toBeTruthy();
    const wallet = await env.DB.prepare(
      `SELECT * FROM wallets WHERE user_id = ?`,
    )
      .bind(user!.id)
      .first();
    // The one-time welcome bonus (economy/welcome.ts): CAPS plus one Common
    // and one Rare crate ticket.
    expect(wallet).toMatchObject({
      caps: 3000,
      common_tickets: 1,
      rare_tickets: 1,
    });
    const bp = await env.DB.prepare(
      `SELECT count(*) AS n FROM bp_progress WHERE user_id = ?`,
    )
      .bind(user!.id)
      .first<{ n: number }>();
    expect(bp?.n).toBe(1);
    const ident = await env.DB.prepare(
      `SELECT * FROM identities WHERE provider = 'discord' AND provider_user_id = ?`,
    )
      .bind(du.id)
      .first<IdentityRow>();
    expect(ident).toMatchObject({ display_name: du.username, avatar: "abc" });

    // A second sign-in finds the same account (no duplicate user).
    const again = await signIn("discord");
    expect(again.session).not.toBe("");
    const n = await env.DB.prepare(
      `SELECT count(*) AS n FROM identities WHERE provider = 'discord' AND provider_user_id = ?`,
    )
      .bind(du.id)
      .first<{ n: number }>();
    expect(n?.n).toBe(1);
    expect((await identityUser("discord", du.id))?.id).toBe(user!.id);
  });

  it("does not take a profane or invalid Discord name as the username", async () => {
    const du = newDiscordUser({ global_name: "hitler99" });
    await signIn("discord");
    expect((await identityUser("discord", du.id))?.username).toBeNull();
    const du2 = newDiscordUser({ global_name: "💥💥💥" });
    await signIn("discord");
    expect((await identityUser("discord", du2.id))?.username).toBeNull();
  });

  it("signs in with Google, keeping only a verified email", async () => {
    providerState.googleClaims = { sub: "g-verified" };
    const ok = await signIn("google");
    expect(ok.session).not.toBe("");
    const ident = await env.DB.prepare(
      `SELECT * FROM identities WHERE provider = 'google' AND provider_user_id = 'g-verified'`,
    ).first<IdentityRow>();
    expect(ident?.email).toBe("player@example.com");
    expect((await identityUser("google", "g-verified"))?.username).toBeNull();

    providerState.googleClaims = { sub: "g-unverified", email_verified: false };
    await signIn("google");
    const ident2 = await env.DB.prepare(
      `SELECT * FROM identities WHERE provider = 'google' AND provider_user_id = 'g-unverified'`,
    ).first<IdentityRow>();
    expect(ident2?.email).toBeNull();
  });

  async function expectLoginError(
    mutate: (s: Awaited<ReturnType<typeof startLogin>>) => {
      stateCookie?: string;
      state?: string;
    },
    expected = "error",
    provider: "discord" | "google" = "discord",
  ) {
    const start = await startLogin(provider, { redirectUri: `${ORIGIN}/r` });
    const over = mutate(start);
    const cb = await callback(provider, {
      stateCookie: start.stateCookie,
      state: start.state,
      code: "c",
      ...over,
    });
    expect(cb.res.status).toBe(302);
    expect(cb.fragment.get("login")).toBe(expected);
    expect(cookieMap(cb.res).fl_rt).toBeUndefined();
    return cb;
  }

  it("refuses a bad state", async () => {
    const cb = await expectLoginError(() => ({ state: "x".repeat(43) }));
    expect(cb.location.pathname).toBe("/r");
    await expectLoginError(() => ({ state: "" }));
  });

  it("refuses a tampered or missing state cookie", async () => {
    const cb = await expectLoginError((s) => {
      const [body, sig] = s.stateCookie.split(".");
      const flipped = (body[5] === "A" ? "B" : "A") + "";
      return {
        stateCookie: body.slice(0, 5) + flipped + body.slice(6) + "." + sig,
      };
    });
    // Without a trusted cookie the redirect target is PUBLIC_ORIGIN.
    expect(cb.location.toString()).toBe(`${ORIGIN}/#login=error`);
    await expectLoginError((s) => ({
      stateCookie: s.stateCookie.split(".")[0] + ".AAAA",
    }));
    const missing = await callback("discord", { state: "s", code: "c" });
    expect(missing.fragment.get("login")).toBe("error");
  });

  it("refuses an expired state cookie", async () => {
    const start = await startLogin("discord", { redirectUri: `${ORIGIN}/r` });
    const p = await verifyBlob<OAuthStateCookie>(
      env.COOKIE_SECRET,
      "oauth",
      start.stateCookie,
    );
    const expired = await signBlob(env.COOKIE_SECRET, "oauth", {
      ...p!,
      exp: Date.now() - 1,
    });
    await expectLoginError(() => ({ stateCookie: expired }));
  });

  it("refuses a cookie signed for another purpose or provider", async () => {
    const start = await startLogin("discord", { redirectUri: `${ORIGIN}/r` });
    const p = await verifyBlob<OAuthStateCookie>(
      env.COOKIE_SECRET,
      "oauth",
      start.stateCookie,
    );
    const asLink = await signBlob(env.COOKIE_SECRET, "link", { ...p! });
    await expectLoginError(() => ({ stateCookie: asLink }));
    // A Discord state cookie presented at the Google callback.
    const cb = await callback("google", {
      stateCookie: start.stateCookie,
      state: start.state,
      code: "c",
    });
    expect(cb.fragment.get("login")).toBe("error");
  });

  it("refuses a Google id_token with a wrong nonce or a foreign signature", async () => {
    providerState.googleClaims = { sub: "g-nonce", nonce: "not-the-nonce" };
    await expectLoginError(() => ({}), "error", "google");
    expect(await identityUser("google", "g-nonce")).toBeNull();

    providerState.googleClaims = { sub: "g-aud", aud: "someone-else" };
    await expectLoginError(() => ({}), "error", "google");

    providerState.googleClaims = { sub: "g-iss", iss: "https://evil.example" };
    await expectLoginError(() => ({}), "error", "google");

    providerState.googleClaims = {
      sub: "g-exp",
      exp: Math.floor(Date.now() / 1000) - 60,
    };
    await expectLoginError(() => ({}), "error", "google");

    providerState.googleClaims = { sub: "g-key" };
    useWrongGoogleKey(true);
    await expectLoginError(() => ({}), "error", "google");
    expect(await identityUser("google", "g-key")).toBeNull();
  });

  it("maps access_denied to cancel and a failed exchange to error", async () => {
    await expectLoginError(() => ({ state: undefined }), "error");
    const start = await startLogin("discord", { redirectUri: `${ORIGIN}/r` });
    const denied = await callback("discord", {
      stateCookie: start.stateCookie,
      state: start.state,
      error: "access_denied",
    });
    expect(denied.fragment.get("login")).toBe("cancel");

    providerState.tokenStatus = 400;
    await expectLoginError(() => ({}));
  });

  it("refuses banned accounts and reports deleted ones", async () => {
    const banned = newDiscordUser();
    await signIn("discord");
    await env.DB.prepare(`UPDATE users SET role = 'banned' WHERE id = ?`)
      .bind((await identityUser("discord", banned.id))!.id)
      .run();
    await expectLoginError(() => ({}));

    const gone = newDiscordUser();
    await signIn("discord");
    await env.DB.prepare(`UPDATE users SET deleted_at = ? WHERE id = ?`)
      .bind(Date.now(), (await identityUser("discord", gone.id))!.id)
      .run();
    await expectLoginError(() => ({}), "deleted");
  });

  it(`creates at most ${MAX_NEW_USERS_PER_IP_PER_DAY} accounts per IP per day`, async () => {
    const ip = freshIp();
    const results: string[] = [];
    for (let i = 0; i < MAX_NEW_USERS_PER_IP_PER_DAY + 1; i++) {
      newDiscordUser();
      const r = await signIn("discord", { ip, redirectUri: `${ORIGIN}/` });
      results.push(r.session === "" ? r.location.hash || "none" : "ok");
    }
    expect(results).toEqual([
      ...Array(MAX_NEW_USERS_PER_IP_PER_DAY).fill("ok"),
      "#login=error",
    ]);
    // An existing account still signs in from that IP.
    providerState.discordUser = { id: String(discordIdSeq - 1), username: "x" };
    const back = await signIn("discord", { ip });
    expect(back.session).not.toBe("");
  });
});

describe("callback and login failures still redirect (§4.2 step 5)", () => {
  /** The router with an env whose D1 throws on every call. */
  async function callWithBrokenDb(path: string, init: RequestInit) {
    const fail = () => {
      throw new Error("D1_ERROR: simulated outage");
    };
    const brokenDb = { prepare: fail, batch: fail, exec: fail, dump: fail };
    const brokenEnv = Object.create(env, { DB: { value: brokenDb } });
    const headers = new Headers(init.headers);
    headers.set("cf-connecting-ip", freshIp());
    const res = await router.handle(
      new Request(BASE + path, { ...init, headers, redirect: "manual" }),
      brokenEnv,
      {
        waitUntil() {},
        passThroughOnException() {},
        props: {},
      } as unknown as ExecutionContext,
    );
    if (!res) throw new Error("no route");
    return res;
  }

  it("a D1 failure during sign-in gives a 302 to #login=error and clears the state cookie", async () => {
    newDiscordUser();
    const start = await startLogin("discord", {
      redirectUri: `${ORIGIN}/play#page=home`,
    });
    const q = new URLSearchParams({ state: start.state, code: "c-d1" });
    const res = await callWithBrokenDb(
      `/papi/auth/callback/discord?${q.toString()}`,
      { headers: { cookie: `fl_oauth=${start.stateCookie}` } },
    );
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get("location") ?? "about:blank");
    expect(loc.origin + loc.pathname).toBe(`${ORIGIN}/play`);
    const frag = new URLSearchParams(loc.hash.replace(/^#/, ""));
    expect(frag.get("login")).toBe("error");
    expect(frag.get("page")).toBe("home");
    const cookies = cookieMap(res);
    expect(cookies.fl_oauth.attrs).toContain("Max-Age=0");
    expect(cookies.fl_rt).toBeUndefined();
  });

  it("a D1 failure while checking a link session gives #link=error", async () => {
    const res = await callWithBrokenDb(
      `/papi/auth/login/google?link=x&redirect_uri=${encodeURIComponent(ORIGIN + "/")}`,
      { headers: { cookie: "fl_rt=a.b" } },
    );
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get("location") ?? "about:blank");
    expect(new URLSearchParams(loc.hash.slice(1)).get("link")).toBe("error");
  });

  it("a rate-limited callback goes back to the page it came from with #login=error", async () => {
    const ip = freshIp();
    for (let i = 0; i < 20; i++) {
      await call(`/papi/auth/login/discord`, { ip });
    }

    newDiscordUser();
    // A valid round trip started from another IP: only the limiter can fail it.
    const start = await startLogin("discord", { redirectUri: `${ORIGIN}/y` });
    const cb = await callback("discord", {
      stateCookie: start.stateCookie,
      state: start.state,
      code: "c-limited",
      ip,
    });
    expect(cb.res.status).toBe(302);
    expect(cb.location.pathname).toBe("/y");
    expect(cb.fragment.get("login")).toBe("error");
    expect(cookieMap(cb.res).fl_oauth.attrs).toContain("Max-Age=0");
    expect(cookieMap(cb.res).fl_rt).toBeUndefined();
  });
});

describe("linking", () => {
  async function linkUrl(userToken: string, provider: string) {
    const res = await call(
      `/papi/auth/link/${provider}?redirect_uri=${encodeURIComponent(`${ORIGIN}/settings`)}`,
      { headers: authHeaders(userToken) },
    );
    expect(res.status).toBe(200);
    return new URL(((await res.json()) as { url: string }).url);
  }

  async function signedInUser() {
    const du = newDiscordUser();
    const s = await signIn("discord");
    const user = (await identityUser("discord", du.id))!;
    return { user, session: s.session, token: await tokenFor(user) };
  }

  it("needs a Bearer token", async () => {
    expect((await call(`/papi/auth/link/google`)).status).toBe(401);
  });

  it("links Google to the signed-in account", async () => {
    const { user, session, token } = await signedInUser();
    const url = await linkUrl(token, "google");
    expect(url.origin + url.pathname).toBe(`${ORIGIN}/papi/auth/login/google`);
    const start = await startLogin("google", {
      redirectUri: url.searchParams.get("redirect_uri")!,
      link: url.searchParams.get("link")!,
      sessionCookie: session,
    });
    expect(start.location.origin).toBe("https://accounts.google.com");
    providerState.googleClaims = { sub: `g-link-${user.id}` };
    const cb = await callback("google", {
      stateCookie: start.stateCookie,
      state: start.state,
      code: "c",
    });
    expect(cb.location.pathname).toBe("/settings");
    expect(cb.fragment.get("link")).toBe("google");
    expect(cookieMap(cb.res).fl_rt).toBeUndefined();
    expect((await identityUser("google", `g-link-${user.id}`))?.id).toBe(
      user.id,
    );

    // A second, different Google account for the same user.
    const start2 = await startLogin("google", {
      redirectUri: `${ORIGIN}/settings`,
      link: (await linkUrl(token, "google")).searchParams.get("link")!,
      sessionCookie: session,
    });
    providerState.googleClaims = { sub: `g-other-${user.id}` };
    const cb2 = await callback("google", {
      stateCookie: start2.stateCookie,
      state: start2.state,
      code: "c",
    });
    expect(cb2.fragment.get("link")).toBe("already_linked");
  });

  it("refuses an identity that belongs to another account", async () => {
    providerState.googleClaims = { sub: "g-taken" };
    await signIn("google");
    const { session, token } = await signedInUser();
    const link = (await linkUrl(token, "google")).searchParams.get("link")!;
    const start = await startLogin("google", {
      redirectUri: `${ORIGIN}/settings`,
      link,
      sessionCookie: session,
    });
    providerState.googleClaims = { sub: "g-taken" };
    const cb = await callback("google", {
      stateCookie: start.stateCookie,
      state: start.state,
      code: "c",
    });
    expect(cb.fragment.get("link")).toBe("error");
  });

  it("refuses a link token without that account's session, expired, or for another provider", async () => {
    const { user, session, token } = await signedInUser();
    const link = (await linkUrl(token, "google")).searchParams.get("link")!;
    // A leaked link URL opened in another browser (no session cookie).
    const noSession = await startLogin("google", {
      redirectUri: `${ORIGIN}/s`,
      link,
    });
    expect(noSession.location.hash).toBe("#link=error");
    // Someone else's session.
    const other = await signedInUser();
    const wrongSession = await startLogin("google", {
      redirectUri: `${ORIGIN}/s`,
      link,
      sessionCookie: other.session,
    });
    expect(wrongSession.location.hash).toBe("#link=error");
    // Minted for Discord, used for Google.
    const discordLink = await mintLinkToken(env, user.id, "discord");
    const wrongProvider = await startLogin("google", {
      redirectUri: `${ORIGIN}/s`,
      link: discordLink,
      sessionCookie: session,
    });
    expect(wrongProvider.location.hash).toBe("#link=error");
    const expired = await mintLinkToken(
      env,
      user.id,
      "google",
      Date.now() - 6 * 60_000,
    );
    const late = await startLogin("google", {
      redirectUri: `${ORIGIN}/s`,
      link: expired,
      sessionCookie: session,
    });
    expect(late.location.hash).toBe("#link=error");
  });
});

describe("POST /auth/refresh", () => {
  it("needs Origin to be PUBLIC_ORIGIN (or the dev origin)", async () => {
    const { session } = await signIn("discord", {});
    expect((await refresh(session, null)).status).toBe(403);
    expect((await refresh(session, "https://evil.example")).status).toBe(403);
    expect((await refresh(session, "null")).status).toBe(403);
    // The session survived the refused attempts.
    expect((await refresh(session, "http://localhost:9000")).status).toBe(200);
  });

  it("401s and clears the cookie without a valid session", async () => {
    for (const cookie of [
      null,
      "garbage",
      "AAAAAAAAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBB",
    ]) {
      const res = await refresh(cookie);
      expect(res.status).toBe(401);
      expect(cookieMap(res).fl_rt?.attrs).toContain("Max-Age=0");
    }
  });

  it("rotates, mints a JWT, and grants a grace window to the previous secret", async () => {
    const du = newDiscordUser();
    const { session } = await signIn("discord");
    const user = (await identityUser("discord", du.id))!;

    const r1 = await refresh(session);
    expect(r1.status).toBe(200);
    const body = AuthRefreshResponseSchema.parse(await r1.json());
    expect(body.expiresIn).toBe(900);
    const claims = TokenPayloadSchema.parse(
      JSON.parse(
        atob(body.jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")),
      ),
    );
    expect(claims.sub).toBe(user.id);
    expect(claims.provider).toBe("discord");
    expect(claims.role).toBe("user");
    expect(claims.iss).toBe(`${ORIGIN}/papi`);
    expect(claims.aud).toBe("localhost");
    expect(claims.exp - claims.iat).toBe(900);
    const verified = await verifyToken(env, body.jwt);
    expect(verified).toMatchObject({ type: "success", persistentId: user.id });

    const rotated = cookieMap(r1).fl_rt.value;
    expect(rotated.split(".")[0]).toBe(session.split(".")[0]);
    expect(rotated).not.toBe(session);

    // Another tab still holding the previous secret, inside the grace window.
    const r2 = await refresh(session);
    expect(r2.status).toBe(200);
    expect(cookieMap(r2).fl_rt).toBeUndefined();
    AuthRefreshResponseSchema.parse(await r2.json());

    // The new secret keeps rotating once the minimum interval has passed.
    await env.DB.prepare(`UPDATE sessions SET rotated_at = ? WHERE id = ?`)
      .bind(Date.now() - ROTATION_MIN_INTERVAL_MS - 1, session.split(".")[0])
      .run();
    const r3 = await refresh(rotated);
    expect(r3.status).toBe(200);
    expect(cookieMap(r3).fl_rt.value).not.toBe(rotated);
  });

  it("treats the previous secret after the grace window as theft", async () => {
    const { session } = await signIn("discord");
    const r1 = await refresh(session);
    const rotated = cookieMap(r1).fl_rt.value;
    const id = session.split(".")[0];
    await env.DB.prepare(`UPDATE sessions SET rotated_at = ? WHERE id = ?`)
      .bind(Date.now() - ROTATION_GRACE_MS - 1, id)
      .run();
    const stale = await refresh(session);
    expect(stale.status).toBe(401);
    expect(cookieMap(stale).fl_rt.attrs).toContain("Max-Age=0");
    const row = await env.DB.prepare(`SELECT * FROM sessions WHERE id = ?`)
      .bind(id)
      .first<SessionRow>();
    expect(row).toBeNull();
    // The legitimate holder is logged out too.
    expect((await refresh(rotated)).status).toBe(401);
  });

  it("treats a forged secret as theft", async () => {
    const { session } = await signIn("discord");
    const id = session.split(".")[0];
    expect((await refresh(`${id}.${"Z".repeat(43)}`)).status).toBe(401);
    expect((await refresh(session)).status).toBe(401);
  });

  it("refuses expired sessions and banned or deleted users", async () => {
    const a = await signIn("discord", {});
    await env.DB.prepare(`UPDATE sessions SET expires_at = ? WHERE id = ?`)
      .bind(Date.now() - 1, a.session.split(".")[0])
      .run();
    expect((await refresh(a.session)).status).toBe(401);

    const du = newDiscordUser();
    const b = await signIn("discord");
    await env.DB.prepare(`UPDATE users SET role = 'banned' WHERE id = ?`)
      .bind((await identityUser("discord", du.id))!.id)
      .run();
    expect((await refresh(b.session)).status).toBe(401);

    const du2 = newDiscordUser();
    const c = await signIn("discord");
    await env.DB.prepare(`UPDATE users SET deleted_at = 1 WHERE id = ?`)
      .bind((await identityUser("discord", du2.id))!.id)
      .run();
    expect((await refresh(c.session)).status).toBe(401);
  });

  it("audit #6: rotates at most once a minute (one D1 write for two refreshes)", async () => {
    const { session } = await signIn("discord");
    const id = session.split(".")[0];
    const writes: string[] = [];
    const db = new Proxy(env.DB, {
      get(target, prop) {
        if (prop === "prepare") {
          return (sql: string) => {
            if (!/^\s*SELECT/i.test(sql))
              writes.push(sql.trim().split(/\s/)[0]);
            return target.prepare(sql);
          };
        }
        const v = Reflect.get(target, prop);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    const cookie = (v: string) => {
      const [i, s] = v.split(".");
      return { id: i, secret: s };
    };
    const t0 = Date.now();
    const first = await refreshSession(db, cookie(session), t0);
    expect(first.type).toBe("rotated");
    if (first.type !== "rotated") return;
    const next = `${first.cookie.id}.${first.cookie.secret}`;
    const before = await env.DB.prepare(`SELECT * FROM sessions WHERE id = ?`)
      .bind(id)
      .first<SessionRow>();
    const second = await refreshSession(db, cookie(next), t0 + 30_000);
    expect(second.type).toBe("fresh");
    expect(writes).toEqual(["UPDATE"]);
    const after = await env.DB.prepare(`SELECT * FROM sessions WHERE id = ?`)
      .bind(id)
      .first<SessionRow>();
    expect(after).toEqual(before);

    // Through the route: a JWT and no new cookie.
    const res = await refresh(next);
    expect(res.status).toBe(200);
    expect(cookieMap(res).fl_rt).toBeUndefined();
    AuthRefreshResponseSchema.parse(await res.json());

    // After the interval it rotates again.
    const third = await refreshSession(
      db,
      cookie(next),
      t0 + ROTATION_MIN_INTERVAL_MS + 1,
    );
    expect(third.type).toBe("rotated");
    expect(writes).toEqual(["UPDATE", "UPDATE"]);
  });

  it("audit #6: the rate-limit binding caps refreshes per session across IPs", async () => {
    const { session } = await signIn("discord");
    const statuses: number[] = [];
    for (let i = 0; i < 21; i++) {
      // A fresh IP each time, so only the per-session key can refuse it.
      statuses.push((await refresh(session)).status);
    }
    expect(statuses.slice(0, 20).every((s) => s === 200)).toBe(true);
    expect(statuses[20]).toBe(429);
  });

  it("audit #6: the rate-limit binding caps one IP across isolates", async () => {
    expect(env.AUTH_RATE_LIMITER).toBeDefined();
    const ip = freshIp();
    const req = () =>
      new Request(`${BASE}/papi/auth/refresh`, {
        method: "POST",
        headers: { "cf-connecting-ip": ip },
      });
    // A new isolate limiter per call: what spreading requests over isolates does.
    const results: number[] = [];
    for (let i = 0; i < 21; i++) {
      results.push(
        await limitAuth(env, new IsolateRateLimiter(20, 60_000), req()).then(
          () => 200,
          (e: { status?: number }) => e.status ?? 500,
        ),
      );
    }
    expect(results.slice(0, 20).every((s) => s === 200)).toBe(true);
    expect(results[20]).toBe(429);
  });

  it("puts the user's current role in the JWT", async () => {
    const du = newDiscordUser();
    const { session } = await signIn("discord");
    await env.DB.prepare(`UPDATE users SET role = 'admin' WHERE id = ?`)
      .bind((await identityUser("discord", du.id))!.id)
      .run();
    const res = await refresh(session);
    const { jwt } = AuthRefreshResponseSchema.parse(await res.json());
    const v = await verifyToken(env, jwt);
    expect(v.type === "success" && v.claims?.role).toBe("admin");
  });
});

describe("audit #6: sessions per user", () => {
  it(`keeps at most ${MAX_SESSIONS_PER_USER} sessions, dropping the oldest`, async () => {
    const du = newDiscordUser();
    const first = await signIn("discord");
    // Make the first session clearly the oldest.
    await env.DB.prepare(`UPDATE sessions SET created_at = 1 WHERE id = ?`)
      .bind(first.session.split(".")[0])
      .run();
    const rest: string[] = [];
    for (let i = 0; i < MAX_SESSIONS_PER_USER; i++) {
      rest.push((await signIn("discord")).session);
    }
    const user = (await identityUser("discord", du.id))!;
    const n = await env.DB.prepare(
      `SELECT count(*) AS n FROM sessions WHERE user_id = ?`,
    )
      .bind(user.id)
      .first<{ n: number }>();
    expect(n?.n).toBe(MAX_SESSIONS_PER_USER);
    expect((await refresh(first.session)).status).toBe(401);
    expect((await refresh(rest[rest.length - 1])).status).toBe(200);
  });
});

describe("POST /auth/logout and /auth/revoke", () => {
  function post(
    path: string,
    cookie: string | null,
    origin: string | null = ORIGIN,
  ) {
    const headers: Record<string, string> = {};
    if (cookie !== null) headers.cookie = `fl_rt=${cookie}`;
    if (origin !== null) headers.origin = origin;
    return call(path, { method: "POST", headers });
  }

  it("logout ends this session only", async () => {
    const du = newDiscordUser();
    const a = await signIn("discord");
    const b = await signIn("discord");
    expect(await identityUser("discord", du.id)).not.toBeNull();
    expect(
      (await post("/papi/auth/logout", a.session, "https://evil.example"))
        .status,
    ).toBe(403);
    const res = await post("/papi/auth/logout", a.session);
    expect(res.status).toBe(204);
    expect(cookieMap(res).fl_rt.attrs).toContain("Max-Age=0");
    expect((await refresh(a.session)).status).toBe(401);
    expect((await refresh(b.session)).status).toBe(200);
    // Idempotent without a session.
    expect((await post("/papi/auth/logout", null)).status).toBe(204);
  });

  it("revoke ends every session of the user", async () => {
    newDiscordUser();
    const a = await signIn("discord");
    const b = await signIn("discord");
    const other = await signIn("google");
    expect((await post("/papi/auth/revoke", a.session, null)).status).toBe(403);
    expect((await post("/papi/auth/revoke", a.session)).status).toBe(204);
    expect((await refresh(a.session)).status).toBe(401);
    expect((await refresh(b.session)).status).toBe(401);
    expect((await refresh(other.session)).status).toBe(200);
  });

  it("a forged secret cannot log someone out", async () => {
    const a = await signIn("discord");
    const id = a.session.split(".")[0];
    await post("/papi/auth/logout", `${id}.${"Q".repeat(43)}`);
    expect((await refresh(a.session)).status).toBe(200);
  });
});

describe("guards on unrelated accounts", () => {
  it("an access token for a deleted user cannot mint a link", async () => {
    const u = await createUser();
    const token = await tokenFor(u);
    await env.DB.prepare(`UPDATE users SET deleted_at = 1 WHERE id = ?`)
      .bind(u.id)
      .run();
    const res = await call(`/papi/auth/link/google`, {
      headers: authHeaders(token),
    });
    // The URL is minted, but the login step needs a live session of the user.
    const url = new URL(((await res.json()) as { url: string }).url);
    const start = await startLogin("google", {
      link: url.searchParams.get("link")!,
    });
    expect(start.location.hash).toBe("#link=error");
  });
});
