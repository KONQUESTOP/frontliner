// The one-time welcome bonus: WELCOME_BONUS_CAPS for every real account,
// credited by the server the first time it signs in (account creation) or,
// for an account made before the bonus existed, at its next sign-in or
// token refresh.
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
//   1. wallet += bonus  IF live, no welcome row yet AND no linked account was paid
//   2. ledger row (reason 'welcome_bonus', ref 'once'): d_caps = the bonus
//      under the same condition, else 0 'skipped:linked'; IF live
//      (ON CONFLICT DO NOTHING: the ledger_once unique index is the gate)
//   3. the row as stored
// Statement 2 reads nothing statement 1 writes, so 1 and 2 agree. Two tabs, a
// replay, or two linked accounts racing: the batches run one after the
// other, and the later one finds the earlier one's ledger row.
//
// The caller records the request's signals first (verifyAtSignIn /
// verifyAtRefresh), so an alt signing in for the first time is already
// linked when this runs.

import { WELCOME_BONUS_CAPS } from "@openfront/shared/FrontlinerWelcome";
import { LINKED_IDS, SIGNAL_WINDOW_MS } from "../verification";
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
/** No account linked to ?1 (window start ?2) was paid the bonus. */
const NO_LINKED_BONUS = `NOT EXISTS (SELECT 1 FROM ledger l
   WHERE l.reason = '${R}' AND l.ref = '${WELCOME_BONUS_REF}' AND l.d_caps > 0
     AND l.user_id IN (${LINKED_IDS}))`;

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
  db: D1Database,
  userId: string,
  now: number,
): Promise<WelcomeBonusResult> {
  if (settled.has(userId)) return { row: null, grantedNow: false };
  try {
    const since = now - SIGNAL_WINDOW_MS;
    const res = await db.batch([
      db
        .prepare(
          `INSERT INTO wallets (user_id) SELECT ?1 WHERE ${LIVE} ON CONFLICT DO NOTHING`,
        )
        .bind(userId),
      db
        .prepare(
          `UPDATE wallets SET caps = caps + ?3
            WHERE user_id = ?1 AND ${LIVE} AND ${NOT_YET} AND ${NO_LINKED_BONUS}`,
        )
        .bind(userId, since, WELCOME_BONUS_CAPS),
      db
        .prepare(
          `INSERT INTO ledger (user_id, d_caps, reason, ref, at, note)
           SELECT ?1,
                  CASE WHEN ${NO_LINKED_BONUS} THEN ?3 ELSE 0 END,
                  '${R}', '${WELCOME_BONUS_REF}', ?4,
                  CASE WHEN ${NO_LINKED_BONUS} THEN 'granted' ELSE 'skipped:linked' END
            WHERE ${LIVE}
           ON CONFLICT DO NOTHING`,
        )
        .bind(userId, since, WELCOME_BONUS_CAPS, now),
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
      console.log("welcome bonus skipped: linked account", userId);
    }
    return { row, grantedNow: credited && inserted };
  } catch (e) {
    console.warn("welcome bonus failed", e);
    return { row: null, grantedNow: false };
  }
}
