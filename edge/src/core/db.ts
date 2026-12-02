// D1 row types (edge/migrations/*.sql) and the small helpers every package
// shares. Conventions (§3): ids are TEXT, times are INTEGER ms, CAPS are
// INTEGER, clan tags are stored UPPERCASE, booleans are 0/1.

import { SEASONS, type SeasonDef } from "@openfront/shared/FrontlinerCatalog";
import { passMaxLevel } from "@openfront/shared/FrontlinerRewards";

export type Bool01 = 0 | 1;
export type UserRole = "user" | "mod" | "admin" | "root" | "flagged" | "banned";

export interface UserRow {
  id: string;
  public_id: string;
  username: string | null;
  role: UserRole;
  created_at: number;
  last_login_at: number | null;
  deleted_at: number | null;
  strikes: number;
  rl_tokens: number;
  rl_at: number;
  created_ip_hash: string | null;
  /** 1 for an admin-created bot account (migration 0010). Internal only. */
  is_bot?: number;
}

export interface IdentityRow {
  provider: "discord" | "google" | "crazygames";
  provider_user_id: string;
  user_id: string;
  email: string | null;
  display_name: string | null;
  avatar: string | null;
  discriminator: string | null;
  linked_at: number;
}

export interface SessionRow {
  id: string;
  user_id: string;
  provider: string;
  secret_hash: string;
  prev_secret_hash: string | null;
  rotated_at: number | null;
  created_at: number;
  expires_at: number;
  user_agent: string | null;
}

export interface JoinPassRow {
  user_id: string;
  ip_hash: string;
  expires_at: number;
}

export interface SkinRow {
  id: string;
  rarity: "common" | "rare" | "epic" | "legendary";
  url: string;
  tiled: Bool01;
  ranked_only: Bool01;
  crate_pool: "common" | "rare" | null;
  active: Bool01;
}

export interface WalletRow {
  user_id: string;
  caps: number;
  common_tickets: number;
  rare_tickets: number;
  /** Migration 0012. */
  plutonium: number;
}

export interface OwnedSkinRow {
  user_id: string;
  skin_id: string;
  count: number;
  source: string; // crate | pass | ranked | admin
  first_at: number;
}

export interface EquippedRow {
  user_id: string;
  slot: string; // skin | pattern
  item: string;
}

export interface SeasonRow {
  id: number;
  starts_at: number;
  ends_at: number;
  max_level: number;
  xp_per_level: number;
  premium_price_caps: number | null;
}

export interface BpProgressRow {
  user_id: string;
  season_id: number;
  xp: number;
  premium: Bool01;
  xp_day: number;
  xp_today: number;
}

export interface BpClaimRow {
  user_id: string;
  season_id: number;
  track: "free" | "premium";
  level: number;
  at: number;
}

/** The one ranked track that 1v1 and 2v2 both feed (migration 0006). */
export interface RankedProgressRow {
  user_id: string;
  xp: number;
}

export interface RankedClaimRow {
  user_id: string;
  level: number;
  at: number;
}

export interface CrateOpenRow {
  id: string;
  user_id: string;
  kind: "common" | "rare";
  roll_ppm: number;
  pick: number | null;
  result_skin: string | null;
  duplicate: Bool01;
  at: number;
}

export interface LedgerRow {
  id: number;
  user_id: string;
  d_caps: number;
  d_common: number;
  d_rare: number;
  /** Migration 0012. */
  d_plutonium: number;
  /** bp | bp_pu | ranked | ranked_pu | crate | admin | premium | game | store | ... */
  reason: string;
  ref: string;
  at: number;
  /** Migration 0014: the admin who made an 'admin' grant ('api_key' | 'user:<id>'). */
  actor: string | null;
  /** Migration 0014: an 'admin' grant's note. */
  note: string | null;
}

/** Migration 0012: one row per store purchase (id = the requestId). */
export interface StorePurchaseRow {
  id: string;
  user_id: string;
  day: number;
  skin_id: string;
  currency: "plutonium" | "caps";
  price: number;
  at: number;
}

export interface ClanRow {
  tag: string;
  name: string;
  description: string;
  discord_url: string | null;
  is_open: Bool01;
  created_by: string;
  created_at: number;
}

export interface ClanMemberRow {
  user_id: string;
  tag: string;
  role: "leader" | "officer" | "member";
  joined_at: number;
}

export interface ClanRequestRow {
  user_id: string;
  tag: string;
  created_at: number;
}

export interface ClanBanRow {
  tag: string;
  user_id: string;
  banned_by: string;
  reason: string | null;
  created_at: number;
}

export type VerifyState = "none" | "pending" | "verified" | "rejected";

export interface GameRow {
  game_id: string;
  bucket: string;
  ranked_type: string | null;
  map: string | null;
  private: Bool01;
  started_at: number | null;
  duration_s: number | null;
  human_count: number;
  winner_json: string | null;
  stats_agreed: Bool01;
  git_commit: string;
  verify_state: VerifyState;
  applied: Bool01;
  ingested_at: number;
  /** 1 only for games the edge Matchmaking DO created. */
  matchmade: Bool01;
}

export interface GamePlayerRow {
  game_id: string;
  client_id: string;
  user_id: string | null;
  username: string;
  clan_tag: string | null;
  team: number | null;
  won: Bool01;
  ip_group: string | null;
  /** "winner|statsDigest" the client voted, for verifier strikes. */
  vote: string | null;
}

