// Ranked progression (§5.2): one track that 1v1 and 2v2 both feed, and its
// level claims (migration 0006).

import type {
  RankedClaimRequest,
  RankedClaimResponse,
  RankedProgressResponse,
} from "@openfront/shared/FrontlinerApiSchemas";
import { ApiErrorCode } from "@openfront/shared/FrontlinerApiSchemas";
import {
  RANKED_MAX_LEVEL,
  RANKED_XP_PER_LEVEL,
  rankedLevelForXp,
  rankedReward,
  xpIntoLevel,
} from "@openfront/shared/FrontlinerRewards";
import { HttpError } from "../../http";
import { all, first, type RankedClaimRow, type RankedProgressRow } from "../db";
import {
  LedgerReason,
  rankedRef,
  walletFromResult,
  walletStatement,
} from "./common";

export async function rankedProgress(
  db: D1Database,
  userId: string,
): Promise<RankedProgressResponse> {
  const [progress, claims] = await Promise.all([
    first<RankedProgressRow>(
      db,
      `SELECT * FROM ranked_progress WHERE user_id = ?`,
      userId,
    ),
    all<RankedClaimRow>(
      db,
      `SELECT level FROM ranked_claims WHERE user_id = ? ORDER BY level`,
      userId,
    ),
  ]);
  const xp = progress?.xp ?? 0;
  return {
    level: rankedLevelForXp(xp),
    xp: xpIntoLevel(xp, RANKED_XP_PER_LEVEL, RANKED_MAX_LEVEL),
    claimed: claims.map((c) => c.level),
  };
}

/** Claims ranked levels; each level credits once (whichever mode earned it). */
export async function claimRanked(
  db: D1Database,
  userId: string,
  req: RankedClaimRequest,
  now: number = Date.now(),
): Promise<RankedClaimResponse> {
  const row = await first<RankedProgressRow>(
    db,
    `SELECT * FROM ranked_progress WHERE user_id = ?`,
    userId,
  );
  const level = rankedLevelForXp(row?.xp ?? 0);
  const levels = [...new Set(req.levels)].sort((a, b) => a - b);
  const items = levels.map((lv) => {
    if (lv > level) {
      throw new HttpError(
        400,
        ApiErrorCode.BadRequest,
        `level ${lv} not reached`,
      );
    }
    const r = rankedReward(lv);
    return {
      ref: rankedRef(lv),
      level: lv,
      caps: r.type === "caps" ? r.amount : 0,
      skin: r.type === "skin" ? r.skinId : null,
    };
  });

  const rows = JSON.stringify(items);
  const reason = LedgerReason.Ranked;
  const fresh = `SELECT json_extract(j.value, '$.ref') AS ref,
                        json_extract(j.value, '$.level') AS level,
                        json_extract(j.value, '$.caps') AS caps,
                        json_extract(j.value, '$.skin') AS skin
                   FROM json_each(?1) j
                  WHERE NOT EXISTS (SELECT 1 FROM ledger l
                                     WHERE l.user_id = ?2 AND l.reason = '${reason}'
                                       AND l.ref = json_extract(j.value, '$.ref'))
                    AND NOT EXISTS (SELECT 1 FROM ranked_claims c
                                     WHERE c.user_id = ?2
                                       AND c.level = json_extract(j.value, '$.level'))`;
  const results = await db.batch([
    db.prepare(fresh).bind(rows, userId),
    db
      .prepare(
        `UPDATE wallets SET caps = caps + (SELECT coalesce(sum(caps), 0) FROM (${fresh}))
          WHERE user_id = ?2`,
      )
      .bind(rows, userId),
    db
      .prepare(
        `INSERT INTO owned_skins (user_id, skin_id, count, source, first_at)
         SELECT ?2, skin, 1, 'ranked', ?3 FROM (${fresh}) WHERE skin IS NOT NULL
         ON CONFLICT (user_id, skin_id) DO UPDATE SET count = count + 1`,
      )
      .bind(rows, userId, now),
    db
      .prepare(
        `INSERT INTO ledger (user_id, d_caps, d_common, d_rare, reason, ref, at)
         SELECT ?2, caps, 0, 0, '${reason}', ref, ?3 FROM (${fresh}) WHERE true
         ON CONFLICT DO NOTHING`,
      )
      .bind(rows, userId, now),
    // Last before the wallet: the claim marks that close `fresh` above.
    db
      .prepare(
        `INSERT INTO ranked_claims (user_id, level, at)
         SELECT ?2, json_extract(j.value, '$.level'), ?3 FROM json_each(?1) j WHERE true
         ON CONFLICT DO NOTHING`,
      )
      .bind(rows, userId, now),
    walletStatement(db, userId),
  ]);
  const credited = (results[0].results ?? []) as {
    caps: number;
    skin: string | null;
  }[];
  return {
    granted: {
      caps: credited.reduce((s, r) => s + r.caps, 0),
      skins: credited.flatMap((r) => (r.skin ? [r.skin] : [])),
    },
    wallet: walletFromResult(results[5]),
  };
}
