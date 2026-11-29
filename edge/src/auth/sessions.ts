// Refresh sessions (§4.2 step 4, §4.3): one D1 row per signed-in browser,
// the fl_rt cookie `<id>.<secret>` holds the only copy of the secret, and D1
// keeps sha256(secret). A refresh rotates the secret at most once per
// ROTATION_MIN_INTERVAL_MS (audit #6: a scripted refresh loop must not turn
// into one D1 write per request); the previous hash stays valid for
// ROTATION_GRACE_MS so two tabs refreshing at once both get a JWT. Any other
// mismatch is treated as a stolen cookie and kills the session.

import {
  first,
  randomToken,
  type SessionRow,
  sha256Hex,
  type UserRow,
} from "../core/db";
import { SESSION_MAX_AGE_S } from "./cookies";

export const ROTATION_GRACE_MS = 30_000;
/** Audit #6: a session rotated less than this long ago is not rotated again. */
export const ROTATION_MIN_INTERVAL_MS = 60_000;
/** Audit #6: live sessions kept per user; a new login drops the oldest beyond it. */
export const MAX_SESSIONS_PER_USER = 10;
export const SESSION_TTL_MS = SESSION_MAX_AGE_S * 1000;

/** `<id>.<secret>` from the cookie, or null when it is not that shape. */
export function parseSessionCookie(
  value: string | null,
): { id: string; secret: string } | null {
  if (!value) return null;
  const m = /^([A-Za-z0-9_-]{16,64})\.([A-Za-z0-9_-]{16,128})$/.exec(value);
  return m ? { id: m[1], secret: m[2] } : null;
}

export interface NewSession {
  id: string;
  secret: string;
}

/** The statement that creates a session (callers add it to their batch). */
export async function newSessionStatement(
  db: D1Database,
  args: {
    userId: string;
    provider: string;
    now: number;
    userAgent: string | null;
  },
): Promise<{ session: NewSession; stmt: D1PreparedStatement }> {
  const session = { id: randomToken(16), secret: randomToken(32) };
  const stmt = db
    .prepare(
      `INSERT INTO sessions (id, user_id, provider, secret_hash, created_at, expires_at, user_agent)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      session.id,
      args.userId,
      args.provider,
      await sha256Hex(session.secret),
      args.now,
      args.now + SESSION_TTL_MS,
      args.userAgent ? args.userAgent.slice(0, 256) : null,
    );
  return { session, stmt };
}

/**
 * Deletes the user's oldest sessions beyond MAX_SESSIONS_PER_USER (audit #6).
 * Batched after the INSERT, so the new session always survives.
 */
export function pruneSessionsStatement(
  db: D1Database,
  userId: string,
): D1PreparedStatement {
  return db
    .prepare(
      `DELETE FROM sessions
        WHERE user_id = ?1
          AND id NOT IN (SELECT id FROM sessions WHERE user_id = ?1
                          ORDER BY created_at DESC, id DESC LIMIT ?2)`,
    )
    .bind(userId, MAX_SESSIONS_PER_USER);
}

export type RefreshOutcome =
  /** Rotated: set the new cookie. */
  | {
      type: "rotated";
      user: UserRow;
      provider: string;
      cookie: NewSession;
    }
  /** The previous secret inside the grace window: a JWT, no new cookie. */
  | { type: "grace"; user: UserRow; provider: string }
  /** The current secret, rotated < ROTATION_MIN_INTERVAL_MS ago: a JWT, no write. */
  | { type: "fresh"; user: UserRow; provider: string }
  /** 401 and clear the cookie. `theft` = the session was deleted. */
  | {
      type: "rejected";
      reason: "missing" | "expired" | "theft" | "user";
    };

/**
 * The refresh-token exchange. Never throws on bad input; D1 failures
 * propagate (the router answers 500 and the client retries later).
 */
export async function refreshSession(
  db: D1Database,
  cookie: { id: string; secret: string } | null,
  now: number = Date.now(),
): Promise<RefreshOutcome> {
  if (!cookie) return { type: "rejected", reason: "missing" };
  const row = await first<SessionRow>(
    db,
    `SELECT * FROM sessions WHERE id = ?`,
    cookie.id,
  );
  if (!row) return { type: "rejected", reason: "missing" };
  if (row.expires_at <= now) {
    await db.prepare(`DELETE FROM sessions WHERE id = ?`).bind(row.id).run();
    return { type: "rejected", reason: "expired" };
  }
  const user = await first<UserRow>(
    db,
    `SELECT * FROM users WHERE id = ?`,
    row.user_id,
  );
  if (!user || user.deleted_at !== null || user.role === "banned") {
    await db.prepare(`DELETE FROM sessions WHERE id = ?`).bind(row.id).run();
    return { type: "rejected", reason: "user" };
  }

  const hash = await sha256Hex(cookie.secret);
  if (hash === row.secret_hash) {
    if (
      row.rotated_at !== null &&
      now - row.rotated_at < ROTATION_MIN_INTERVAL_MS
    ) {
      return { type: "fresh", user, provider: row.provider };
    }
    const next = randomToken(32);
    const res = await db
      .prepare(
        `UPDATE sessions
            SET prev_secret_hash = secret_hash, secret_hash = ?, rotated_at = ?, expires_at = ?
          WHERE id = ? AND secret_hash = ?`,
      )
      .bind(await sha256Hex(next), now, now + SESSION_TTL_MS, row.id, hash)
      .run();
    if ((res.meta?.changes ?? 0) === 1) {
      return {
        type: "rotated",
        user,
        provider: row.provider,
        cookie: { id: row.id, secret: next },
      };
    }
    // A parallel refresh rotated first: our secret is now the previous one.
    const again = await first<SessionRow>(
      db,
      `SELECT * FROM sessions WHERE id = ?`,
      row.id,
    );
    if (
      again &&
      again.prev_secret_hash === hash &&
      again.rotated_at !== null &&
      now - again.rotated_at < ROTATION_GRACE_MS
    ) {
      return { type: "grace", user, provider: row.provider };
    }
    return { type: "rejected", reason: "missing" };
  }
  if (
    row.prev_secret_hash !== null &&
    hash === row.prev_secret_hash &&
    row.rotated_at !== null &&
    now - row.rotated_at < ROTATION_GRACE_MS
  ) {
    return { type: "grace", user, provider: row.provider };
  }
  // A secret this session never had, or an old one replayed: theft.
  await db.prepare(`DELETE FROM sessions WHERE id = ?`).bind(row.id).run();
  return { type: "rejected", reason: "theft" };
}

/**
 * The live session the cookie proves (current or grace-window previous
 * secret), without rotating it. Used by logout/revoke and the link flow.
 */
export async function authenticateSession(
  db: D1Database,
  cookie: { id: string; secret: string } | null,
  now: number = Date.now(),
): Promise<SessionRow | null> {
  if (!cookie) return null;
  const row = await first<SessionRow>(
    db,
    `SELECT * FROM sessions WHERE id = ?`,
    cookie.id,
  );
  if (!row || row.expires_at <= now) return null;
  const hash = await sha256Hex(cookie.secret);
  if (hash === row.secret_hash) return row;
  if (
    row.prev_secret_hash === hash &&
    row.rotated_at !== null &&
    now - row.rotated_at < ROTATION_GRACE_MS
  ) {
    return row;
  }
  return null;
}

/** Deletes expired sessions (WP3's cron may call this). */
export function deleteExpiredSessionsStatement(
  db: D1Database,
  now: number,
): D1PreparedStatement {
  return db.prepare(`DELETE FROM sessions WHERE expires_at <= ?`).bind(now);
}
