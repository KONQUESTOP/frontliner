// The one-time welcome bonus: WELCOME_BONUS_CAPS plus one Common and one Rare
// crate ticket (WELCOME_BONUS_*_TICKETS) for every real account,
// credited by the server the first time it signs in (account creation) or,
// for an account made before the bonus existed, at its next sign-in or
// token refresh.
//
// Once per sign-in identity too: a deleted account whose bonus was decided
// leaves a salted hash of each of its Discord / Google identities in
// welcome_claims (welcomeClaimsOnDeleteStatement, run by DELETE /users/@me),
// and an account holding a claimed identity is skipped for good (a 0-CAPS row,
// note 'skipped:claimed'), so delete + sign in again pays nothing. A deleted
// account that was paid also leaves its device / ip signals there
// (welcomeSignalClaimsOnDeleteStatement), so a new alt on the same device or
// network is still 'skipped:linked' after the paid account is gone.
//
// Never for a bot (users.is_bot), a deleted, banned or flagged account. And
// never for an alt: an account linked by the verification signals
// (verification.ts LINKED_IDS: the same device cookie hash, or the same
// uncrowded ip group, both seen in the last SIGNAL_WINDOW_MS) to an account
// that already got the bonus is skipped. The skip is recorded (a 0-CAPS
// ledger row, note 'skipped:linked') and permanent; an admin can still pay it
// by hand with /papi/admin/grant.
//
// One D1 batch (D1 runs batches one at a time, each a transaction):
//   0. wallet row                                   (ON CONFLICT DO NOTHING)
//   1. wallet += bonus  IF live, no welcome row yet, no identity claimed AND
//      no linked account was paid
//   2. ledger row (reason 'welcome_bonus', ref 'once'): d_caps = the bonus
//      under the same condition, else 0 'skipped:claimed' / 'skipped:linked';
//      IF live (ON CONFLICT DO NOTHING: the ledger_once unique index is the gate)
//   3. the row as stored
// Statement 2 reads nothing statement 1 writes, so 1 and 2 agree. Two tabs, a
// replay, or two linked accounts racing: the batches run one after the
// other, and the later one finds the earlier one's ledger row.
//
// The caller records the request's signals first (verifyAtSignIn /
// verifyAtRefresh), so an alt signing in for the first time is already
// linked when this runs.

import {
  WELCOME_BONUS_CAPS,
  WELCOME_BONUS_COMMON_TICKETS,
  WELCOME_BONUS_RARE_TICKETS,
} from "@openfront/shared/FrontlinerWelcome";
import type { Env } from "../../env";
import { saltedHash } from "../../http";
import {
  crowded,
  LINKED_IDS,
  SIGNAL_RETENTION_MS,
  SIGNAL_WINDOW_MS,
} from "../verification";
import { LedgerReason } from "./common";

export { WELCOME_BONUS_CAPS };
export const WELCOME_BONUS_REF = "once";

export type WelcomeBonusStatus = "granted" | "skipped_linked";

export interface WelcomeBonusRow {
  d_caps: number;
  note: string | null;
  at: number;
}

export interface WelcomeBonusResult {
  /** The account's welcome row after the call; null when not eligible yet. */
  row: WelcomeBonusRow | null;
  /** True only for the call that credited the bonus. */
  grantedNow: boolean;
}

export function welcomeStatus(row: WelcomeBonusRow): WelcomeBonusStatus {
  return row.d_caps > 0 ? "granted" : "skipped_linked";
}

const R = LedgerReason.WelcomeBonus;
const LIVE = `EXISTS (SELECT 1 FROM users WHERE id = ?1 AND deleted_at IS NULL
                AND is_bot = 0 AND role NOT IN ('banned', 'flagged'))`;
const NOT_YET = `NOT EXISTS (SELECT 1 FROM ledger WHERE user_id = ?1 AND reason = '${R}' AND ref = '${WELCOME_BONUS_REF}')`;
/**
 * No account linked to ?1 (window start ?2) was paid the bonus: neither a
 * live one (LINKED_IDS) nor a deleted one, whose signals are gone but left
 * signal claims in welcome_claims ('dev:' / 'ip:' + the signal hash, `at` its
 * last_at) with the same window and crowding rules.
 */
