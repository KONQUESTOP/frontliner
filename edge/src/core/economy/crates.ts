// Crate opens (§6.4): one D1 batch, `requestId` is the idempotency key.
//
// The batch, in order (D1 runs it as one transaction):
//   0. ledger row (reason 'crate', ref requestId) IF a ticket is left, no
//      open with this id exists yet, and (optionally) the user's last open is
//      at least 1.5 s old. This row is the gate for the rest.
//   1. wallet: -1 ticket, +refund       IF gate row exists AND no crate_opens row yet
//   2. owned_skins: +1 (new or count+1) IF the same
//   3. crate_opens row                  IF the gate row exists (ON CONFLICT DO NOTHING)
// A replay of the same id finds crate_opens and changes nothing; the CHECK
// (tickets >= 0) constraints are the last guard against anything else.

import type {
  CrateHistoryResponse,
  CrateOddsResponse,
  CrateOpenResponse,
  CrateOutcome,
} from "@openfront/shared/FrontlinerApiSchemas";
import { ApiErrorCode } from "@openfront/shared/FrontlinerApiSchemas";
import {
  catalogSkin,
  CRATE_KINDS,
  cratePoolSkins,
  type CrateKind,
} from "@openfront/shared/FrontlinerCatalog";
import {
  CRATE_BONUS,
  CRATE_ODDS,
  DUPLICATE_REFUND_CAPS,
  drawCrateRandoms,
  rollCrateOutcome,
  type RandomWords,
} from "@openfront/shared/FrontlinerRewards";
import { HttpError } from "../../http";
import { all, first, type CrateOpenRow } from "../db";
import {
  LedgerReason,
  readWallet,
  walletFromResult,
  walletStatement,
} from "./common";

/** Minimum gap between two opens of one user. */
export const CRATE_MIN_GAP_MS = 1500;

export interface OpenCrateOptions {
  now?: number;
  /** Enforce the 1.5 s gap (the route does; the atomicity tests turn it off). */
  rateLimit?: boolean;
  /** Random source (tests). */
  words?: RandomWords;
}

export function outcomeFromRow(row: CrateOpenRow): CrateOutcome {
  if (row.result_skin === null) return { kind: "nothing" };
  const rarity = catalogSkin(row.result_skin)?.rarity ?? "common";
  const duplicate = row.duplicate === 1;
  return {
    kind: "skin",
    skinId: row.result_skin,
    rarity,
    duplicate,
    refundCaps: duplicate ? DUPLICATE_REFUND_CAPS[rarity] : 0,
  };
}

