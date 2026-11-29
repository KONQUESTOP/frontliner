// Account verification (Guest / Member / Verified ✓).
//
// A signed-in account is a Member. It becomes Verified automatically when
// every check passes:
//   1. the Discord account is at least DISCORD_MIN_AGE_DAYS old (from the
//      Discord snowflake id, nothing stored);
//   2. Discord says its email is verified (only the boolean is kept; the
//      address is dropped when the @me response is parsed);
//   3. at least GAMES_REQUIRED credited public or matchmade games, at most
//      GAMES_PER_DAY_COUNTED a UTC day (private lobbies never count);
//   4. not linked to another account (account_signals: the same salted
//      device cookie, or the same uncrowded ip group from a sign-in, a
//      refresh or a game connection, seen in the window);
//   5. good standing (not banned or flagged, no verification_blocks row).
// An account seen only from hosting / VPN networks goes to review instead.
// When signals link accounts, at most one of them auto-verifies: the final
// write is one conditional statement, and D1 runs statements one at a time.
// The others go to 'needs_review' for an admin. 'verified', 'needs_review'
// and 'revoked' are sticky: only an admin changes them, except that an
// auto-verified account that later shares a signal with an earlier verified
// one goes back to review (recheckLinks).
//
// Gates that must call requireVerified / isVerified: ranked matchmaking
// (lobby/Matchmaking.ts), clan create (routes/clans.ts) and leadership
// transfer (clans.ts), the ladder and clan skill boards (economy/boards.ts). There are no tournament routes yet: any
// future tournament endpoint MUST call requireVerified too.

import type {
  UserMeVerification,
  VerificationStatus,
} from "@openfront/shared/ApiSchemas";
import { type Env, isDev } from "../env";
import { clientIp, HttpError, ipGroup, saltedHash } from "../http";
import {
  type AccountVerificationRow,
  all,
  changes,
  first,
  type UserRole,
  type VerificationReviewReason,
} from "./db";
import { BOARDS_DIRTY_KEY } from "./economy/boards";

const DAY = 86_400_000;

export const DISCORD_MIN_AGE_DAYS = 30;
export const GAMES_REQUIRED = 4;
/** At most this many games a UTC day count toward GAMES_REQUIRED (so 2+ days). */
export const GAMES_PER_DAY_COUNTED = 2;
/**
 * More than this many live Verified accounts on one ip group in the window =
 * a shared network, whose ip signal links nothing. Unverified accounts never
 * count, so making alts cannot hide a network.
 */
export const CROWDED_GROUP_ACCOUNTS = 4;
/** Accounts link only on signals both were seen with in this window. */
export const SIGNAL_WINDOW_MS = 30 * DAY;
/** A signal's last_at is rewritten at most this often. */
export const SIGNAL_TOUCH_MS = DAY;
/** The cron deletes signals not seen for this long. */
export const SIGNAL_RETENTION_MS = 90 * DAY;
/** POST /auth/refresh re-evaluates a 'none' account at most this often (per isolate). */
export const REFRESH_EVAL_INTERVAL_MS = 10 * 60_000;
export const ADMIN_REVIEW_PAGE = 50;

const DISCORD_EPOCH = 1420070400000n;
const BAD_ROLES: readonly UserRole[] = ["banned", "flagged"];
const BAD_ROLES_SQL = `('banned', 'flagged')`;

// --- Pure helpers -------------------------------------------------------------------

/** When a Discord account was created (ms), from its snowflake id; null if not one. */
export function discordCreatedAt(snowflake: string): number | null {
  if (!/^\d{1,20}$/.test(snowflake)) return null;
  const ms = Number((BigInt(snowflake) >> 22n) + DISCORD_EPOCH);
  return Number.isFinite(ms) ? ms : null;
}

/** Whole days since the Discord account was created, or null. */
export function discordAgeDays(snowflake: string | null, now: number) {
  if (snowflake === null) return null;
  const created = discordCreatedAt(snowflake);
  if (created === null) return null;
  return Math.max(0, Math.floor((now - created) / DAY));
}

export function isLoopbackIp(ip: string): boolean {
  return ip === "unknown" || ip === "127.0.0.1" || ip === "::1";
}

/** The stored form of a fl_did cookie value. The raw value is never stored. */
export function deviceHash(
  env: Pick<Env, "IP_HASH_SALT">,
  deviceId: string,
): Promise<string> {
  return saltedHash(env.IP_HASH_SALT, "dev:" + deviceId);
}

/** The verification_blocks key of a Discord account. */
export function discordBlockHash(
  env: Pick<Env, "IP_HASH_SALT">,
  discordId: string,
): Promise<string> {
  return saltedHash(env.IP_HASH_SALT, "dsc:" + discordId);
}

/** Whether the ip signal is recorded for this request (not loopback in dev). */
export function recordsIpSignal(env: Pick<Env, "GAME_ENV">, ip: string) {
  return !(isDev(env) && isLoopbackIp(ip));
}

// --- Signals ------------------------------------------------------------------------

/**
 * Upserts the account's signals; last_at moves at most once per
 * SIGNAL_TOUCH_MS, so a repeat within a day changes no row.
 */
