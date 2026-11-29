// The host-panel lock: a second factor on top of the admin role for the
// tournament host actions (routes/tournamentMatches.ts) and the organiser
// actions (routes/tournaments.ts admin paths).
//
// An admin ACCOUNT unlocks with the host password (HOST_PANEL_PASSWORD_HASH,
// auth/hostPassword.ts) and gets the fl_host cookie: HttpOnly, Secure,
// SameSite=Strict, Path=/papi, holding a blob signed with COOKIE_SECRET
// (auth/cookies.ts signBlob) that names the account and expires after 12 h.
// The blob also carries a tag of the current password hash, so setting a new
// password (or removing it) ends every open session. Requests made with the
// ADMIN_API_KEY (scripts) need no cookie. Without the secret, unlock answers
// 503 and no session verifies (fail closed).
//
// Failed tries are counted per account + client IP (/56 for IPv6) in D1
// (host_unlock_attempts): 5 in a 15-minute window lock that key until the
// window ends. The try is counted before the password is checked, so parallel
// requests cannot slip extra guesses past the count.

import {
  clearCookie,
  hmacB64url,
  readCookie,
  serializeCookie,
  signBlob,
  verifyBlob,
} from "../auth/cookies";
import {
  parseHostPasswordHash,
  verifyHostPassword,
} from "../auth/hostPassword";
import type { Env } from "../env";
import {
  type AdminPrincipal,
  clientIp,
  HttpError,
  ipLimitKey,
  type RequestContext,
  requireAdmin,
  saltedHash,
} from "../http";
import { first } from "./db";

export const HOST_COOKIE = "fl_host";
export const HOST_COOKIE_PATH = "/papi";
export const HOST_SESSION_MS = 12 * 3600 * 1000;
export const HOST_MAX_FAILURES = 5;
export const HOST_LOCK_WINDOW_MS = 15 * 60 * 1000;
const PURPOSE = "host-session";

type HostEnv = Pick<
  Env,
  "COOKIE_SECRET" | "HOST_PANEL_PASSWORD_HASH" | "GAME_ENV" | "PUBLIC_ORIGIN"
>;

interface HostBlob {
  uid: string;
  /** Tag of the password hash the session was opened with. */
  pw: string;
  exp: number;
}

/** True when a usable password hash is configured. */
export function hostPasswordConfigured(
  env: Pick<Env, "HOST_PANEL_PASSWORD_HASH">,
): boolean {
  return parseHostPasswordHash(env.HOST_PANEL_PASSWORD_HASH) !== null;
}

/** A short keyed tag of the stored hash (never the hash itself). */
async function passwordTag(env: HostEnv): Promise<string | null> {
  const stored = env.HOST_PANEL_PASSWORD_HASH?.trim();
  if (!stored || !env.COOKIE_SECRET) return null;
  return (await hmacB64url(env.COOKIE_SECRET, `host-pw:${stored}`)).slice(
    0,
    22,
  );
}

/** A signed session blob for the account (tests mint cookies with it). */
export async function mintHostSession(
  env: HostEnv,
  userId: string,
  now: number = Date.now(),
): Promise<{ token: string; expiresAt: number }> {
  const pw = await passwordTag(env);
  if (pw === null || !hostPasswordConfigured(env)) {
    throw new HttpError(
      503,
      "host_password_not_configured",
      "host password not configured",
    );
  }
  const expiresAt = now + HOST_SESSION_MS;
  const token = await signBlob(env.COOKIE_SECRET, PURPOSE, {
    uid: userId,
    pw,
    exp: expiresAt,
  });
  return { token, expiresAt };
}

/**
 * The expiry of the request's host session for `userId`, or null when there
 * is none: missing, tampered, expired, minted for another account, or for an
 * older (or removed) password.
 */
