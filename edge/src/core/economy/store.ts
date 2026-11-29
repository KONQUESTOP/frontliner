// The daily store (GET /papi/store, POST /papi/store/purchase). The rotation
// is FrontlinerStore.storeRotation(UTC day, seed); this file is the authority
// that sells from it.
//
// A purchase is one D1 batch, `requestId` the idempotency key (as for crate
// opens):
//   0. ledger row (reason 'store', ref requestId, the negative CAPS or
//      Plutonium delta) IF no purchase with this id exists, the balance
//      covers the price, the skin is not owned and today's purchase cap is
//      not reached. This row is the gate for the rest.
//   1. wallet: -price                     IF the gate row exists AND no purchase row yet
//   2. owned_skins (source 'store')       IF the same
//   3. store_purchases row                IF the gate row exists (ON CONFLICT DO NOTHING)
// The rotation, the currency and the price are checked before the batch: they
// are pure functions of the day, so no row has to hold them. A replay of the
// same id returns the recorded purchase and changes nothing; the wallet's
// CHECK (>= 0) constraints are the last guard.

import type {
  StorePurchaseRequest,
  StorePurchaseResponse,
  StoreRotationResponse,
} from "@openfront/shared/FrontlinerApiSchemas";
import { ApiErrorCode } from "@openfront/shared/FrontlinerApiSchemas";
import {
  DEFAULT_STORE_ROTATION_SEED,
  findOffer,
  offerPrice,
  STORE_OFFERS_PER_DAY,
  storeDay,
  storeRotation,
  type StoreRotation,
} from "@openfront/shared/FrontlinerStore";
import type { Env } from "../../env";
import { HttpError } from "../../http";
import { first, type StorePurchaseRow } from "../db";
import {
  LedgerReason,
  readWallet,
  walletFromResult,
  walletStatement,
} from "./common";

/** Purchases one account can make per UTC day (one per offer). */
export const STORE_DAILY_PURCHASE_CAP = STORE_OFFERS_PER_DAY;

/** The rotation seed: the STORE_ROTATION_SEED secret, or the public default. */
export function storeSeed(env: Pick<Env, "STORE_ROTATION_SEED">): string {
  const seed = env.STORE_ROTATION_SEED?.trim();
  if (seed === undefined || seed === "") return DEFAULT_STORE_ROTATION_SEED;
  return seed;
}

export function rotationAt(seed: string, now: number): StoreRotation {
  return storeRotation(storeDay(now), seed);
}

/** GET /papi/store: today's rotation (public, the same for everyone). */
export function storeRotationResponse(
  seed: string,
  now: number = Date.now(),
): StoreRotationResponse {
  const r = rotationAt(seed, now);
  return {
    day: r.day,
    startsAt: r.startsAt,
    endsAt: r.endsAt,
    offers: r.offers.map((o) => ({ ...o })),
  };
}

export interface PurchaseOptions {
  now?: number;
}