export function recordSignalsStatements(
  db: D1Database,
  userId: string,
  signals: { ipGroup: string | null; deviceHash: string | null },
  now: number,
): D1PreparedStatement[] {
  const out: D1PreparedStatement[] = [];
  const upsert = (kind: "ip" | "dev", hash: string) =>
    db
      .prepare(
        `INSERT INTO account_signals (user_id, kind, hash, first_at, last_at)
         VALUES (?1, ?2, ?3, ?4, ?4)
         ON CONFLICT (user_id, kind, hash) DO UPDATE SET last_at = excluded.last_at
          WHERE account_signals.last_at < excluded.last_at - ${SIGNAL_TOUCH_MS}`,
      )
      .bind(userId, kind, hash, now);
  if (signals.ipGroup) out.push(upsert("ip", signals.ipGroup));
  if (signals.deviceHash) out.push(upsert("dev", signals.deviceHash));
  return out;
}

/**
 * The game connections' ip groups (game_players.ip_group) as 'ip' signals, so
 * signing in through a VPN while playing from home still links. One
 * statement; returns the accounts whose signal row was inserted or touched.
 */
export async function recordGameSignals(
  db: D1Database,
  players: ReadonlyArray<{ userId: string | null; ipGroup: string | null }>,
  now: number,
): Promise<string[]> {
  const seen = new Set<string>();
  const rows: Array<{ u: string; h: string }> = [];
  for (const p of players) {
    if (!p.userId || !p.ipGroup) continue;
    const key = p.userId + "\n" + p.ipGroup;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({ u: p.userId, h: p.ipGroup });
  }
  if (rows.length === 0) return [];
  const res = await db
    .prepare(
      `INSERT INTO account_signals (user_id, kind, hash, first_at, last_at)
       SELECT json_extract(value, '$.u'), 'ip', json_extract(value, '$.h'), ?2, ?2
         FROM json_each(?1)
        WHERE EXISTS (SELECT 1 FROM users WHERE id = json_extract(value, '$.u')
                         AND deleted_at IS NULL AND is_bot = 0)
       ON CONFLICT (user_id, kind, hash) DO UPDATE SET last_at = excluded.last_at
        WHERE account_signals.last_at < excluded.last_at - ${SIGNAL_TOUCH_MS}
       RETURNING user_id`,
    )
    .bind(JSON.stringify(rows), now)
    .all<{ user_id: string }>();
  return [...new Set((res.results ?? []).map((r) => r.user_id))];
}

/**
 * SQL condition on an 'ip' hash (with ?2 = window start): a shared network,
 * which links nothing. Crowding is measured in live accounts that are
 * already Verified on it, so a farmer cannot make their own network look
 * shared with throwaway, unverified or Google-only accounts: every account
 * that verifies there while it is not crowded is linked to the others.
 */
export const crowded = (
  hash: string,
) => `((SELECT count(DISTINCT c.user_id) FROM account_signals c
      JOIN account_verification cv ON cv.user_id = c.user_id AND cv.status = 'verified'
      JOIN users cu ON cu.id = c.user_id AND cu.deleted_at IS NULL
                   AND cu.role NOT IN ${BAD_ROLES_SQL}
     WHERE c.kind = 'ip' AND c.hash = ${hash} AND c.last_at > ?2) > ${CROWDED_GROUP_ACCOUNTS})`;

/** a = ?1's live signals, b = another account's same live signal. */
const LINK_FROM = `account_signals a
    JOIN account_signals b ON b.kind = a.kind AND b.hash = a.hash AND b.user_id <> a.user_id`;
const LINK_WHERE = `a.user_id = ?1 AND a.last_at > ?2 AND b.last_at > ?2
     AND (a.kind = 'dev' OR NOT ${crowded("a.hash")})`;
/**
 * Accounts linked to ?1 (deleted ones included; callers filter). Binds
 * ?1 = user id, ?2 = window start (now - SIGNAL_WINDOW_MS). The welcome bonus
 * (economy/welcome.ts) uses it too.
 */
export const LINKED_IDS = `SELECT b.user_id FROM ${LINK_FROM} WHERE ${LINK_WHERE}`;

/**
 * u / v describe the other account. It blocks when it is verified, under
 * review, revoked, banned or flagged; a deleted account blocks only in the
 * last four states (its signals are kept for that, see the delete).
 */
const BLOCKER_STATE = `(v.status IN ('verified', 'needs_review', 'revoked') OR u.role IN ${BAD_ROLES_SQL})
     AND (u.deleted_at IS NULL OR v.status IN ('needs_review', 'revoked')
          OR u.role IN ${BAD_ROLES_SQL})`;

/**
 * SQL condition: account ?1 shares a live, uncrowded signal (since ?2) with
 * a blocking account; `kind` limits it to one signal kind.
 */
const linkedBlocker = (kind?: "dev" | "ip") => `EXISTS (
  SELECT 1 FROM ${LINK_FROM}
    JOIN users u ON u.id = b.user_id
    LEFT JOIN account_verification v ON v.user_id = b.user_id
   WHERE ${LINK_WHERE}${kind ? ` AND a.kind = '${kind}'` : ""}
     AND ${BLOCKER_STATE})`;
const LINKED_BLOCKER = linkedBlocker();

/**
 * Re-check of verified accounts (?1 user, ?2 window start, ?3 now): of each
 * pair (?1, linked account), an auto-verified one goes to review when the
 * other one was verified earlier, or is revoked or banned. Verified is
 * otherwise sticky, so without this an alt verified once from a clean
 * setup could then be played from the main's browser and network.
 * Admin-verified accounts are left alone.
 */