export interface PlayerStatsRow {
  user_id: string;
  mode: "1v1" | "2v2" | "ffa";
  wins: number;
  losses: number;
  elo: number;
  peak_elo: number;
  last_game_at: number | null;
}

export interface ClanStatsRow {
  tag: string;
  user_id: string;
  mode: string;
  wins: number;
  games: number;
}

export interface BoardCacheRow {
  key: string;
  json: string;
  at: number;
}

export type AccountVerificationStatus =
  | "none"
  | "verified"
  | "needs_review"
  | "revoked";

/** 0008: one row per evaluated account (a missing row reads as 'none'). */
export interface AccountVerificationRow {
  user_id: string;
  status: AccountVerificationStatus;
  source: "auto" | "admin" | null;
  email_verified: Bool01 | null;
  games: number;
  evaluated_at: number | null;
  verified_at: number | null;
  review_since: number | null;
  decided_at: number | null;
  decided_by: string | null;
  reason: string | null;
  /** 0009: why it is in needs_review (admins only). */
  review_reason: VerificationReviewReason | null;
  /** 0009: 1 = every sign-in so far came from a hosting / VPN network. */
  network_risk: Bool01 | null;
}

export type VerificationReviewReason =
  | "device"
  | "network"
  | "linked_later"
  | "discord_block"
  | "network_risk";

/** 0008: salted anti-alt signals (never a raw IP or device id). */
export interface AccountSignalRow {
  user_id: string;
  kind: "ip" | "dev";
  hash: string;
  first_at: number;
  last_at: number;
}

// --- Ids ------------------------------------------------------------------------------

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** A new user id: a dashed UUID v4 (= JWT sub as base64url = GameRecord persistentID). */
export function newUserId(): string {
  return crypto.randomUUID();
}

/** A 10-char base62 public id, unbiased (rejection sampling). */
export function newPublicId(length = 10): string {
  let out = "";
  const buf = new Uint8Array(length * 2);
  while (out.length < length) {
    crypto.getRandomValues(buf);
    for (const b of buf) {
      if (b < 248 && out.length < length) out += BASE62[b % 62]; // 248 = 4*62
    }
  }
  return out;
}

/** Random bytes as base64url, no padding (session ids and secrets). */
export function randomToken(bytes = 16): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return bytesToBase64url(buf);
}

export function bytesToBase64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// --- Queries --------------------------------------------------------------------------

export async function first<T>(
  db: D1Database,
  sql: string,
  ...params: unknown[]
): Promise<T | null> {
  return db
    .prepare(sql)
    .bind(...params)
    .first<T>();
}

export async function all<T>(
  db: D1Database,
  sql: string,
  ...params: unknown[]
): Promise<T[]> {
  const res = await db
    .prepare(sql)
    .bind(...params)
    .all<T>();
  return res.results;
}

/** Rows a write statement changed (D1 meta.changes). */
export function changes(result: D1Result): number {
  return result.meta?.changes ?? 0;
}

/** True when a D1 error is a constraint failure (CHECK, UNIQUE, FK, NOT NULL). */
export function isConstraintError(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return /constraint failed|SQLITE_CONSTRAINT/i.test(msg);
}

// --- Seasons --------------------------------------------------------------------------

export function seasonFromRow(r: SeasonRow): SeasonDef {
  return {
    id: r.id,
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    maxLevel: passMaxLevel(r.max_level),
    xpPerLevel: r.xp_per_level,
    premiumPriceCaps: r.premium_price_caps,
  };
}

/**
 * The season running at `now`: the latest one that has started. Falls back to
 * the newest seeded season when none has started (or the table is empty), so
 * a fresh database always has a season.
 */
export async function currentSeason(
  db: D1Database,
  now: number = Date.now(),
): Promise<SeasonDef> {
  const row = await first<SeasonRow>(
    db,
    `SELECT * FROM seasons WHERE starts_at <= ? ORDER BY starts_at DESC LIMIT 1`,
    now,
  );
  if (row) return seasonFromRow(row);
  const any = await first<SeasonRow>(
    db,
    `SELECT * FROM seasons ORDER BY id DESC LIMIT 1`,
  );
  return any ? seasonFromRow(any) : SEASONS[SEASONS.length - 1];
}

// --- New accounts -----------------------------------------------------------------------

export interface NewUser {
  id: string;
  publicId: string;
  username: string | null;
  role?: UserRole;
  createdIpHash?: string | null;
  now: number;
  seasonId: number;
}

/**
 * The statements that create an account's rows (users, wallets, bp_progress),
 * for one atomic batch. WP2 adds the identity row to the same batch; tests use
 * it for fixtures.
 */
export function newUserStatements(
  db: D1Database,
  u: NewUser,
): D1PreparedStatement[] {
  return [
    db
      .prepare(
        `INSERT INTO users (id, public_id, username, role, created_at, last_login_at, created_ip_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        u.id,
        u.publicId,
        u.username,
        u.role ?? "user",
        u.now,
        u.now,
        u.createdIpHash ?? null,
      ),
    db.prepare(`INSERT INTO wallets (user_id) VALUES (?)`).bind(u.id),
    db
      .prepare(
        `INSERT INTO bp_progress (user_id, season_id) VALUES (?, ?) ON CONFLICT DO NOTHING`,
      )
      .bind(u.id, u.seasonId),
  ];
}

/** Clan tags are stored and compared uppercase. */
export function normalizeTag(tag: string): string {
  return tag.trim().toUpperCase();
}
