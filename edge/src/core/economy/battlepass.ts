// Battle pass: progress, claims (§6.3) and the premium purchase.

import type {
  BattlePassClaimRequest,
  BattlePassClaimResponse,
  BattlePassMeResponse,
  Wallet,
} from "@openfront/shared/FrontlinerApiSchemas";
import { ApiErrorCode } from "@openfront/shared/FrontlinerApiSchemas";
import {
  BP_DAILY_XP_CAP,
  levelForXp,
  passRewardDelta,
  utcDay,
  xpIntoLevel,
  type PassTrack,
} from "@openfront/shared/FrontlinerRewards";
import { HttpError } from "../../http";
import {
  all,
  currentSeason,
  first,
  type BpClaimRow,
  type BpProgressRow,
} from "../db";
import {
  LedgerReason,
  bpRef,
  readWallet,
  walletFromResult,
  walletStatement,
} from "./common";

async function progressRow(
  db: D1Database,
  userId: string,
  seasonId: number,
): Promise<BpProgressRow | null> {
  return first<BpProgressRow>(
    db,
    `SELECT * FROM bp_progress WHERE user_id = ? AND season_id = ?`,
    userId,
    seasonId,
  );
}

export async function battlePassMe(
  db: D1Database,
  userId: string,
  now: number = Date.now(),
): Promise<BattlePassMeResponse> {
  const season = await currentSeason(db, now);
  const [bp, claims, wallet] = await Promise.all([
    progressRow(db, userId, season.id),
    all<Pick<BpClaimRow, "track" | "level">>(
      db,
      `SELECT track, level FROM bp_claims WHERE user_id = ? AND season_id = ? ORDER BY level, track`,
      userId,
      season.id,
    ),
    readWallet(db, userId),
  ]);
  const xp = bp?.xp ?? 0;
  return {
    season: season.id,
    level: levelForXp(xp, season.xpPerLevel, season.maxLevel),
    xp: xpIntoLevel(xp, season.xpPerLevel, season.maxLevel),
    xpPerLevel: season.xpPerLevel,
    maxLevel: season.maxLevel,
    premium: bp?.premium === 1,
    premiumPriceCaps: season.premiumPriceCaps,
    claimed: claims.map((c) => ({ track: c.track, level: c.level })),
    tickets: { common: wallet.commonTickets, rare: wallet.rareTickets },
    caps: wallet.caps,
    xpToday: bp && bp.xp_day === utcDay(now) ? bp.xp_today : 0,
    xpDailyCap: BP_DAILY_XP_CAP,
  };
}

interface ClaimItem {
  ref: string;
  track: PassTrack;
  level: number;
  caps: number;
  common: number;
  rare: number;
  /** The skin this level grants (the premium level 100 legendary), or null. */
  skin: string | null;
}

/**
 * Claims battle-pass levels. Every item must be reached (level <= derived
 * level) and premium items need the premium pass, else 400 for the whole
 * request. A repeated or racing claim credits each level once, skins
 * included (owned_skins source 'pass').
 */