const RECHECK_SQL = `UPDATE account_verification
   SET status = 'needs_review', review_since = ?3, review_reason = 'linked_later', evaluated_at = ?3
 WHERE status = 'verified' AND source = 'auto'
   AND (user_id = ?1 OR user_id IN (${LINKED_IDS}))
   AND EXISTS (
     SELECT 1 FROM users ou LEFT JOIN account_verification ov ON ov.user_id = ou.id
      WHERE ou.id <> account_verification.user_id
        AND (account_verification.user_id = ?1 OR ou.id = ?1)
        AND (ou.id = ?1 OR ou.id IN (${LINKED_IDS}))
        AND ((ov.status = 'verified' AND ou.deleted_at IS NULL
              AND ou.role NOT IN ${BAD_ROLES_SQL}
              AND (ov.verified_at < account_verification.verified_at
                   OR (ov.verified_at = account_verification.verified_at
                       AND ou.id < account_verification.user_id)))
             OR ov.status = 'revoked' OR ou.role = 'banned'))`;

/**
 * Runs the re-check for accounts whose signals just changed (a new or
 * touched row, so at most daily per signal). One batch; marks the boards
 * dirty when an account left Verified. Returns how many moved.
 */
export async function recheckLinks(
  db: D1Database,
  userIds: readonly string[],
  now: number,
): Promise<number> {
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return 0;
  const res = await db.batch(
    ids.map((id) =>
      db.prepare(RECHECK_SQL).bind(id, now - SIGNAL_WINDOW_MS, now),
    ),
  );
  const moved = res.reduce((n, r) => n + changes(r), 0);
  if (moved > 0) await boardsDirty(db, now).run();
  return moved;
}

// --- Network risk -------------------------------------------------------------------

/**
 * Hosting, VPN and tunnel networks (Cloudflare `request.cf.asn`): a clean
 * alt from one of these looks like a new person, so an account seen only
 * from them goes to review instead of auto-verifying.
 */
const HOSTING_ASNS = new Set([
  6939, // Hurricane Electric (free IPv6 tunnel broker)
  13335, // Cloudflare (WARP)
  14061, // DigitalOcean
  16509, // Amazon AWS
  14618, // Amazon AWS
  15169, // Google
  396982, // Google Cloud
  8075, // Microsoft Azure
  16276, // OVH
  24940, // Hetzner
  63949, // Akamai / Linode
  20473, // Vultr / Choopa
  9009, // M247 (many VPNs)
  212238, // Datacamp (many VPNs)
  60068, // CDN77 / Datacamp
  136787, // TEFINCOM (NordVPN)
  51167, // Contabo
  12876, // Scaleway
  46606, // Unified Layer
]);
const HOSTING_ORG =
  /\b(hosting|vpn|vps|datacent(er|re)|data cent(er|re)|colocation|dedicated server)/i;

/** Whether Cloudflare's network facts describe a hosting / VPN network; null if unknown. */
export function isHostingNetwork(
  cf: { asn?: unknown; asOrganization?: unknown } | null | undefined,
): boolean | null {
  if (!cf) return null;
  const asn = typeof cf.asn === "number" ? cf.asn : null;
  const org = typeof cf.asOrganization === "string" ? cf.asOrganization : "";
  if (asn === null && org === "") return null;
  return (asn !== null && HOSTING_ASNS.has(asn)) || HOSTING_ORG.test(org);
}

/**
 * Records the request's network risk: 0 once any request came from a
 * normal network (sticky), 1 while every one so far was a hosting / VPN
 * network. No statement when unknown; no row change when nothing changes.
 */
export function networkRiskStatement(
  db: D1Database,
  userId: string,
  req: Request,
): D1PreparedStatement | null {
  const hosting = isHostingNetwork(
    (req as { cf?: { asn?: unknown; asOrganization?: unknown } }).cf,
  );
  if (hosting === null) return null;
  return db
    .prepare(
      `INSERT INTO account_verification (user_id, network_risk) VALUES (?1, ?2)
       ON CONFLICT (user_id) DO UPDATE SET network_risk = excluded.network_risk
        WHERE account_verification.network_risk IS NULL
           OR (excluded.network_risk = 0 AND account_verification.network_risk = 1)`,
    )
    .bind(userId, hosting ? 1 : 0);
}

// --- Evaluation ---------------------------------------------------------------------

interface UserFacts {
  role: UserRole;
  deleted_at: number | null;
}

async function loadFacts(db: D1Database, userId: string) {
  const [v, u, d] = await db.batch([
    db
      .prepare(`SELECT * FROM account_verification WHERE user_id = ?`)
      .bind(userId),
    db.prepare(`SELECT role, deleted_at FROM users WHERE id = ?`).bind(userId),
    db
      .prepare(
        `SELECT provider_user_id FROM identities WHERE user_id = ? AND provider = 'discord'`,
      )
      .bind(userId),
  ]);
  return {
    row: (v.results[0] as AccountVerificationRow | undefined) ?? null,
    user: (u.results[0] as UserFacts | undefined) ?? null,
    discordId:
      (d.results[0] as { provider_user_id: string } | undefined)
        ?.provider_user_id ?? null,
  };
}

/**
 * Counted games of each account in the json array ?1, with its verification
 * status and stored count. Only credited (applied) public or matchmade
 * games count: a private lobby between two alts never does. At most
 * GAMES_PER_DAY_COUNTED per UTC day count, so the requirement takes at
 * least two days. Capped at GAMES_REQUIRED. Index game_players_user.
 */
