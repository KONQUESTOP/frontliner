// Accounts behind an OAuth identity (§4.2 step 3). An identity is
// (provider, provider_user_id); a user has at most one identity per provider.
// Accounts are never merged by email.

import {
  currentSeason,
  first,
  type IdentityRow,
  isConstraintError,
  newPublicId,
  newUserId,
  type UserRow,
} from "../core/db";
import type { ProviderProfile } from "./providers";
import { defaultUsername } from "./username";

/** §5.7: at most this many new accounts per IP hash per UTC-rolling day. */
export const MAX_NEW_USERS_PER_IP_PER_DAY = 3;
const DAY_MS = 86_400_000;

export type SignInResult =
  | { type: "ok"; user: UserRow; created: boolean }
  | { type: "banned" }
  | { type: "deleted" }
  | { type: "limit" };

function identityFieldsStatement(
  db: D1Database,
  p: ProviderProfile,
): D1PreparedStatement {
  // email: keep the stored one when the provider no longer vouches for it.
  return db
    .prepare(
      `UPDATE identities
          SET email = coalesce(?, email), display_name = ?, avatar = ?, discriminator = ?
        WHERE provider = ? AND provider_user_id = ?`,
    )
    .bind(
      p.email,
      p.displayName,
      p.avatar,
      p.discriminator,
      p.provider,
      p.providerUserId,
    );
}

async function userForIdentity(
  db: D1Database,
  p: ProviderProfile,
): Promise<UserRow | null> {
  return first<UserRow>(
    db,
    `SELECT u.* FROM identities i JOIN users u ON u.id = i.user_id
      WHERE i.provider = ? AND i.provider_user_id = ?`,
    p.provider,
    p.providerUserId,
  );
}

/**
 * Signs in the identity's account, creating one (users, identities, wallets,
 * bp_progress in one batch) the first time. `ipHash` null skips the per-IP
 * sign-up limit (loopback in dev).
 */
export async function signInWithProfile(
  db: D1Database,
  p: ProviderProfile,
  opts: { now: number; ipHash: string | null },
): Promise<SignInResult> {
  const { now } = opts;
  for (let attempt = 0; attempt < 2; attempt++) {
    const existing = await userForIdentity(db, p);
    if (existing) {
      if (existing.deleted_at !== null) return { type: "deleted" };
      if (existing.role === "banned") return { type: "banned" };
      await db.batch([
        identityFieldsStatement(db, p),
        db
          .prepare(`UPDATE users SET last_login_at = ? WHERE id = ?`)
          .bind(now, existing.id),
      ]);
      return {
        type: "ok",
        user: { ...existing, last_login_at: now },
        created: false,
      };
    }

    const id = newUserId();
    const publicId = newPublicId();
    const season = await currentSeason(db, now);
    const username = defaultUsername(p.suggestedUsername);
    const exists = `EXISTS (SELECT 1 FROM users WHERE id = ?)`;
    const stmts = [
      db
        .prepare(
          `INSERT INTO users (id, public_id, username, role, created_at, last_login_at, created_ip_hash)
           SELECT ?1, ?2, ?3, 'user', ?4, ?4, ?5
            WHERE ?5 IS NULL
               OR (SELECT count(*) FROM users
                    WHERE created_ip_hash = ?5 AND created_at > ?4 - ${DAY_MS}) < ${MAX_NEW_USERS_PER_IP_PER_DAY}`,
        )
        .bind(id, publicId, username, now, opts.ipHash),
      db
        .prepare(
          `INSERT INTO identities (provider, provider_user_id, user_id, email, display_name, avatar, discriminator, linked_at)
           SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE ${exists}`,
        )
        .bind(
          p.provider,
          p.providerUserId,
          id,
          p.email,
          p.displayName,
          p.avatar,
          p.discriminator,
          now,
          id,
        ),
      db
        .prepare(`INSERT INTO wallets (user_id) SELECT ? WHERE ${exists}`)
        .bind(id, id),
      db
        .prepare(
          `INSERT INTO bp_progress (user_id, season_id) SELECT ?, ? WHERE ${exists}
           ON CONFLICT DO NOTHING`,
        )
        .bind(id, season.id, id),
    ];
    let inserted: number;
    try {
      const res = await db.batch(stmts);
      inserted = res[0].meta?.changes ?? 0;
    } catch (e) {
      // Two first sign-ins of one identity raced: the other one won.
      if (attempt === 0 && isConstraintError(e)) continue;
      throw e;
    }
    if (inserted === 0) return { type: "limit" };
    const user = await first<UserRow>(
      db,
      `SELECT * FROM users WHERE id = ?`,
      id,
    );
    if (!user) throw new Error("new user vanished");
    return { type: "ok", user, created: true };
  }
  throw new Error("sign-in did not settle");
}

export type LinkResult = "linked" | "already_linked" | "error";

/** Adds the identity to an existing account (§4.2 link flow). */
export async function linkIdentity(
  db: D1Database,
  userId: string,
  p: ProviderProfile,
  now: number,
): Promise<LinkResult> {
  const user = await first<UserRow>(
    db,
    `SELECT * FROM users WHERE id = ?`,
    userId,
  );
  // A bot account never gets an OAuth identity.
  if (
    !user ||
    user.deleted_at !== null ||
    user.role === "banned" ||
    user.is_bot === 1
  ) {
    return "error";
  }
  const owner = await first<IdentityRow>(
    db,
    `SELECT * FROM identities WHERE provider = ? AND provider_user_id = ?`,
    p.provider,
    p.providerUserId,
  );
  if (owner) {
    if (owner.user_id !== userId) return "error";
    await identityFieldsStatement(db, p).run();
    return "linked";
  }
  const sameProvider = await first<IdentityRow>(
    db,
    `SELECT * FROM identities WHERE user_id = ? AND provider = ?`,
    userId,
    p.provider,
  );
  if (sameProvider) return "already_linked";
  try {
    await db
      .prepare(
        `INSERT INTO identities (provider, provider_user_id, user_id, email, display_name, avatar, discriminator, linked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        p.provider,
        p.providerUserId,
        userId,
        p.email,
        p.displayName,
        p.avatar,
        p.discriminator,
        now,
      )
      .run();
  } catch (e) {
    if (isConstraintError(e)) return "error";
    throw e;
  }
  return "linked";
}