export async function purchaseSkin(
  db: D1Database,
  userId: string,
  seed: string,
  req: StorePurchaseRequest,
  opts: PurchaseOptions = {},
): Promise<StorePurchaseResponse> {
  const now = opts.now ?? Date.now();

  const existing = await first<StorePurchaseRow>(
    db,
    `SELECT * FROM store_purchases WHERE id = ?`,
    req.requestId,
  );
  if (existing) return replay(db, userId, existing);

  const rotation = rotationAt(seed, now);
  const offer = findOffer(rotation, req.skinId);
  if (!offer) throw new HttpError(409, ApiErrorCode.NotInRotation);
  const price = offerPrice(offer, req.currency);
  if (price === null || price !== req.price) {
    throw new HttpError(409, ApiErrorCode.PriceMismatch);
  }

  const owned = await first<{ n: number }>(
    db,
    `SELECT 1 AS n FROM owned_skins WHERE user_id = ? AND skin_id = ?`,
    userId,
    req.skinId,
  );
  if (owned) throw new HttpError(409, ApiErrorCode.AlreadyOwned);

  const col = req.currency === "caps" ? "caps" : "plutonium";
  const dCaps = req.currency === "caps" ? price : 0;
  const dPlutonium = req.currency === "plutonium" ? price : 0;
  const reason = LedgerReason.Store;
  const gate = `EXISTS (SELECT 1 FROM ledger WHERE user_id = ?1 AND reason = '${reason}' AND ref = ?2)`;
  const notBought = `NOT EXISTS (SELECT 1 FROM store_purchases WHERE id = ?2)`;

  const results = await db.batch([
    db
      .prepare(
        `INSERT INTO ledger (user_id, d_caps, d_common, d_rare, d_plutonium, reason, ref, at)
         SELECT ?1, -?3, 0, 0, -?4, '${reason}', ?2, ?5
          WHERE (SELECT ${col} FROM wallets WHERE user_id = ?1) >= ?6
            AND ${notBought}
            AND NOT EXISTS (SELECT 1 FROM owned_skins WHERE user_id = ?1 AND skin_id = ?7)
            AND (SELECT count(*) FROM store_purchases WHERE user_id = ?1 AND day = ?8) < ${STORE_DAILY_PURCHASE_CAP}
         ON CONFLICT DO NOTHING`,
      )
      .bind(
        userId,
        req.requestId,
        dCaps,
        dPlutonium,
        now,
        price,
        req.skinId,
        rotation.day,
      ),
    db
      .prepare(
        `UPDATE wallets SET ${col} = ${col} - ?3
          WHERE user_id = ?1 AND ${notBought} AND ${gate}`,
      )
      .bind(userId, req.requestId, price),
    db
      .prepare(
        `INSERT INTO owned_skins (user_id, skin_id, count, source, first_at)
         SELECT ?1, ?3, 1, 'store', ?4 WHERE ${notBought} AND ${gate}
         ON CONFLICT (user_id, skin_id) DO NOTHING`,
      )
      .bind(userId, req.requestId, req.skinId, now),
    db
      .prepare(
        `INSERT INTO store_purchases (id, user_id, day, skin_id, currency, price, at)
         SELECT ?2, ?1, ?3, ?4, ?5, ?6, ?7 WHERE ${gate}
         ON CONFLICT (id) DO NOTHING`,
      )
      .bind(
        userId,
        req.requestId,
        rotation.day,
        req.skinId,
        req.currency,
        price,
        now,
      ),
    walletStatement(db, userId),
  ]);

  if ((results[0].meta?.changes ?? 0) === 1) {
    return {
      skinId: req.skinId,
      currency: req.currency,
      price,
      wallet: walletFromResult(results[4]),
    };
  }

  // Not bought by this request: a racing replay, the skin already owned, the
  // daily cap, or the balance.
  const raced = await first<StorePurchaseRow>(
    db,
    `SELECT * FROM store_purchases WHERE id = ?`,
    req.requestId,
  );
  if (raced) return replay(db, userId, raced);
  const nowOwned = await first<{ n: number }>(
    db,
    `SELECT 1 AS n FROM owned_skins WHERE user_id = ? AND skin_id = ?`,
    userId,
    req.skinId,
  );
  if (nowOwned) throw new HttpError(409, ApiErrorCode.AlreadyOwned);
  const today = await first<{ n: number }>(
    db,
    `SELECT count(*) AS n FROM store_purchases WHERE user_id = ? AND day = ?`,
    userId,
    rotation.day,
  );
  if ((today?.n ?? 0) >= STORE_DAILY_PURCHASE_CAP) {
    throw new HttpError(429, ApiErrorCode.DailyLimit);
  }
  throw new HttpError(400, ApiErrorCode.InsufficientBalance);
}

async function replay(
  db: D1Database,
  userId: string,
  row: StorePurchaseRow,
): Promise<StorePurchaseResponse> {
  if (row.user_id !== userId) {
    // Someone else's id: never reveal their purchase.
    throw new HttpError(409, ApiErrorCode.BadRequest, "requestId already used");
  }
  return {
    skinId: row.skin_id,
    currency: row.currency,
    price: row.price,
    wallet: await readWallet(db, userId),
  };
}