export async function openCrate(
  db: D1Database,
  userId: string,
  kind: CrateKind,
  requestId: string,
  opts: OpenCrateOptions = {},
): Promise<CrateOpenResponse> {
  const now = opts.now ?? Date.now();
  const rateLimit = opts.rateLimit ?? true;

  const existing = await first<CrateOpenRow>(
    db,
    `SELECT * FROM crate_opens WHERE id = ?`,
    requestId,
  );
  if (existing) return replay(db, userId, existing);

  if (rateLimit) {
    const last = await first<{ at: number }>(
      db,
      `SELECT at FROM crate_opens WHERE user_id = ? ORDER BY at DESC LIMIT 1`,
      userId,
    );
    if (last && now - last.at < CRATE_MIN_GAP_MS) {
      throw new HttpError(429, ApiErrorCode.RateLimited);
    }
  }

  const { rollPpm, pickInt } = drawCrateRandoms(kind, opts.words);
  const roll = rollCrateOutcome(kind, rollPpm, pickInt);
  const skin = roll.kind === "skin" ? roll.skinId : null;
  let duplicate = false;
  if (skin !== null) {
    duplicate =
      (await first<{ n: number }>(
        db,
        `SELECT 1 AS n FROM owned_skins WHERE user_id = ? AND skin_id = ?`,
        userId,
        skin,
      )) !== null;
  }
  const refund =
    roll.kind === "skin" && duplicate ? DUPLICATE_REFUND_CAPS[roll.rarity] : 0;
  const dCommon = kind === "common" ? 1 : 0;
  const dRare = kind === "rare" ? 1 : 0;
  const ticketCol = kind === "common" ? "common_tickets" : "rare_tickets";
  const reason = LedgerReason.Crate;
  const gate = `EXISTS (SELECT 1 FROM ledger WHERE user_id = ?1 AND reason = '${reason}' AND ref = ?2)`;
  const notOpened = `NOT EXISTS (SELECT 1 FROM crate_opens WHERE id = ?2)`;
  const gap = rateLimit
    ? `AND NOT EXISTS (SELECT 1 FROM crate_opens WHERE user_id = ?1 AND at > ?3 - ${CRATE_MIN_GAP_MS})`
    : "";

  const results = await db.batch([
    db
      .prepare(
        `INSERT INTO ledger (user_id, d_caps, d_common, d_rare, reason, ref, at)
         SELECT ?1, ?4, -?5, -?6, '${reason}', ?2, ?3
          WHERE (SELECT ${ticketCol} FROM wallets WHERE user_id = ?1) > 0
            AND ${notOpened} ${gap}
         ON CONFLICT DO NOTHING`,
      )
      .bind(userId, requestId, now, refund, dCommon, dRare),
    db
      .prepare(
        `UPDATE wallets SET caps = caps + ?3,
                common_tickets = common_tickets - ?4,
                rare_tickets = rare_tickets - ?5
          WHERE user_id = ?1 AND ${notOpened} AND ${gate}`,
      )
      .bind(userId, requestId, refund, dCommon, dRare),
    db
      .prepare(
        `INSERT INTO owned_skins (user_id, skin_id, count, source, first_at)
         SELECT ?1, ?3, 1, 'crate', ?4
          WHERE ?3 IS NOT NULL AND ${notOpened} AND ${gate}
         ON CONFLICT (user_id, skin_id) DO UPDATE SET count = count + 1`,
      )
      .bind(userId, requestId, skin, now),
    db
      .prepare(
        `INSERT INTO crate_opens (id, user_id, kind, roll_ppm, pick, result_skin, duplicate, at)
         SELECT ?2, ?1, ?3, ?4, ?5, ?6, ?7, ?8 WHERE ${gate}
         ON CONFLICT (id) DO NOTHING`,
      )
      .bind(
        userId,
        requestId,
        kind,
        rollPpm,
        // NULL marks the bonus band (and nothing): the observed counters
        // below tell a bonus drop from a pool drop by it.
        roll.kind === "skin" && roll.skinId !== CRATE_BONUS[kind].skinId
          ? pickInt
          : null,
        skin,
        duplicate ? 1 : 0,
        now,
      ),
    walletStatement(db, userId),
  ]);

  if ((results[0].meta?.changes ?? 0) === 1) {
    const outcome: CrateOutcome =
      roll.kind === "nothing"
        ? { kind: "nothing" }
        : {
            kind: "skin",
            skinId: roll.skinId,
            rarity: roll.rarity,
            duplicate,
            refundCaps: refund,
          };
    return { outcome, wallet: walletFromResult(results[4]) };
  }

  // Not opened by this request: a racing replay, no ticket, or the gap.
  const raced = await first<CrateOpenRow>(
    db,
    `SELECT * FROM crate_opens WHERE id = ?`,
    requestId,
  );
  if (raced) return replay(db, userId, raced);
  const wallet = walletFromResult(results[4]);
  const left = kind === "common" ? wallet.commonTickets : wallet.rareTickets;
  if (left <= 0) throw new HttpError(409, ApiErrorCode.NoTicket);
  throw new HttpError(429, ApiErrorCode.RateLimited);
}

async function replay(
  db: D1Database,
  userId: string,
  row: CrateOpenRow,
): Promise<CrateOpenResponse> {
  if (row.user_id !== userId) {
    // Someone else's id: never reveal their result.
    throw new HttpError(409, ApiErrorCode.BadRequest, "requestId already used");
  }
  return { outcome: outcomeFromRow(row), wallet: await readWallet(db, userId) };
}

/**
 * board_cache key of the observed crate counters (cron-filled). "crateodds"
 * held the single-legendary counters before the per-crate bonus; the new key
 * rebuilds them once from crate_opens.
 */
export const CRATE_ODDS_KEY = "crateodds2";

interface KindCounters {
  opens: number;
  nothing: number;
  /** Drops from the 1% bonus band: the crate's bonus skin, pick NULL. */
  bonus: number;
}

/**
 * A bonus-band row (skin set, pick NULL) whose skin is not the crate's bonus
 * today: dropped before the tier swap, when both crates' 1% was
 * sovereign_aurum (then the legendary). The odds counters leave these out,
 * and the history marks them `preSwap`.
 */
export function isPreSwapRow(
  row: Pick<CrateOpenRow, "kind" | "pick" | "result_skin">,
): boolean {
  return (
    row.result_skin !== null &&
    row.pick === null &&
    row.result_skin !== CRATE_BONUS[row.kind].skinId
  );
}

/** The observed counters per crate, and the last crate_opens rowid they include. */
interface CrateCounters {
  common: KindCounters;
  rare: KindCounters;
  rowid: number;
}