const NO_LINKED_BONUS = `(NOT EXISTS (SELECT 1 FROM ledger l
   WHERE l.reason = '${R}' AND l.ref = '${WELCOME_BONUS_REF}' AND l.d_caps > 0
     AND l.user_id IN (${LINKED_IDS}))
  AND NOT EXISTS (SELECT 1 FROM account_signals a
   JOIN welcome_claims w ON w.identity_hash = a.kind || ':' || a.hash
   WHERE a.user_id = ?1 AND a.last_at > ?2 AND w.at > ?2 AND w.user_id <> ?1
     AND (a.kind = 'dev' OR NOT ${crowded("a.hash")})))`;

/** One of ?1's identities (?5, a JSON array of claim hashes) was held by an account already decided. */
const CLAIMED = `EXISTS (SELECT 1 FROM welcome_claims
   WHERE identity_hash IN (SELECT value FROM json_each(?5)) AND user_id <> ?1)`;

/** The welcome_claims key of a sign-in identity (salted; the id is never stored). */
export function welcomeClaimHash(
  env: Pick<Env, "IP_HASH_SALT">,
  provider: string,
  providerUserId: string,
): Promise<string> {
  return saltedHash(env.IP_HASH_SALT, `wb:${provider}:${providerUserId}`);
}

/** The claim hashes of every identity `userId` holds now. */
export async function identityClaimHashes(
  env: Pick<Env, "DB" | "IP_HASH_SALT">,
  userId: string,
): Promise<string[]> {
  const rows = await env.DB.prepare(
    `SELECT provider, provider_user_id FROM identities WHERE user_id = ?`,
  )
    .bind(userId)
    .all<{ provider: string; provider_user_id: string }>();
  return Promise.all(
    (rows.results ?? []).map((r) =>
      welcomeClaimHash(env, r.provider, r.provider_user_id),
    ),
  );
}

/**
 * DELETE /users/@me, for an account that was paid the bonus: keeps each of
 * its signals as a signal claim ('dev:' / 'ip:' + hash, `at` = last_at), so a
 * new account on the same device or uncrowded network within
 * SIGNAL_WINDOW_MS is still linked to it (NO_LINKED_BONUS). Guarded by `done`
 * like the rest of the batch; run before the signals delete.
 */
export function welcomeSignalClaimsOnDeleteStatement(
  db: D1Database,
  userId: string,
  done: string,
  doneArgs: unknown[],
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO welcome_claims (identity_hash, user_id, at)
       SELECT s.kind || ':' || s.hash, ?, s.last_at FROM account_signals s
        WHERE s.user_id = ?
          AND EXISTS (SELECT 1 FROM ledger WHERE user_id = ? AND reason = '${R}'
                       AND ref = '${WELCOME_BONUS_REF}' AND d_caps > 0)
          AND ${done}
       ON CONFLICT (identity_hash) DO UPDATE SET user_id = excluded.user_id, at = excluded.at
        WHERE excluded.at > welcome_claims.at`,
    )
    .bind(userId, userId, userId, ...doneArgs);
}

/** Cron: signal claims past SIGNAL_RETENTION_MS (identity claims are kept for good). */
export function pruneWelcomeSignalClaimsStatement(
  db: D1Database,
  now: number,
): D1PreparedStatement {
  return db
    .prepare(
      `DELETE FROM welcome_claims
        WHERE (identity_hash LIKE 'dev:%' OR identity_hash LIKE 'ip:%') AND at < ?`,
    )
    .bind(now - SIGNAL_RETENTION_MS);
}

/**
 * DELETE /users/@me: records the account's identities (`hashes`, from
 * identityClaimHashes before the identities go) as claimed when its welcome
 * bonus was decided. Guarded by `done` (anonymous `?`s bound with doneArgs)
 * like the rest of the delete batch; run before the identities delete.
 */
export function welcomeClaimsOnDeleteStatement(
  db: D1Database,
  userId: string,
  hashes: readonly string[],
  done: string,
  doneArgs: unknown[],
  now: number,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO welcome_claims (identity_hash, user_id, at)
       SELECT value, ?, ? FROM json_each(?)
        WHERE EXISTS (SELECT 1 FROM ledger WHERE user_id = ? AND reason = '${R}' AND ref = '${WELCOME_BONUS_REF}')
          AND ${done}
       ON CONFLICT DO NOTHING`,
    )
    .bind(userId, now, JSON.stringify(hashes), userId, ...doneArgs);
}

