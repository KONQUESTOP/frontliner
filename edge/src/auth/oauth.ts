// The OAuth2 login and link flow (§4.2): authorization code + state + PKCE
// (+ a separate nonce for Google), with the state kept in a stateless,
// HMAC-signed, 10-minute cookie (no D1 write until the callback).
//
// Every outcome is a 302 back to the validated redirect_uri, with the result
// in the fragment the client reads (`#login=cancel|error|deleted`,
// `#link=<provider>|already_linked|error`). Nothing about why a sign-in
// failed is revealed beyond that.

import {
  type OAuthProvider,
  OAuthProviderSchema,
} from "@openfront/shared/FrontlinerApiSchemas";
import { bytesToBase64url, randomToken } from "../core/db";
import { grantWelcomeBonus } from "../core/economy/welcome";
import {
  discordBlockHash,
  discordBlockStatement,
  deviceHash,
  evaluateVerification,
  isLoopbackIp,
  networkRiskStatement,
  recheckLinks,
  recordSignalsStatements,
  recordsIpSignal,
} from "../core/verification";
import { allowedOrigins, type Env, isDev, jwtIssuer } from "../env";
import {
  clientIp,
  hashIp,
  HttpError,
  ipGroup,
  IsolateRateLimiter,
  limitAuth,
  type RequestContext,
  timingSafeEqual,
} from "../http";
import { linkIdentity, signInWithProfile } from "./accounts";
import {
  clearCookie,
  deviceId,
  OAUTH_COOKIE,
  OAUTH_COOKIE_MAX_AGE_S,
  OAUTH_COOKIE_PATH,
  readCookie,
  serializeCookie,
  SESSION_COOKIE,
  sessionCookie,
  signBlob,
  verifyBlob,
} from "./cookies";
import { discordAuthorizeUrl, discordProfile } from "./discord";
import { googleAuthorizeUrl, googleProfile } from "./google";
import type { ProviderProfile } from "./providers";
import {
  authenticateSession,
  newSessionStatement,
  parseSessionCookie,
  pruneSessionsStatement,
} from "./sessions";

const OAUTH_PURPOSE = "oauth";
const LINK_PURPOSE = "link";
export const LINK_TOKEN_TTL_MS = 5 * 60_000;

/** §5.7: /auth/* 20 per minute per IP, per isolate (best effort). */
export const authLimiter = new IsolateRateLimiter(20, 60_000);

export interface OAuthStateCookie {
  state: string;
  verifier: string;
  nonce?: string;
  redirect_uri: string;
  provider: OAuthProvider;
  link_uid?: string;
  exp: number;
}

interface LinkToken {
  uid: string;
  p: OAuthProvider;
  exp: number;
}

export function parseProvider(raw: string | undefined): OAuthProvider | null {
  const p = OAuthProviderSchema.safeParse(raw);
  return p.success ? p.data : null;
}

/** The redirect target: same origin as PUBLIC_ORIGIN (or the dev origin), else PUBLIC_ORIGIN/. */
export function safeRedirectUri(env: Env, raw: string | null): string {
  const fallback = new URL(env.PUBLIC_ORIGIN).origin + "/";
  if (!raw) return fallback;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return fallback;
  }
  if (u.username || u.password) return fallback;
  return allowedOrigins(env).includes(u.origin) ? u.toString() : fallback;
}