const COUNT_GAMES_SQL = `WITH d AS (
    SELECT gp.user_id AS u, count(*) AS n
      FROM game_players gp JOIN games g ON g.game_id = gp.game_id
     WHERE gp.user_id IN (SELECT value FROM json_each(?1))
       AND g.applied = 1 AND (g.private = 0 OR g.matchmade = 1)
     GROUP BY gp.user_id, coalesce(g.started_at, g.ingested_at) / ${DAY}),
  c AS (SELECT u, min(sum(min(n, ${GAMES_PER_DAY_COUNTED})), ${GAMES_REQUIRED}) AS n
          FROM d GROUP BY u)
  SELECT j.value AS user_id, v.status AS status, v.games AS games, coalesce(c.n, 0) AS n
    FROM json_each(?1) j
    LEFT JOIN c ON c.u = j.value
    LEFT JOIN account_verification v ON v.user_id = j.value`;

interface GameCount {
  user_id: string;
  status: VerificationStatus | null;
  games: number | null;
  n: number;
}

async function countGames(
  db: D1Database,
  userIds: readonly string[],
): Promise<GameCount[]> {
  return all<GameCount>(db, COUNT_GAMES_SQL, JSON.stringify(userIds));
}

/** Counted games (see COUNT_GAMES_SQL), up to GAMES_REQUIRED. */
export async function creditedGames(
  db: D1Database,
  userId: string,
): Promise<number> {
  return (await countGames(db, [userId]))[0]?.n ?? 0;
}

const SELECT_ROW = `SELECT * FROM account_verification WHERE user_id = ?`;

/**
 * Runs the automatic checks for a not-yet-settled account and stores the
 * outcome. A settled account (verified / needs_review / revoked) is returned
 * as is (only a fresh emailVerified flag is written). Null when the account
 * does not exist or is deleted.
 *
 * `emailVerified` comes only from a Discord OAuth callback. `touch` forces
 * the evaluated_at write; otherwise a 'none' row is rewritten only when
 * games or the email flag changed, so a refresh that changes nothing
 * writes nothing.
 */
export async function evaluateVerification(
  db: D1Database,
  userId: string,
  now: number,
  opts: { emailVerified?: boolean; touch?: boolean } = {},
): Promise<AccountVerificationRow | null> {
  const { row, user, discordId } = await loadFacts(db, userId);
  if (!user || user.deleted_at !== null) return null;
  const freshEmail =
    opts.emailVerified === undefined ? undefined : opts.emailVerified ? 1 : 0;

  if (row && row.status !== "none") {
    if (freshEmail !== undefined && row.email_verified !== freshEmail) {
      await db
        .prepare(
          `UPDATE account_verification SET email_verified = ? WHERE user_id = ?`,
        )
        .bind(freshEmail, userId)
        .run();
      return { ...row, email_verified: freshEmail };
    }
    return row;
  }

  const email = freshEmail ?? row?.email_verified ?? null;
  const games = await creditedGames(db, userId);
  const age = discordAgeDays(discordId, now);
  const pass =
    age !== null &&
    age >= DISCORD_MIN_AGE_DAYS &&
    email === 1 &&
    games >= GAMES_REQUIRED &&
    !BAD_ROLES.includes(user.role);

  if (!pass) {
    const same =
      row !== null && row.games === games && row.email_verified === email;
    if (same && !opts.touch) return row;
    await db
      .prepare(
        `INSERT INTO account_verification (user_id, status, games, email_verified, evaluated_at)
         VALUES (?1, 'none', ?2, ?3, ?4)
         ON CONFLICT (user_id) DO UPDATE SET games = ?2, email_verified = ?3, evaluated_at = ?4
          WHERE account_verification.status = 'none'`,
      )
      .bind(userId, games, email, now)
      .run();
    return first<AccountVerificationRow>(db, SELECT_ROW, userId);
  }

  const toReview = (reasonSql: string) =>
    db
      .prepare(
        `INSERT INTO account_verification (user_id, status, games, email_verified, evaluated_at,
                                           review_since, review_reason)
         SELECT ?1, 'needs_review', ?3, ?4, ?5, ?5, ${reasonSql}
         ON CONFLICT (user_id) DO UPDATE SET status = 'needs_review', games = ?3,
                email_verified = ?4, evaluated_at = ?5, review_since = ?5,
                review_reason = excluded.review_reason
          WHERE account_verification.status = 'none'`,
      )
      .bind(userId, now - SIGNAL_WINDOW_MS, games, email, now)
      .run();

  // Every sign-in so far came from a hosting / VPN network: an admin decides.
  if (row?.network_risk === 1) {
    await toReview(`'network_risk'`);
    return first<AccountVerificationRow>(db, SELECT_ROW, userId);
  }

  // Every other check passed: verify unless a linked account blocks it. One
  // statement, so two linked accounts racing cannot both verify.
  const res = await db
    .prepare(
      `INSERT INTO account_verification (user_id, status, source, games, email_verified, evaluated_at, verified_at)
       SELECT ?1, 'verified', 'auto', ?3, ?4, ?5, ?5
        WHERE NOT ${LINKED_BLOCKER}
          AND EXISTS (SELECT 1 FROM users WHERE id = ?1 AND deleted_at IS NULL
                         AND role NOT IN ${BAD_ROLES_SQL})
       ON CONFLICT (user_id) DO UPDATE SET status = 'verified', source = 'auto', games = ?3,
              email_verified = ?4, evaluated_at = ?5, verified_at = ?5
        WHERE account_verification.status = 'none'`,
    )
    .bind(userId, now - SIGNAL_WINDOW_MS, games, email, now)
    .run();
  if (changes(res) === 0) {
    // Linked to another account (or settled meanwhile): an admin decides.
    await toReview(
      `CASE WHEN ${linkedBlocker("dev")} THEN 'device' ELSE 'network' END`,
    );
  } else {
    // A new ladder and clan-board entry.
    await boardsDirty(db, now).run();
  }
  return first<AccountVerificationRow>(db, SELECT_ROW, userId);
}

