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
import { HttpError, type AdminPrincipal } from "../../http";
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
  /**
   * False when this requestId was already granted to this player: nothing
   * changed (a retry after a timeout), and `wallet` is the current one.
   */
  applied: boolean;
}

/** ledger.actor for a requireAdmin principal. */
export function grantActor(p: AdminPrincipal): string {
  return p.kind === "api_key" ? "api_key" : `user:${p.userId}`;
}

/**
 * Applies an admin grant. Every grant writes one ledger row (reason 'admin',
 * ref = the request's requestId or a fresh UUID; ledger.note and
 * ledger.actor record why and who) carrying the CAPS, ticket and Plutonium
 * deltas, so the ledger always sums to the wallet. This is the only way to
 * grant Plutonium outside the reward tracks (tournament prizes), and the only
 * way outside the battle pass to grant crate tickets.
 *
 * With a requestId the grant is idempotent per player: every statement is
 * guarded by "no ledger row for this ref yet" and the ledger row is written
 * last (economy/common.ts), so a retried prize is credited once.
 */
export async function adminGrant(
  db: D1Database,
  req: AdminGrantRequest,
  actor: AdminPrincipal | null = null,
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
  const plutonium = req.plutonium ?? 0;
  const uid = user.id;
  const ref = req.requestId ?? crypto.randomUUID();
  const reason = LedgerReason.Admin;
  // Binds ?1 = user id, ?2 = ref (every statement below starts with them).
  const open = `NOT EXISTS (SELECT 1 FROM ledger WHERE user_id = ?1 AND reason = '${reason}' AND ref = ?2)`;

  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO wallets (user_id) VALUES (?) ON CONFLICT DO NOTHING`,
      )
      .bind(uid),
    db
      .prepare(
        `UPDATE wallets SET caps = caps + ?3, common_tickets = common_tickets + ?4,
                rare_tickets = rare_tickets + ?5, plutonium = plutonium + ?6
          WHERE user_id = ?1 AND ${open}`,
      )
      .bind(uid, ref, caps, common, rare, plutonium),
  ];
  if (req.skin !== undefined) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO owned_skins (user_id, skin_id, count, source, first_at)
           SELECT ?1, ?3, 1, 'admin', ?4 WHERE ${open}
           ON CONFLICT (user_id, skin_id) DO UPDATE SET count = count + 1`,
        )
        .bind(uid, ref, req.skin, now),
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
          `UPDATE bp_progress SET xp = xp + ?3, premium = max(premium, ?4)
            WHERE user_id = ?1 AND season_id = ?5 AND ${open}`,
        )
        .bind(uid, ref, req.xp ?? 0, req.premium ? 1 : 0, season.id),
    );
  }
  if (req.rankedXp !== undefined) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO ranked_progress (user_id, xp) SELECT ?1, ?3 WHERE ${open}
           ON CONFLICT (user_id) DO UPDATE SET xp = xp + excluded.xp`,
        )
        .bind(uid, ref, req.rankedXp.xp),
    );
  }
  // Last: closes `open` for every statement above.
  const ledgerAt = stmts.length;
  stmts.push(
    db
      .prepare(
        `INSERT INTO ledger (user_id, d_caps, d_common, d_rare, d_plutonium, reason, ref, at, actor, note)
         VALUES (?1, ?3, ?4, ?5, ?6, '${reason}', ?2, ?7, ?8, ?9)
         ON CONFLICT DO NOTHING`,
      )
      .bind(
        uid,
        ref,
        caps,
        common,
        rare,
        plutonium,
        now,
        actor ? grantActor(actor) : null,
        req.note ?? null,
      ),
  );
  stmts.push(walletStatement(db, uid));
  const results = await db.batch(stmts);
  return {
    publicId: user.public_id,
    wallet: walletFromResult(results[results.length - 1]),
    applied: (results[ledgerAt].meta?.changes ?? 0) === 1,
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
