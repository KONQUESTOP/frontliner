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
  rankedPlutonium,
  rankedReward,
  trackDuplicatePlutonium,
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

/**
 * Claims ranked levels; each level credits once (whichever mode earned it).
 *
 * Plutonium (every 25th level) is ledgered apart (reason 'ranked_pu', the
 * same ref): every claim also pays it for any claimed level that has not
 * paid it yet, so levels claimed before Plutonium existed are paid too
 * (migration 0013 back-paid those at deploy).
 *
 * The level 100 skin, when already owned (bought in the store or pulled from
 * a crate), still lands as a duplicate and pays its store price in Plutonium.
 */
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
      dup: 0,
    };
  });
  // The level 100 epic, already owned, pays its duplicate Plutonium (read
  // before the batch). The common skins every 10th level do not: several
  // are crate and store commons too.
  const capstone = (i: (typeof items)[number]) =>
    i.level === RANKED_MAX_LEVEL && i.skin !== null;
  const skinIds = [
    ...new Set(items.flatMap((i) => (capstone(i) ? [i.skin!] : []))),
  ];
  if (skinIds.length > 0) {
    const owned = await all<{ skin_id: string }>(
      db,
      `SELECT skin_id FROM owned_skins
        WHERE user_id = ? AND skin_id IN (SELECT value FROM json_each(?))`,
      userId,
      JSON.stringify(skinIds),
    );
    const have = new Set(owned.map((o) => o.skin_id));
    for (const i of items)
      if (capstone(i) && have.has(i.skin!))
        i.dup = trackDuplicatePlutonium(i.skin!);
  }
  const puItems: { ref: string; level: number; plutonium: number }[] = [];
  for (let lv = 1; lv <= level; lv++) {
    const plutonium = rankedPlutonium(lv);
    if (plutonium > 0)
      puItems.push({ ref: rankedRef(lv), level: lv, plutonium });
  }

  const rows = JSON.stringify(items);
  const puRows = JSON.stringify(puItems);
  const reason = LedgerReason.Ranked;
  const puReason = LedgerReason.RankedPlutonium;
  const fresh = `SELECT json_extract(j.value, '$.ref') AS ref,
                        json_extract(j.value, '$.level') AS level,
                        json_extract(j.value, '$.caps') AS caps,
                        json_extract(j.value, '$.dup') AS dup,
                        json_extract(j.value, '$.skin') AS skin
                   FROM json_each(?1) j
                  WHERE NOT EXISTS (SELECT 1 FROM ledger l
                                     WHERE l.user_id = ?2 AND l.reason = '${reason}'
                                       AND l.ref = json_extract(j.value, '$.ref'))
                    AND NOT EXISTS (SELECT 1 FROM ranked_claims c
                                     WHERE c.user_id = ?2
                                       AND c.level = json_extract(j.value, '$.level'))`;
  // Plutonium levels claimed (now or earlier) that have not paid it yet;
  // evaluated after this batch's ranked_claims insert.
  const owed = `SELECT json_extract(j.value, '$.ref') AS ref,
                       json_extract(j.value, '$.plutonium') AS plutonium
                  FROM json_each(?1) j
                 WHERE EXISTS (SELECT 1 FROM ranked_claims c
                                WHERE c.user_id = ?2
                                  AND c.level = json_extract(j.value, '$.level'))
                   AND NOT EXISTS (SELECT 1 FROM ledger l
                                    WHERE l.user_id = ?2 AND l.reason = '${puReason}'
                                      AND l.ref = json_extract(j.value, '$.ref'))`;
  const results = await db.batch([
    db.prepare(fresh).bind(rows, userId),
    db
      .prepare(
        `UPDATE wallets SET caps = caps + (SELECT coalesce(sum(caps), 0) FROM (${fresh})),
                plutonium = plutonium + (SELECT coalesce(sum(dup), 0) FROM (${fresh}))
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
        `INSERT INTO ledger (user_id, d_caps, d_common, d_rare, d_plutonium, reason, ref, at)
         SELECT ?2, caps, 0, 0, dup, '${reason}', ref, ?3 FROM (${fresh}) WHERE true
         ON CONFLICT DO NOTHING`,
      )
      .bind(rows, userId, now),
    // Last of the level credits: the claim marks that close `fresh` above.
    db
      .prepare(
        `INSERT INTO ranked_claims (user_id, level, at)
         SELECT ?2, json_extract(j.value, '$.level'), ?3 FROM json_each(?1) j WHERE true
         ON CONFLICT DO NOTHING`,
      )
      .bind(rows, userId, now),
    // The Plutonium: read, credit, then the ledger rows that close `owed`.
    db.prepare(owed).bind(puRows, userId),
    db
      .prepare(
        `UPDATE wallets SET
           plutonium = plutonium + (SELECT coalesce(sum(plutonium), 0) FROM (${owed}))
         WHERE user_id = ?2`,
      )
      .bind(puRows, userId),
    db
      .prepare(
        `INSERT INTO ledger (user_id, d_plutonium, reason, ref, at)
         SELECT ?2, plutonium, '${puReason}', ref, ?3 FROM (${owed}) WHERE true
         ON CONFLICT DO NOTHING`,
      )
      .bind(puRows, userId, now),
    walletStatement(db, userId),
  ]);
  const credited = (results[0].results ?? []) as {
    caps: number;
    dup: number;
    skin: string | null;
  }[];
  const paid = (results[5].results ?? []) as { plutonium: number }[];
  return {
    granted: {
      caps: credited.reduce((s, r) => s + r.caps, 0),
      skins: credited.flatMap((r) => (r.skin ? [r.skin] : [])),
      duplicates: credited.flatMap((r) =>
        r.skin && r.dup > 0 ? [r.skin] : [],
      ),
      plutonium:
        credited.reduce((s, r) => s + r.dup, 0) +
        paid.reduce((s, r) => s + r.plutonium, 0),
    },
    wallet: walletFromResult(results[8]),
  };
}