/**
 * A Discord id whose earlier account was deleted while revoked, banned,
 * flagged or under review: the new account goes straight to review. One
 * statement (no-op otherwise).
 */
export function discordBlockStatement(
  db: D1Database,
  userId: string,
  blockHash: string,
  now: number,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO account_verification (user_id, status, evaluated_at, review_since, review_reason)
       SELECT ?1, 'needs_review', ?3, ?3, 'discord_block'
        WHERE EXISTS (SELECT 1 FROM verification_blocks WHERE discord_hash = ?2)
       ON CONFLICT (user_id) DO UPDATE SET status = 'needs_review', review_since = ?3,
              review_reason = 'discord_block'
        WHERE account_verification.status = 'none'`,
    )
    .bind(userId, blockHash, now);
}

/**
 * After a game credited `userIds`: records the game connections' ip groups
 * (`players`) as signals and re-checks the verified accounts whose signals
 * changed, stores every unsettled account's game count in one statement, and
 * runs the full evaluation only for those that now reach GAMES_REQUIRED.
 * A handful of queries per game whatever its size. Never throws (a failed
 * evaluation must not fail an ingest or a verdict).
 */
export async function evaluateAfterGame(
  db: D1Database,
  userIds: readonly string[],
  now: number,
  players: ReadonlyArray<{
    userId: string | null;
    ipGroup: string | null;
  }> = [],
): Promise<void> {
  try {
    const touched = await recordGameSignals(db, players, now);
    const ids = [...new Set(userIds)];
    if (ids.length > 0) {
      const counts = await countGames(db, ids);
      const open = counts.filter(
        (c) => c.status === null || c.status === "none",
      );
      const changed = open.filter((c) => c.games !== c.n);
      if (changed.length > 0) {
        await db
          .prepare(
            `INSERT INTO account_verification (user_id, games)
             SELECT json_extract(value, '$.u'), json_extract(value, '$.n') FROM json_each(?)
              WHERE EXISTS (SELECT 1 FROM users WHERE id = json_extract(value, '$.u'))
             ON CONFLICT (user_id) DO UPDATE SET games = excluded.games
              WHERE account_verification.status = 'none'
                AND account_verification.games <> excluded.games`,
          )
          .bind(JSON.stringify(changed.map((c) => ({ u: c.user_id, n: c.n }))))
          .run();
      }
      for (const c of open) {
        if (c.n >= GAMES_REQUIRED)
          await evaluateVerification(db, c.user_id, now);
      }
    }
    if (touched.length > 0) await recheckLinks(db, touched, now);
  } catch (e) {
    console.warn("verification after game failed", e);
  }
}

/** Last refresh evaluation per account, in this isolate (no D1 write). */
const refreshEvaluatedAt = new Map<string, number>();
const REFRESH_THROTTLE_MAX = 10_000;

/** Tests: forget the refresh throttle. */
export function resetRefreshThrottle(): void {
  refreshEvaluatedAt.clear();
}

/**
 * POST /auth/refresh: touches the signals (no row changes within a day),
 * re-checks a verified account whose signals changed, records the network
 * risk and re-evaluates a 'none' account at most every
 * REFRESH_EVAL_INTERVAL_MS per isolate, writing only when something
 * changed. Never throws; returns whether the signals were recorded.
 */
export async function verifyAtRefresh(
  env: Pick<Env, "DB" | "IP_HASH_SALT" | "GAME_ENV">,
  req: Request,
  userId: string,
  device: string,
  now: number,
): Promise<boolean> {
  let recorded = false;
  try {
    const db = env.DB;
    const ip = clientIp(req);
    const stmts = recordSignalsStatements(
      db,
      userId,
      {
        ipGroup: recordsIpSignal(env, ip) ? await ipGroup(env, ip) : null,
        deviceHash: await deviceHash(env, device),
      },
      now,
    );
    const nSignals = stmts.length;
    const risk = networkRiskStatement(db, userId, req);
    if (risk) stmts.push(risk);
    stmts.push(
      db
        .prepare(`SELECT status FROM account_verification WHERE user_id = ?`)
        .bind(userId),
    );
    const res = await db.batch(stmts);
    recorded = true;
    const row = res[res.length - 1].results[0] as
      | Pick<AccountVerificationRow, "status">
      | undefined;
    const signalsChanged = res.slice(0, nSignals).some((r) => changes(r) > 0);
    if (
      signalsChanged &&
      (row?.status === "verified" || row?.status === "revoked")
    ) {
      await recheckLinks(db, [userId], now);
    }
    const last = refreshEvaluatedAt.get(userId) ?? -Infinity;
    const due =
      (row === undefined || row.status === "none") &&
      last <= now - REFRESH_EVAL_INTERVAL_MS;
    if (due) {
      if (refreshEvaluatedAt.size >= REFRESH_THROTTLE_MAX) {
        refreshEvaluatedAt.clear();
      }
      refreshEvaluatedAt.set(userId, now);
      await evaluateVerification(db, userId, now);
    }
  } catch (e) {
    console.warn("verification at refresh failed", e);
  }
  return recorded;
}

// --- What clients see ---------------------------------------------------------------

/** The /users/@me `verification` block (pure). */
export function verificationJson(
  row:
    | (Pick<AccountVerificationRow, "status" | "email_verified" | "games"> &
        Partial<Pick<AccountVerificationRow, "review_reason">>)
    | null,
  discordId: string | null,
  role: UserRole,
  now: number,
): UserMeVerification {
  const status: VerificationStatus = row?.status ?? "none";
  const age = discordAgeDays(discordId, now);
  const roleOk = !BAD_ROLES.includes(role);
  const verified = status === "verified" && roleOk;
  // The review reason picks the failing check but is never sent itself: it
  // would tell a farmer which signal tripped. Null on rows from before 0009.
  const reason =
    status === "needs_review" ? (row?.review_reason ?? null) : null;
  const linked =
    status === "needs_review" &&
    reason !== "discord_block" &&
    reason !== "network_risk";
  return {
    level: verified ? "verified" : "member",
    verified,
    status,
    checks: {
      discordLinked: discordId !== null,
      discordAgeDays: age,
      discordAgeOk: age !== null && age >= DISCORD_MIN_AGE_DAYS,
      emailVerified:
        row?.email_verified === null || row?.email_verified === undefined
          ? null
          : row.email_verified === 1,
      games: Math.min(row?.games ?? 0, GAMES_REQUIRED),
      gamesRequired: GAMES_REQUIRED,
      notLinked: !linked,
      goodStanding:
        roleOk && status !== "revoked" && reason !== "discord_block",
    },
    requirements: {
      discordAgeDays: DISCORD_MIN_AGE_DAYS,
      games: GAMES_REQUIRED,
    },
  };
}

// --- Gates --------------------------------------------------------------------------

/** Verified now: status 'verified', a live account, not banned or flagged. */
export async function isVerified(
  db: D1Database,
  userId: string,
): Promise<boolean> {
  const r = await first<{ ok: number }>(
    db,
    `SELECT 1 AS ok FROM account_verification v JOIN users u ON u.id = v.user_id
      WHERE v.user_id = ? AND v.status = 'verified'
        AND u.deleted_at IS NULL AND u.role NOT IN ${BAD_ROLES_SQL}`,
    userId,
  );
  return r !== null;
}

/** Throws 403 `not_verified` unless the account is Verified. */
export async function requireVerified(
  db: D1Database,
  userId: string,
): Promise<void> {
  if (!(await isVerified(db, userId))) {
    throw new HttpError(403, "not_verified", "Account is not verified");
  }
}

// --- Admin --------------------------------------------------------------------------

export type AdminActor = { kind: "user"; userId: string } | { kind: "api_key" };

interface AdminUser {
  id: string;
  public_id: string;
  username: string | null;
  role: UserRole;
  created_at: number;
}

export interface LinkedAccount {
  publicId: string;
  username: string | null;
  status: VerificationStatus;
  role: UserRole;
  createdAt: string;
  kinds: Array<"device" | "network">;
}

export interface AdminVerificationItem {
  publicId: string;
  username: string | null;
  role: UserRole;
  createdAt: string;
  status: VerificationStatus;
  source: "auto" | "admin" | null;
  reviewSince: string | null;
  decidedAt: string | null;
  reason: string | null;
  /** Why it is in needs_review (admins only). */
  reviewReason: VerificationReviewReason | null;
  checks: UserMeVerification["checks"];
  linked: LinkedAccount[];
  /**
   * The one-time welcome bonus (economy/welcome.ts): paid, or skipped because
   * a linked account already got it; null = not decided yet.
   */
  welcomeBonus: {
    status: "granted" | "skipped_linked";
    caps: number;
    at: string;
  } | null;
}

const iso = (ms: number | null) =>
  ms === null ? null : new Date(ms).toISOString();

/** Every live account sharing an uncrowded signal with `userId` (no hashes). */
export async function linkedAccounts(
  db: D1Database,
  userId: string,
  now: number,
): Promise<LinkedAccount[]> {
  const rows = await all<{
    public_id: string;
    username: string | null;
    role: UserRole;
    created_at: number;
    status: VerificationStatus | null;
    kind: "ip" | "dev";
  }>(
    db,
    `SELECT DISTINCT u.public_id, u.username, u.role, u.created_at, v.status, a.kind
       FROM ${LINK_FROM}
       JOIN users u ON u.id = b.user_id
       LEFT JOIN account_verification v ON v.user_id = b.user_id
      WHERE ${LINK_WHERE} AND u.deleted_at IS NULL
      ORDER BY u.created_at, u.public_id
      LIMIT 100`,
    userId,
    now - SIGNAL_WINDOW_MS,
  );
  const byId = new Map<string, LinkedAccount>();
  for (const r of rows) {
    let item = byId.get(r.public_id);
    if (!item) {
      item = {
        publicId: r.public_id,
        username: r.username,
        status: r.status ?? "none",
        role: r.role,
        createdAt: new Date(r.created_at).toISOString(),
        kinds: [],
      };
      byId.set(r.public_id, item);
    }
    const kind = r.kind === "dev" ? "device" : "network";
    if (!item.kinds.includes(kind)) item.kinds.push(kind);
  }
  for (const item of byId.values()) item.kinds.sort();
  return [...byId.values()];
}

async function adminItem(
  db: D1Database,
  user: AdminUser,
  now: number,
): Promise<AdminVerificationItem> {
  const [row, discord, linked, welcome] = await Promise.all([
    first<AccountVerificationRow>(db, SELECT_ROW, user.id),
    first<{ provider_user_id: string }>(
      db,
      `SELECT provider_user_id FROM identities WHERE user_id = ? AND provider = 'discord'`,
      user.id,
    ),
    linkedAccounts(db, user.id, now),
    first<{ d_caps: number; at: number }>(
      db,
      `SELECT d_caps, at FROM ledger WHERE user_id = ? AND reason = 'welcome_bonus' AND ref = 'once'`,
      user.id,
    ),
  ]);
  const v = verificationJson(
    row,
    discord?.provider_user_id ?? null,
    user.role,
    now,
  );
  return {
    publicId: user.public_id,
    username: user.username,
    role: user.role,
    createdAt: new Date(user.created_at).toISOString(),
    status: v.status,
    source: row?.source ?? null,
    reviewSince: iso(row?.review_since ?? null),
    decidedAt: iso(row?.decided_at ?? null),
    reason: row?.reason ?? null,
    reviewReason: row?.review_reason ?? null,
    checks: v.checks,
    linked,
    welcomeBonus: welcome
      ? {
          status: welcome.d_caps > 0 ? "granted" : "skipped_linked",
          caps: welcome.d_caps,
          at: new Date(welcome.at).toISOString(),
        }
      : null,
  };
}

async function userByPublicId(
  db: D1Database,
  publicId: string,
): Promise<AdminUser> {
  const u = await first<AdminUser>(
    db,
    `SELECT id, public_id, username, role, created_at FROM users
      WHERE public_id = ? AND deleted_at IS NULL`,
    publicId,
  );
  if (!u) throw new HttpError(404, "player_not_found", "Player not found");
  return u;
}

function encodeReviewCursor(at: number, userId: string): string {
  return btoa(JSON.stringify([at, userId]))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function decodeReviewCursor(raw: string): [number, string] {
  try {
    const pad = raw.length % 4 === 0 ? "" : "=".repeat(4 - (raw.length % 4));
    const v = JSON.parse(
      atob(raw.replace(/-/g, "+").replace(/_/g, "/") + pad),
    ) as unknown;
    if (
      Array.isArray(v) &&
      v.length === 2 &&
      typeof v[0] === "number" &&
      typeof v[1] === "string"
    ) {
      return [v[0], v[1]];
    }
  } catch {
    // fall through
  }
  throw new HttpError(400, "bad_cursor", "Invalid cursor");
}

/** GET /papi/admin/verification/review: oldest first, ADMIN_REVIEW_PAGE per page. */
export async function listReview(
  db: D1Database,
  cursor: string | null,
  now: number,
): Promise<{ items: AdminVerificationItem[]; next: string | null }> {
  const [at, uid] = cursor ? decodeReviewCursor(cursor) : [-1, ""];
  const rows = await all<AdminUser & { review_since: number }>(
    db,
    `SELECT u.id, u.public_id, u.username, u.role, u.created_at, v.review_since
       FROM account_verification v JOIN users u ON u.id = v.user_id
      WHERE v.status = 'needs_review' AND u.deleted_at IS NULL
        AND (v.review_since > ?1 OR (v.review_since = ?1 AND v.user_id > ?2))
      ORDER BY v.review_since, v.user_id
      LIMIT ?3`,
    at,
    uid,
    ADMIN_REVIEW_PAGE + 1,
  );
  const page = rows.slice(0, ADMIN_REVIEW_PAGE);
  const items: AdminVerificationItem[] = [];
  for (const r of page) items.push(await adminItem(db, r, now));
  const last = page[page.length - 1];
  return {
    items,
    next:
      rows.length > ADMIN_REVIEW_PAGE && last
        ? encodeReviewCursor(last.review_since, last.id)
        : null,
  };
}

/** GET /papi/admin/verification/:publicId */
export async function adminLookup(
  db: D1Database,
  publicId: string,
  now: number,
): Promise<AdminVerificationItem> {
  return adminItem(db, await userByPublicId(db, publicId), now);
}

function actorId(actor: AdminActor): string {
  return actor.kind === "user" ? actor.userId : "api_key";
}

function boardsDirty(db: D1Database, now: number): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO board_cache (key, json, at) VALUES (?, '{}', ?)
       ON CONFLICT (key) DO UPDATE SET at = excluded.at`,
    )
    .bind(BOARDS_DIRTY_KEY, now);
}

