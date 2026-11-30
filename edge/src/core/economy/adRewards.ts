// POST /papi/ads/reward {kind} — the reward for an ad the player chose to
// watch in the CrazyGames frame (packages/shared/src/FrontlinerAdRewards.ts).
//
// CrazyGames gives the server no proof that an ad played, so the grant is
// bounded instead: only a CrazyGames session (access token provider
// 'crazygames'), at most perDay rewards of each kind a UTC day, and at most
// one reward per AD_REWARD_COOLDOWN_MS. Each reward is one ledger row
// (reason 'ad_caps' / 'ad_bp', ref '<utc day>:<n>'): the ledger_once index
// makes the n-th reward of a day happen once even when two requests race.

import {
  AD_REWARD_COOLDOWN_MS,
  AD_REWARDS,
  type AdRewardKind,
} from "@openfront/shared/FrontlinerAdRewards";
import { currentSeason, first } from "../db";

const REASON: Record<AdRewardKind, string> = { caps: "ad_caps", bp: "ad_bp" };
const DAY_MS = 86_400_000;

export type AdRewardResult =
  | { ok: true; kind: AdRewardKind; amount: number; left: number }
  | { ok: false; reason: "daily_limit" | "cooldown" | "busy" };

export async function grantAdReward(
  db: D1Database,
  userId: string,
  kind: AdRewardKind,
  now: number,
): Promise<AdRewardResult> {
  const { amount, perDay } = AD_REWARDS[kind];
  const reason = REASON[kind];
  const day = Math.floor(now / DAY_MS);
  const counts = await first<{ today: number; last: number | null }>(
    db,
    `SELECT (SELECT count(*) FROM ledger WHERE user_id = ?1 AND reason = ?2 AND ref LIKE ?3) AS today,
            (SELECT max(at) FROM ledger WHERE user_id = ?1 AND reason IN ('ad_caps', 'ad_bp')) AS last`,
    userId,
    reason,
    `${day}:%`,
  );
  const today = counts?.today ?? 0;
  if (today >= perDay) return { ok: false, reason: "daily_limit" };
  if (
    counts?.last !== null &&
    counts?.last !== undefined &&
    now - counts.last < AD_REWARD_COOLDOWN_MS
  ) {
    return { ok: false, reason: "cooldown" };
  }
  const ref = `${day}:${today}`;
  // Every write below happens only while this reward's ledger row is absent;
  // the ledger row goes last and closes it.
  // The cooldown is checked again inside the batch (D1 runs a batch as one
  // transaction), so two requests racing for different kinds cannot both pay.
  const open = `NOT EXISTS (SELECT 1 FROM ledger WHERE user_id = ?1 AND reason = '${reason}' AND ref = ?2)
    AND NOT EXISTS (SELECT 1 FROM ledger WHERE user_id = ?1 AND reason IN ('ad_caps', 'ad_bp')
                    AND at > ?9 - ${AD_REWARD_COOLDOWN_MS})`;
  const stmts: D1PreparedStatement[] = [];
  if (kind === "caps") {
    stmts.push(
      db
        .prepare(
          `INSERT INTO wallets (user_id) VALUES (?) ON CONFLICT DO NOTHING`,
        )
        .bind(userId),
      db
        .prepare(
          `UPDATE wallets SET caps = caps + ?3 WHERE user_id = ?1 AND ${open}`,
        )
        .bind(userId, ref, amount, null, null, null, null, null, now),
    );
  } else {
    const season = await currentSeason(db, now);
    stmts.push(
      db
        .prepare(
          `INSERT INTO bp_progress (user_id, season_id) VALUES (?, ?) ON CONFLICT DO NOTHING`,
        )
        .bind(userId, season.id),
      db
        .prepare(
          `UPDATE bp_progress SET xp = xp + ?3 WHERE user_id = ?1 AND season_id = ?4 AND ${open}`,
        )
        .bind(userId, ref, amount, season.id, null, null, null, null, now),
    );
  }
  stmts.push(
    db
      .prepare(
        `INSERT INTO ledger (user_id, d_caps, reason, ref, at, note)
         SELECT ?1, ?3, '${reason}', ?2, ?4, ?5 WHERE ${open}
         ON CONFLICT DO NOTHING`,
      )
      .bind(
        userId,
        ref,
        kind === "caps" ? amount : 0,
        now,
        `${kind}+${amount}`,
        null,
        null,
        null,
        now,
      ),
  );
  const res = await db.batch(stmts);
  const inserted = (res[res.length - 1].meta?.changes ?? 0) === 1;
  if (!inserted) return { ok: false, reason: "busy" };
  return { ok: true, kind, amount, left: perDay - today - 1 };
}
