// Admin grants and seasons (§5.2 /admin/grant, §5.6 /admin/season), and the
// equip check (PUT /users/@me/equipped).

import type {
  AdminGrantRequest,
  AdminSeasonRequestSchema,
  EquipRequest,
  Wallet,
} from "@openfront/shared/FrontlinerApiSchemas";
import { ApiErrorCode } from "@openfront/shared/FrontlinerApiSchemas";
import type { SeasonDef } from "@openfront/shared/FrontlinerCatalog";
import type { z } from "zod";
import { HttpError } from "../../http";
import {
  currentSeason,
  first,
  seasonFromRow,
  type SeasonRow,
  type SkinRow,
  type UserRow,
} from "../db";
import { LedgerReason, walletFromResult, walletStatement } from "./common";

export interface GrantResult {
  publicId: string;
  wallet: Wallet;
}

/**
 * Applies an admin grant. Every grant writes one ledger row (reason 'admin',
 * a fresh ref) carrying the CAPS and ticket deltas, so the ledger always sums
 * to the wallet.
 */
export async function adminGrant(
  db: D1Database,
  req: AdminGrantRequest,
  now: number = Date.now(),
): Promise<GrantResult> {
  const user = await first<UserRow>(
    db,
    `SELECT * FROM users WHERE public_id = ? AND deleted_at IS NULL`,
    req.publicId,
  );
  if (!user) throw new HttpError(404, ApiErrorCode.NotFound, "no such player");
  if (req.skin !== undefined) {
    const skin = await first<SkinRow>(
      db,
      `SELECT * FROM skins WHERE id = ?`,
      req.skin,
    );
    if (!skin)
      throw new HttpError(400, ApiErrorCode.BadRequest, "unknown skin");
  }
  const season = await currentSeason(db, now);
  const caps = req.caps ?? 0;
  const common = req.tickets?.common ?? 0;
  const rare = req.tickets?.rare ?? 0;
  const uid = user.id;

  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO wallets (user_id) VALUES (?) ON CONFLICT DO NOTHING`,
      )
      .bind(uid),
    db
      .prepare(
        `UPDATE wallets SET caps = caps + ?, common_tickets = common_tickets + ?,
                rare_tickets = rare_tickets + ? WHERE user_id = ?`,
      )
      .bind(caps, common, rare, uid),
    db
      .prepare(
        `INSERT INTO ledger (user_id, d_caps, d_common, d_rare, reason, ref, at)
         VALUES (?, ?, ?, ?, '${LedgerReason.Admin}', ?, ?)`,
      )
      .bind(uid, caps, common, rare, crypto.randomUUID(), now),
  ];
  if (req.skin !== undefined) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO owned_skins (user_id, skin_id, count, source, first_at)
           VALUES (?, ?, 1, 'admin', ?)
           ON CONFLICT (user_id, skin_id) DO UPDATE SET count = count + 1`,
        )
        .bind(uid, req.skin, now),
    );
  }
  if (req.xp !== undefined || req.premium !== undefined) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO bp_progress (user_id, season_id) VALUES (?, ?) ON CONFLICT DO NOTHING`,
        )
        .bind(uid, season.id),
      db
        .prepare(
          `UPDATE bp_progress SET xp = xp + ?, premium = max(premium, ?)
            WHERE user_id = ? AND season_id = ?`,
        )
        .bind(req.xp ?? 0, req.premium ? 1 : 0, uid, season.id),
    );
  }
  if (req.rankedXp !== undefined) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO ranked_progress (user_id, xp) VALUES (?, ?)
           ON CONFLICT (user_id) DO UPDATE SET xp = xp + excluded.xp`,
        )
        .bind(uid, req.rankedXp.xp),
    );
  }
  stmts.push(walletStatement(db, uid));
  const results = await db.batch(stmts);
  return {
    publicId: user.public_id,
    wallet: walletFromResult(results[results.length - 1]),
  };
}

export type AdminSeasonRequest = z.infer<typeof AdminSeasonRequestSchema>;

/** Creates the next season (id = latest + 1). It must start after the latest ends. */
export async function createSeason(
  db: D1Database,
  req: AdminSeasonRequest,
): Promise<SeasonDef> {
  if (req.endsAt <= req.startsAt) {
    throw new HttpError(
      400,
      ApiErrorCode.BadRequest,
      "endsAt must be after startsAt",
    );
  }
  const latest = await first<SeasonRow>(
    db,
    `SELECT * FROM seasons ORDER BY id DESC LIMIT 1`,
  );
  if (latest && req.startsAt < latest.ends_at) {
    throw new HttpError(
      409,
      "season_overlap",
      "the new season must start after the current one ends",
    );
  }
  const id = (latest?.id ?? 0) + 1;
  const row = await first<SeasonRow>(
    db,
    `INSERT INTO seasons (id, starts_at, ends_at, max_level, xp_per_level, premium_price_caps)
     VALUES (?, ?, ?, ?, ?, ?) RETURNING *`,
    id,
    req.startsAt,
    req.endsAt,
    req.maxLevel,
    req.xpPerLevel,
    req.premiumPriceCaps,
  );
  if (!row) throw new HttpError(500, ApiErrorCode.Internal);
  return seasonFromRow(row);
}

/**
 * Sets or clears equipped items. A skin or pattern must be in owned_skins
 * (403 not_owned); null unequips; an absent field is left alone.
 */
export async function setEquipped(
  db: D1Database,
  userId: string,
  req: EquipRequest,
): Promise<void> {
  const stmts: D1PreparedStatement[] = [];
  for (const slot of ["skin", "pattern"] as const) {
    const item = req[slot];
    if (item === undefined) continue;
    if (item === null) {
      stmts.push(
        db
          .prepare(`DELETE FROM equipped WHERE user_id = ? AND slot = ?`)
          .bind(userId, slot),
      );
      continue;
    }
    const owned = await first<{ n: number }>(
      db,
      `SELECT 1 AS n FROM owned_skins WHERE user_id = ? AND skin_id = ?`,
      userId,
      item,
    );
    if (!owned) throw new HttpError(403, ApiErrorCode.NotOwned);
    stmts.push(
      db
        .prepare(
          `INSERT INTO equipped (user_id, slot, item) VALUES (?, ?, ?)
           ON CONFLICT (user_id, slot) DO UPDATE SET item = excluded.item`,
        )
        .bind(userId, slot, item),
    );
  }
  if (stmts.length > 0) await db.batch(stmts);
}