/** Sets verified/revoked by an admin, from any status. */
export async function adminDecide(
  db: D1Database,
  publicId: string,
  decision: "verified" | "revoked",
  actor: AdminActor,
  reason: string | null,
  now: number,
): Promise<AdminVerificationItem> {
  const user = await userByPublicId(db, publicId);
  await db.batch([
    db
      .prepare(
        `INSERT INTO account_verification (user_id, status, source, verified_at, review_since,
                                           decided_at, decided_by, reason, evaluated_at)
         VALUES (?1, ?2, ?3, ?4, NULL, ?5, ?6, ?7, ?5)
         ON CONFLICT (user_id) DO UPDATE SET status = ?2, source = ?3,
                verified_at = coalesce(?4, account_verification.verified_at),
                review_since = NULL, review_reason = NULL, decided_at = ?5, decided_by = ?6,
                reason = ?7`,
      )
      .bind(
        user.id,
        decision,
        decision === "verified" ? "admin" : null,
        decision === "verified" ? now : null,
        now,
        actorId(actor),
        reason,
      ),
    boardsDirty(db, now),
  ]);
  return adminItem(db, user, now);
}

/** Back to the automatic checks ('none'), then evaluates right away. */
export async function adminRestore(
  db: D1Database,
  publicId: string,
  actor: AdminActor,
  reason: string | null,
  now: number,
): Promise<AdminVerificationItem> {
  const user = await userByPublicId(db, publicId);
  await db.batch([
    db
      .prepare(
        `INSERT INTO account_verification (user_id, status, decided_at, decided_by, reason)
         VALUES (?1, 'none', ?2, ?3, ?4)
         ON CONFLICT (user_id) DO UPDATE SET status = 'none', source = NULL, verified_at = NULL,
                review_since = NULL, review_reason = NULL, decided_at = ?2, decided_by = ?3,
                reason = ?4`,
      )
      .bind(user.id, now, actorId(actor), reason),
    boardsDirty(db, now),
  ]);
  await evaluateVerification(db, user.id, now, { touch: true });
  return adminItem(db, user, now);
}