export async function claimBattlePass(
  db: D1Database,
  userId: string,
  req: BattlePassClaimRequest,
  now: number = Date.now(),
): Promise<BattlePassClaimResponse> {
  const season = await currentSeason(db, now);
  const bp = await progressRow(db, userId, season.id);
  const level = levelForXp(bp?.xp ?? 0, season.xpPerLevel, season.maxLevel);
  const premium = bp?.premium === 1;

  const seen = new Set<string>();
  const items: ClaimItem[] = [];
  for (const it of req.items) {
    if (it.level > level) {
      throw new HttpError(
        400,
        ApiErrorCode.BadRequest,
        `level ${it.level} not reached`,
      );
    }
    if (it.track === "premium" && !premium) {
      throw new HttpError(400, ApiErrorCode.BadRequest, "premium required");
    }
    const ref = bpRef(season.id, it.track, it.level);
    if (seen.has(ref)) continue;
    seen.add(ref);
    const d = passRewardDelta(it.track, it.level);
    items.push({ ref, track: it.track, level: it.level, ...d });
  }

  const rows = JSON.stringify(items);
  const reason = LedgerReason.BattlePass;
  // Items not credited yet, computed inside the transaction.
  const fresh = `SELECT json_extract(j.value, '$.ref') AS ref,
                        json_extract(j.value, '$.caps') AS caps,
                        json_extract(j.value, '$.common') AS common,
                        json_extract(j.value, '$.rare') AS rare,
                        json_extract(j.value, '$.skin') AS skin,
                        json_extract(j.value, '$.track') AS track,
                        json_extract(j.value, '$.level') AS level
                   FROM json_each(?1) j
                  WHERE NOT EXISTS (SELECT 1 FROM ledger l
                                     WHERE l.user_id = ?2 AND l.reason = '${reason}'
                                       AND l.ref = json_extract(j.value, '$.ref'))`;
  const results = await db.batch([
    db.prepare(fresh).bind(rows, userId),
    db
      .prepare(
        `UPDATE wallets SET
           caps = caps + (SELECT coalesce(sum(caps), 0) FROM (${fresh})),
           common_tickets = common_tickets + (SELECT coalesce(sum(common), 0) FROM (${fresh})),
           rare_tickets = rare_tickets + (SELECT coalesce(sum(rare), 0) FROM (${fresh}))
         WHERE user_id = ?2`,
      )
      .bind(rows, userId),
    db
      .prepare(
        `INSERT INTO bp_claims (user_id, season_id, track, level, at)
         SELECT ?2, ?3, track, level, ?4 FROM (${fresh}) WHERE true
         ON CONFLICT DO NOTHING`,
      )
      .bind(rows, userId, season.id, now),
    // Before the ledger insert below, which closes `fresh` for these items.
    db
      .prepare(
        `INSERT INTO owned_skins (user_id, skin_id, count, source, first_at)
         SELECT ?2, skin, 1, 'pass', ?3 FROM (${fresh}) WHERE skin IS NOT NULL
         ON CONFLICT (user_id, skin_id) DO UPDATE SET count = count + 1`,
      )
      .bind(rows, userId, now),
    db
      .prepare(
        `INSERT INTO ledger (user_id, d_caps, d_common, d_rare, reason, ref, at)
         SELECT ?2, caps, common, rare, '${reason}', ref, ?3 FROM (${fresh}) WHERE true
         ON CONFLICT DO NOTHING`,
      )
      .bind(rows, userId, now),
    walletStatement(db, userId),
  ]);
  const credited = (results[0].results ?? []) as {
    caps: number;
    common: number;
    rare: number;
    skin: string | null;
  }[];
  return {
    granted: {
      caps: credited.reduce((s, r) => s + r.caps, 0),
      commonTickets: credited.reduce((s, r) => s + r.common, 0),
      rareTickets: credited.reduce((s, r) => s + r.rare, 0),
      skins: credited.flatMap((r) => (r.skin ? [r.skin] : [])),
    },
    wallet: walletFromResult(results[5]),
  };
}

/** Buys the current season's premium pass with CAPS. */
export async function buyPremium(
  db: D1Database,
  userId: string,
  now: number = Date.now(),
): Promise<Wallet> {
  const season = await currentSeason(db, now);
  const price = season.premiumPriceCaps;
  if (price === null) throw new HttpError(404, ApiErrorCode.NotForSale);
  const ref = `s${season.id}`;
  const reason = LedgerReason.Premium;
  // The gate is "premium = 0"; the batch flips it last.
  const open = `(SELECT premium FROM bp_progress WHERE user_id = ?1 AND season_id = ?2) = 0`;
  const results = await db.batch([
    db
      .prepare(
        `INSERT INTO bp_progress (user_id, season_id) VALUES (?1, ?2) ON CONFLICT DO NOTHING`,
      )
      .bind(userId, season.id),
    db
      .prepare(
        `INSERT INTO ledger (user_id, d_caps, d_common, d_rare, reason, ref, at)
         SELECT ?1, -?3, 0, 0, '${reason}', ?4, ?5
          WHERE ${open}
            AND (SELECT caps FROM wallets WHERE user_id = ?1) >= ?3
         ON CONFLICT DO NOTHING`,
      )
      .bind(userId, season.id, price, ref, now),
    db
      .prepare(
        `UPDATE wallets SET caps = caps - ?3
          WHERE user_id = ?1 AND ${open}
            AND EXISTS (SELECT 1 FROM ledger WHERE user_id = ?1 AND reason = '${reason}' AND ref = ?4)`,
      )
      .bind(userId, season.id, price, ref),
    db
      .prepare(
        `UPDATE bp_progress SET premium = 1
          WHERE user_id = ?1 AND season_id = ?2 AND premium = 0
            AND EXISTS (SELECT 1 FROM ledger WHERE user_id = ?1 AND reason = '${reason}' AND ref = ?3)`,
      )
      .bind(userId, season.id, ref),
    walletStatement(db, userId),
  ]);
  if ((results[3].meta?.changes ?? 0) === 1)
    return walletFromResult(results[4]);
  const bp = await progressRow(db, userId, season.id);
  if (bp?.premium === 1) throw new HttpError(409, ApiErrorCode.AlreadyPremium);
  throw new HttpError(400, ApiErrorCode.InsufficientBalance);
}
