// Helpers every economy handler shares: the caller's account row, the wallet,
// and the SQL fragments that make a credit idempotent.
//
// Idempotency pattern used throughout WP3 (D1 batches are transactions, and
// D1 runs them one at a time):
//   every credit statement is guarded by "the ledger row for this credit does
//   not exist yet", and the ledger row is inserted LAST in the same batch.
// A second, racing or repeated batch then finds the ledger row and changes
// nothing. This needs no per-request nonce (Date.now() is frozen inside a
// workerd request, so `at = now` alone is not a safe marker).

import type { Wallet } from "@openfront/shared/FrontlinerApiSchemas";
import { ApiErrorCode } from "@openfront/shared/FrontlinerApiSchemas";
import { HttpError } from "../../http";
import { first, type UserRow, type WalletRow } from "../db";

export function walletFromRow(row: WalletRow | null): Wallet {
  return {
    caps: row?.caps ?? 0,
    commonTickets: row?.common_tickets ?? 0,
    rareTickets: row?.rare_tickets ?? 0,
    plutonium: row?.plutonium ?? 0,
  };
}

export async function readWallet(
  db: D1Database,
  userId: string,
): Promise<Wallet> {
  return walletFromRow(
    await first<WalletRow>(
      db,
      `SELECT * FROM wallets WHERE user_id = ?`,
      userId,
    ),
  );
}

export function walletStatement(
  db: D1Database,
  userId: string,
): D1PreparedStatement {
  return db.prepare(`SELECT * FROM wallets WHERE user_id = ?`).bind(userId);
}

/** The wallet a batch's trailing `walletStatement` read. */
export function walletFromResult(res: D1Result | undefined): Wallet {
  const row = (res?.results?.[0] as WalletRow | undefined) ?? null;
  return walletFromRow(row);
}

/**
 * The caller's account, live from D1: 401 when it is missing or soft-deleted
 * (the JWT may outlive a delete by up to 15 min), 403 when banned.
 */
export async function activeUser(
  db: D1Database,
  userId: string,
): Promise<UserRow> {
  const row = await first<UserRow>(
    db,
    `SELECT * FROM users WHERE id = ?`,
    userId,
  );
  if (!row || row.deleted_at !== null) {
    throw new HttpError(401, ApiErrorCode.Unauthorized);
  }
  if (row.role === "banned") {
    throw new HttpError(403, ApiErrorCode.Forbidden, "banned");
  }
  return row;
}

/** `NOT EXISTS` a ledger row; binds (user_id, reason, ref). */
export const NO_LEDGER = `NOT EXISTS (SELECT 1 FROM ledger WHERE user_id = ? AND reason = ? AND ref = ?)`;

/** Ledger reasons (ledger.reason). */
export const LedgerReason = {
  BattlePass: "bp",
  /**
   * The Plutonium a claimed pass level pays (ref = bpRef). Ledgered apart
   * from the level's own 'bp' row so levels claimed before Plutonium existed
   * still pay it (battlepass.ts, migration 0013).
   */
  PassPlutonium: "bp_pu",
  Premium: "premium",
  Ranked: "ranked",
  /** The Plutonium a claimed ranked level pays (ref = rankedRef). */
  RankedPlutonium: "ranked_pu",
  Crate: "crate",
  Admin: "admin",
  Game: "game",
  /** A store purchase (ref = its requestId). */
  Store: "store",
  /**
   * The one-time welcome bonus (ref WELCOME_BONUS_REF, economy/welcome.ts):
   * d_caps = the bonus, or 0 with note 'skipped:linked' for an account that
   * shares a device / network with one that already got it.
   */
  WelcomeBonus: "welcome_bonus",
} as const;

export function bpRef(seasonId: number, track: string, level: number): string {
  return `s${seasonId}:${track}:${level}`;
}

/** The shared track's ref. Claims before migration 0006 used `${mode}:${level}`. */
export function rankedRef(level: number): string {
  return `shared:${level}`;
}