/** `uri` with `key=value` set in its fragment, keeping the other fragment params. */
export function withFragment(uri: string, key: string, value: string): string {
  const u = new URL(uri);
  const params = new URLSearchParams(u.hash.replace(/^#/, ""));
  params.delete("login");
  params.delete("link");
  params.set(key, value);
  u.hash = params.toString();
  return u.toString();
}

async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  return bytesToBase64url(new Uint8Array(digest));
}

function redirect(location: string, cookies: string[] = []): Response {
  const headers = new Headers({
    location,
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
  });
  for (const c of cookies) headers.append("set-cookie", c);
  return new Response(null, { status: 302, headers });
}

export function providerConfigured(env: Env, provider: OAuthProvider): boolean {
  return provider === "discord"
    ? !!env.DISCORD_CLIENT_ID && !!env.DISCORD_CLIENT_SECRET
    : !!env.GOOGLE_CLIENT_ID && !!env.GOOGLE_CLIENT_SECRET;
}

// --- Link tokens ---------------------------------------------------------------------

export function mintLinkToken(
  env: Env,
  userId: string,
  provider: OAuthProvider,
  now: number = Date.now(),
): Promise<string> {
  return signBlob(env.COOKIE_SECRET, LINK_PURPOSE, {
    uid: userId,
    p: provider,
    exp: now + LINK_TOKEN_TTL_MS,
  });
}

/** GET /papi/auth/link/:provider: `{url}` to navigate to (Bearer checked by the route). */
export async function linkStartUrl(
  env: Env,
  userId: string,
  provider: OAuthProvider,
  redirectUri: string | null,
  now: number = Date.now(),
): Promise<string> {
  const q = new URLSearchParams({
    redirect_uri: safeRedirectUri(env, redirectUri),
    link: await mintLinkToken(env, userId, provider, now),
  });
  return `${jwtIssuer(env)}/auth/login/${provider}?${q.toString()}`;
}

// --- GET /papi/auth/login/:provider ---------------------------------------------------

/**
 * Both endpoints are top-level browser navigations, so a thrown error (a D1
 * failure, the per-IP limiter's 429, ...) must still land the player back on
 * the game with `#login=error` / `#link=error` instead of a bare JSON page
 * (§4.2 step 5). Only an unknown provider stays a 404.
 */
function isNotFound(e: unknown): boolean {
  return e instanceof HttpError && e.status === 404;
}

export async function startLogin(c: RequestContext): Promise<Response> {
  const redirectUri = safeRedirectUri(
    c.env,
    c.url.searchParams.get("redirect_uri"),
  );
  const linkParam = c.url.searchParams.get("link");
  const resultKey = linkParam !== null ? "link" : "login";
  try {
    return await startLoginInner(c, redirectUri, linkParam, resultKey);
  } catch (e) {
    if (isNotFound(e)) throw e;
    if (!(e instanceof HttpError && e.status === 429)) {
      console.warn("oauth login start failed", e);
    }
    return redirect(withFragment(redirectUri, resultKey, "error"));
  }
}

async function startLoginInner(
  c: RequestContext,
  redirectUri: string,
  linkParam: string | null,
  resultKey: "link" | "login",
): Promise<Response> {
  const { env } = c;
  const provider = parseProvider(c.params.provider);
  if (!provider) throw new HttpError(404, "not_found");
  await limitAuth(env, authLimiter, c.req);
  const now = Date.now();

  if (!providerConfigured(env, provider)) {
    return redirect(withFragment(redirectUri, resultKey, "error"));
  }

  let linkUid: string | undefined;
  if (linkParam !== null) {
    const token = await verifyBlob<LinkToken>(
      env.COOKIE_SECRET,
      LINK_PURPOSE,
      linkParam,
      now,
    );
    // The link must also come from the browser that holds a session of that
    // account: a leaked link URL is useless anywhere else.
    const session = await authenticateSession(
      env.DB,
      parseSessionCookie(readCookie(c.req, SESSION_COOKIE)),
      now,
    );
    if (
      !token ||
      token.p !== provider ||
      !session ||
      session.user_id !== token.uid
    ) {
      return redirect(withFragment(redirectUri, "link", "error"));
    }
    linkUid = token.uid;
  }

  const state = randomToken(32);
  const verifier = randomToken(32);
  const challenge = await pkceChallenge(verifier);
  const nonce = provider === "google" ? randomToken(32) : undefined;
  const cookie: OAuthStateCookie = {
    state,
    verifier,
    ...(nonce ? { nonce } : {}),
    redirect_uri: redirectUri,
    provider,
    ...(linkUid ? { link_uid: linkUid } : {}),
    exp: now + OAUTH_COOKIE_MAX_AGE_S * 1000,
  };
  const value = await signBlob(env.COOKIE_SECRET, OAUTH_PURPOSE, { ...cookie });
  const location =
    provider === "discord"
      ? discordAuthorizeUrl(env, { state, challenge })
      : googleAuthorizeUrl(env, { state, challenge, nonce: nonce as string });
  const device = deviceId(env, c.req);
  return redirect(location, [
    serializeCookie(env, OAUTH_COOKIE, value, {
      path: OAUTH_COOKIE_PATH,
      maxAge: OAUTH_COOKIE_MAX_AGE_S,
    }),
    ...(device.setCookie ? [device.setCookie] : []),
  ]);
}

// --- GET /papi/auth/callback/:provider -------------------------------------------------

const isLoopback = isLoopbackIp;

/**
 * Account verification after a successful sign-in or link: records the
 * anti-alt signals (ip group, device id hash) and the network risk, re-checks
 * a verified account whose signals changed, applies a Discord block and
 * runs the checks. Discord's email-verified flag is passed only from a
 * Discord callback. Never fails the sign-in. Returns whether the signals
 * were recorded (the welcome bonus waits for them).
 */
export async function verifyAtSignIn(
  env: Env,
  req: Request,
  userId: string,
  profile: ProviderProfile,
  device: string,
  now: number,
): Promise<boolean> {
  let recorded = false;
  try {
    const ip = clientIp(req);
    const db = env.DB;
    const stmts = recordSignalsStatements(
      db,
      userId,
      {
        ipGroup: recordsIpSignal(env, ip) ? await ipGroup(env, ip) : null,
        deviceHash: await deviceHash(env, device),
      },
      now,
    );
    const nSignals = stmts.length;
    const risk = networkRiskStatement(db, userId, req);
    if (risk) stmts.push(risk);
    if (profile.provider === "discord") {
      stmts.push(
        discordBlockStatement(
          db,
          userId,
          await discordBlockHash(env, profile.providerUserId),
          now,
        ),
      );
    }
    const res = await db.batch(stmts);
    recorded = true;
    // A verified account seen with a new signal: re-check its links.
    if (res.slice(0, nSignals).some((r) => (r.meta?.changes ?? 0) > 0)) {
      await recheckLinks(db, [userId], now);
    }
    await evaluateVerification(db, userId, now, {
      emailVerified:
        profile.provider === "discord"
          ? profile.emailVerified === true
          : undefined,
      touch: true,
    });
  } catch (e) {
    console.warn("verification at sign-in failed", e);
  }
  return recorded;
}

export async function handleCallback(c: RequestContext): Promise<Response> {
  const clear = clearCookie(c.env, OAUTH_COOKIE, OAUTH_COOKIE_PATH);
  // Where a thrown error sends the player; refined once the state cookie is read.
  const target = {
    back: safeRedirectUri(c.env, null),
    key: "login" as "login" | "link",
  };
  try {
    return await handleCallbackInner(c, clear, target);
  } catch (e) {
    if (!(e instanceof HttpError && e.status === 429)) {
      console.warn("oauth callback failed", c.params.provider, e);
    }
    return redirect(withFragment(target.back, target.key, "error"), [clear]);
  }
}

async function handleCallbackInner(
  c: RequestContext,
  clear: string,
  target: { back: string; key: "login" | "link" },
): Promise<Response> {
  const { env, url, req } = c;
  const now = Date.now();
  const provider = parseProvider(c.params.provider);
  const st = await verifyBlob<OAuthStateCookie>(
    env.COOKIE_SECRET,
    OAUTH_PURPOSE,
    readCookie(req, OAUTH_COOKIE),
    now,
  );
  if (!st || !provider) {
    return redirect(
      withFragment(safeRedirectUri(env, null), "login", "error"),
      [clear],
    );
  }
  const back = safeRedirectUri(env, st.redirect_uri);
  const key = st.link_uid ? "link" : "login";
  target.back = back;
  target.key = key;
  // Checked after the cookie is read, so a limited player still goes back
  // to the page they came from (the one-time code is lost either way).
  await limitAuth(env, authLimiter, req);
  const finish = (value = "error") =>
    redirect(withFragment(back, key, value), [clear]);

  if (st.provider !== provider) return finish();
  const providerError = url.searchParams.get("error");
  if (providerError !== null) {
    return finish(providerError === "access_denied" ? "cancel" : "error");
  }
  const state = url.searchParams.get("state") ?? "";
  if (!timingSafeEqual(state, st.state)) return finish();
  const code = url.searchParams.get("code");
  if (!code || code.length > 2048) return finish();
  if (!providerConfigured(env, provider)) return finish();

  let profile: ProviderProfile;
  try {
    profile =
      provider === "discord"
        ? await discordProfile(env, { code, verifier: st.verifier })
        : await googleProfile(env, {
            code,
            verifier: st.verifier,
            nonce: st.nonce ?? "",
          });
  } catch (e) {
    console.warn("oauth callback failed", provider, e);
    return finish();
  }

  const device = deviceId(env, req);
  const deviceCookies = device.setCookie ? [device.setCookie] : [];

  if (st.link_uid) {
    const result = await linkIdentity(env.DB, st.link_uid, profile, now);
    if (result !== "linked") return finish(result);
    if (await verifyAtSignIn(env, req, st.link_uid, profile, device.id, now)) {
      await grantWelcomeBonus(env.DB, st.link_uid, now);
    }
    return redirect(withFragment(back, key, provider), [
      clear,
      ...deviceCookies,
    ]);
  }

  const ip = clientIp(req);
  const result = await signInWithProfile(env.DB, profile, {
    now,
    ipHash: isDev(env) && isLoopback(ip) ? null : await hashIp(env, ip),
  });
  if (result.type === "deleted") return finish("deleted");
  if (result.type !== "ok") return finish();

  const { session, stmt } = await newSessionStatement(env.DB, {
    userId: result.user.id,
    provider,
    now,
    userAgent: req.headers.get("user-agent"),
  });
  await env.DB.batch([stmt, pruneSessionsStatement(env.DB, result.user.id)]);
  // The welcome bonus only after this request's signals are recorded, so a
  // new alt is already linked when it is decided.
  if (await verifyAtSignIn(env, req, result.user.id, profile, device.id, now)) {
    await grantWelcomeBonus(env.DB, result.user.id, now);
  }
  return redirect(back, [
    clear,
    sessionCookie(env, session.id, session.secret),
    ...deviceCookies,
  ]);
}