const zero = (): KindCounters => ({ opens: 0, nothing: 0, bonus: 0 });

async function readCounters(db: D1Database): Promise<CrateCounters | null> {
  const row = await first<{ json: string }>(
    db,
    `SELECT json FROM board_cache WHERE key = ?`,
    CRATE_ODDS_KEY,
  );
  return row ? (JSON.parse(row.json) as CrateCounters) : null;
}

/**
 * Adds the opens made since the last run to the observed counters (the
 * cron). Reads only the new crate_opens rows: rowids grow with each insert,
 * and the scan is a rowid range. Returns the counters.
 */
export async function refreshCrateOdds(
  db: D1Database,
  now: number = Date.now(),
): Promise<CrateCounters> {
  const prev = (await readCounters(db)) ?? {
    common: zero(),
    rare: zero(),
    rowid: 0,
  };
  const rows = await all<{
    kind: CrateKind;
    n_opens: number;
    n_nothing: number;
    n_bonus: number;
    last: number | null;
  }>(
    db,
    // ?2 / ?3: each crate's bonus skin. Pre-swap bonus rows (isPreSwapRow)
    // count toward neither crate's odds, but do move `last` on.
    `WITH b(kind, skin) AS (VALUES ('common', ?2), ('rare', ?3))
     SELECT o.kind,
            coalesce(sum(NOT (o.pick IS NULL AND o.result_skin IS NOT NULL
                              AND o.result_skin IS NOT b.skin)), 0) AS n_opens,
            coalesce(sum(o.result_skin IS NULL), 0) AS n_nothing,
            coalesce(sum(o.pick IS NULL AND o.result_skin = b.skin), 0) AS n_bonus,
            max(o.rowid) AS last
       FROM crate_opens o LEFT JOIN b ON b.kind = o.kind
      WHERE o.rowid > ?1 GROUP BY o.kind`,
    prev.rowid,
    CRATE_BONUS.common.skinId,
    CRATE_BONUS.rare.skinId,
  );
  const next: CrateCounters = {
    common: { ...prev.common },
    rare: { ...prev.rare },
    rowid: prev.rowid,
  };
  for (const r of rows) {
    if (!(CRATE_KINDS as readonly string[]).includes(r.kind)) continue;
    const c = next[r.kind];
    c.opens += r.n_opens;
    c.nothing += r.n_nothing;
    c.bonus += r.n_bonus;
    next.rowid = Math.max(next.rowid, r.last ?? 0);
  }
  // Only moves forward: a slower concurrent run never rolls the counters back.
  await db
    .prepare(
      `INSERT INTO board_cache (key, json, at) VALUES (?1, ?2, ?3)
       ON CONFLICT (key) DO UPDATE SET json = excluded.json, at = excluded.at
        WHERE json_extract(board_cache.json, '$.rowid') <= ?4`,
    )
    .bind(CRATE_ODDS_KEY, JSON.stringify(next), now, next.rowid)
    .run();
  return next;
}

/**
 * GET /crates/odds. The observed counts come from board_cache (refreshed by
 * the 5-minute cron), so an anonymous request reads one row, never crate_opens;
 * only the very first request ever builds the counters.
 */
export async function crateOdds(db: D1Database): Promise<CrateOddsResponse> {
  const obs = (await readCounters(db)) ?? (await refreshCrateOdds(db));
  const kind = (k: CrateKind) => {
    const { opens, nothing, bonus } = obs[k] ?? zero();
    return {
      nothing: CRATE_ODDS.nothing,
      sameRarity: CRATE_ODDS.sameRarity,
      bonus: CRATE_ODDS.bonus,
      bonusSkin: CRATE_BONUS[k].skinId,
      bonusRarity: CRATE_BONUS[k].rarity,
      pool: cratePoolSkins(k).map((s) => s.id),
      observed: { opens, nothing, bonus, skin: opens - nothing - bonus },
    };
  };
  return {
    common: kind("common"),
    rare: kind("rare"),
    duplicateRefund: { ...DUPLICATE_REFUND_CAPS },
  };
}

export async function crateHistory(
  db: D1Database,
  userId: string,
  limit: number,
): Promise<CrateHistoryResponse> {
  const rows = await all<CrateOpenRow>(
    db,
    `SELECT * FROM crate_opens WHERE user_id = ? ORDER BY at DESC, id DESC LIMIT ?`,
    userId,
    limit,
  );
  return {
    opens: rows.map((r) => ({
      requestId: r.id,
      kind: r.kind,
      at: r.at,
      outcome: outcomeFromRow(r),
      ...(isPreSwapRow(r) ? { preSwap: true } : {}),
    })),
  };
}