/** Users whose welcome row exists (per isolate), so a refresh skips the batch. */
const settled = new Set<string>();
const SETTLED_MAX = 50_000;

/** Tests: forget the per-isolate cache. */
export function resetWelcomeCache(): void {
  settled.clear();
}

/**
 * Grants the welcome bonus if the account is eligible; safe to call on every
 * sign-in and refresh. Never throws (a failure only logs: the next sign-in or
 * refresh tries again).
 */
export async function grantWelcomeBonus(
  env: Pick<Env, "DB" | "IP_HASH_SALT">,
  userId: string,
  now: number,
): Promise<WelcomeBonusResult> {
  if (settled.has(userId)) return { row: null, grantedNow: false };
  const db = env.DB;
  try {
    const since = now - SIGNAL_WINDOW_MS;
    const claims = JSON.stringify(await identityClaimHashes(env, userId));
    const res = await db.batch([
      db
        .prepare(
          `INSERT INTO wallets (user_id) SELECT ?1 WHERE ${LIVE} ON CONFLICT DO NOTHING`,
        )
        .bind(userId),
      db
        .prepare(
          `UPDATE wallets SET caps = caps + ?3, common_tickets = common_tickets + ?6,
                  rare_tickets = rare_tickets + ?7
            WHERE user_id = ?1 AND ${LIVE} AND ${NOT_YET} AND NOT ${CLAIMED}
              AND ${NO_LINKED_BONUS}`,
        )
        .bind(
          userId,
          since,
          WELCOME_BONUS_CAPS,
          now,
          claims,
          WELCOME_BONUS_COMMON_TICKETS,
          WELCOME_BONUS_RARE_TICKETS,
        ),
      db
        .prepare(
          `INSERT INTO ledger (user_id, d_caps, d_common, d_rare, reason, ref, at, note)
           SELECT ?1,
                  CASE WHEN NOT ${CLAIMED} AND ${NO_LINKED_BONUS} THEN ?3 ELSE 0 END,
                  CASE WHEN NOT ${CLAIMED} AND ${NO_LINKED_BONUS} THEN ?6 ELSE 0 END,
                  CASE WHEN NOT ${CLAIMED} AND ${NO_LINKED_BONUS} THEN ?7 ELSE 0 END,
                  '${R}', '${WELCOME_BONUS_REF}', ?4,
                  CASE WHEN ${CLAIMED} THEN 'skipped:claimed'
                       WHEN ${NO_LINKED_BONUS} THEN 'granted'
                       ELSE 'skipped:linked' END
            WHERE ${LIVE}
           ON CONFLICT DO NOTHING`,
        )
        .bind(
          userId,
          since,
          WELCOME_BONUS_CAPS,
          now,
          claims,
          WELCOME_BONUS_COMMON_TICKETS,
          WELCOME_BONUS_RARE_TICKETS,
        ),
      db
        .prepare(
          `SELECT d_caps, note, at FROM ledger
            WHERE user_id = ?1 AND reason = '${R}' AND ref = '${WELCOME_BONUS_REF}'`,
        )
        .bind(userId),
    ]);
    const credited = (res[1].meta?.changes ?? 0) === 1;
    const inserted = (res[2].meta?.changes ?? 0) === 1;
    const row = (res[3].results?.[0] as WelcomeBonusRow | undefined) ?? null;
    if (row) {
      if (settled.size >= SETTLED_MAX) settled.clear();
      settled.add(userId);
    }
    if (inserted && row && row.d_caps === 0) {
      console.log("welcome bonus", row.note ?? "skipped", userId);
    }
    return { row, grantedNow: credited && inserted };
  } catch (e) {
    console.warn("welcome bonus failed", e);
    return { row: null, grantedNow: false };
  }
}