export async function hostSessionExpiry(
  env: HostEnv,
  req: Request,
  userId: string,
  now: number = Date.now(),
): Promise<number | null> {
  if (!hostPasswordConfigured(env)) return null;
  const blob = await verifyBlob<HostBlob>(
    env.COOKIE_SECRET,
    PURPOSE,
    readCookie(req, HOST_COOKIE),
    now,
  );
  if (!blob || blob.uid !== userId) return null;
  const pw = await passwordTag(env);
  if (pw === null || blob.pw !== pw) return null;
  return blob.exp;
}

export function hostCookie(env: HostEnv, token: string): string {
  return serializeCookie(env, HOST_COOKIE, token, {
    path: HOST_COOKIE_PATH,
    maxAge: Math.floor(HOST_SESSION_MS / 1000),
    sameSite: "Strict",
  });
}

export function clearHostCookie(env: HostEnv): string {
  return clearCookie(env, HOST_COOKIE, HOST_COOKIE_PATH, "Strict");
}

/**
 * Host actions: requireAdmin (401 / 403 as before), then, for an account, an
 * open host session (403 `host_locked`). The ADMIN_API_KEY passes as is.
 */
export async function requireHost(c: RequestContext): Promise<AdminPrincipal> {
  const p = await requireAdmin(c);
  if (p.kind === "api_key") return p;
  const exp = await hostSessionExpiry(c.env, c.req, p.userId);
  if (exp === null) throw new HttpError(403, "host_locked");
  return p;
}

/** The admin account behind the request; the API key is refused. */
export async function requireAdminAccount(c: RequestContext): Promise<string> {
  const p = await requireAdmin(c);
  if (p.kind !== "user") throw new HttpError(403, "account_only");
  return p.userId;
}

// --- Unlock ---------------------------------------------------------------------------

async function attemptKey(
  env: Pick<Env, "IP_HASH_SALT">,
  userId: string,
  req: Request,
): Promise<string> {
  return saltedHash(
    env.IP_HASH_SALT,
    `host:${userId}:${ipLimitKey(clientIp(req))}`,
  );
}

/**
 * Checks the password for an admin account and returns a fresh session, or
 * throws: 503 not configured, 401 `bad_password` {remaining}, 429
 * `host_unlock_locked` {retryAt}.
 */
export async function unlockHost(
  env: HostEnv & Pick<Env, "DB" | "IP_HASH_SALT">,
  req: Request,
  userId: string,
  password: string,
  now: number = Date.now(),
): Promise<{ token: string; expiresAt: number }> {
  const stored = parseHostPasswordHash(env.HOST_PANEL_PASSWORD_HASH);
  if (stored === null || !env.COOKIE_SECRET) {
    throw new HttpError(
      503,
      "host_password_not_configured",
      "host password not configured",
    );
  }
  const key = await attemptKey(env, userId, req);
  // Count this try first (a fresh window once the old one has ended).
  const row = await first<{ failures: number; window_start: number }>(
    env.DB,
    `INSERT INTO host_unlock_attempts (key, window_start, failures)
       VALUES (?1, ?2, 1)
     ON CONFLICT (key) DO UPDATE SET
       failures = CASE WHEN window_start <= ?2 - ?3 THEN 1 ELSE failures + 1 END,
       window_start = CASE WHEN window_start <= ?2 - ?3 THEN ?2 ELSE window_start END
     RETURNING failures, window_start`,
    key,
    now,
    HOST_LOCK_WINDOW_MS,
  );
  const failures = row?.failures ?? HOST_MAX_FAILURES + 1;
  const retryAt = (row?.window_start ?? now) + HOST_LOCK_WINDOW_MS;
  if (failures > HOST_MAX_FAILURES) {
    throw new HttpError(429, "host_unlock_locked", undefined, { retryAt });
  }
  if (!(await verifyHostPassword(stored, password))) {
    const remaining = HOST_MAX_FAILURES - failures;
    if (remaining <= 0) {
      throw new HttpError(429, "host_unlock_locked", undefined, { retryAt });
    }
    throw new HttpError(401, "bad_password", undefined, { remaining });
  }
  await env.DB.prepare(`DELETE FROM host_unlock_attempts WHERE key = ?`)
    .bind(key)
    .run();
  return mintHostSession(env, userId, now);
}