// --- Account delete -----------------------------------------------------------------

/**
 * SQL condition on account ?: deleted in a state that must survive the
 * delete (revoked, under review, banned or flagged). Bound with the user id
 * twice.
 */
const HELD_ON_DELETE = `(EXISTS (SELECT 1 FROM account_verification
                         WHERE user_id = ? AND status IN ('revoked', 'needs_review'))
     OR EXISTS (SELECT 1 FROM users WHERE id = ? AND role IN ${BAD_ROLES_SQL}))`;

/**
 * Statements for DELETE /users/@me, guarded by `done` (bound with `doneArgs`).
 * A revoked, under-review, banned or flagged account leaves its Discord id
 * hash in verification_blocks (with that state as the reason) and keeps its
 * salted signals and verification row until the cron prunes the signals
 * (SIGNAL_RETENTION_MS), so a re-created account goes to review and the
 * accounts linked to it stay linked. Any other account's signals and row go.
 * Run before the identities delete in the same batch.
 */
export function deleteVerificationStatements(
  db: D1Database,
  userId: string,
  discordBlock: string | null,
  done: string,
  doneArgs: unknown[],
  now: number,
): D1PreparedStatement[] {
  const out: D1PreparedStatement[] = [];
  if (discordBlock !== null) {
    out.push(
      db
        .prepare(
          `INSERT INTO verification_blocks (discord_hash, at, reason)
           SELECT ?1, ?2, coalesce(
                    (SELECT role FROM users WHERE id = ?3 AND role IN ${BAD_ROLES_SQL}),
                    (SELECT status FROM account_verification WHERE user_id = ?3
                        AND status IN ('revoked', 'needs_review')))
            WHERE ${numbered(done, 4)}
              AND (EXISTS (SELECT 1 FROM account_verification
                            WHERE user_id = ?3 AND status IN ('revoked', 'needs_review'))
                   OR EXISTS (SELECT 1 FROM users WHERE id = ?3 AND role IN ${BAD_ROLES_SQL}))
           ON CONFLICT (discord_hash) DO UPDATE SET at = excluded.at, reason = excluded.reason`,
        )
        .bind(discordBlock, now, userId, ...doneArgs),
    );
  }
  out.push(
    db
      .prepare(
        `DELETE FROM account_signals WHERE user_id = ? AND ${done} AND NOT ${HELD_ON_DELETE}`,
      )
      .bind(userId, ...doneArgs, userId, userId),
    db
      .prepare(
        `DELETE FROM account_verification WHERE user_id = ? AND ${done} AND NOT ${HELD_ON_DELETE}`,
      )
      .bind(userId, ...doneArgs, userId, userId),
  );
  return out;
}

/** Rewrites the anonymous `?` of `sql` as ?n, ?n+1, ... */
function numbered(sql: string, from: number): string {
  let n = from;
  return sql.replace(/\?(?!\d)/g, () => `?${n++}`);
}

/** Cron: signals not seen for SIGNAL_RETENTION_MS. */
export function pruneSignalsStatement(
  db: D1Database,
  now: number,
): D1PreparedStatement {
  return db
    .prepare(`DELETE FROM account_signals WHERE last_at < ?`)
    .bind(now - SIGNAL_RETENTION_MS);
}

/**
 * Cron, after pruneSignalsStatement: a deleted account's verification row,
 * kept for its review or revocation, goes once its last signal has aged out.
 */
export function pruneDeletedVerificationStatement(
  db: D1Database,
): D1PreparedStatement {
  return db.prepare(
    `DELETE FROM account_verification
      WHERE user_id IN (SELECT id FROM users WHERE deleted_at IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM account_signals s
                         WHERE s.user_id = account_verification.user_id)`,
  );
}
