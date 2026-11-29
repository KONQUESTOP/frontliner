// Clans on D1 (docs/Frontliner-Cloudflare.md §5.3, WP4). The rules are a 1:1
// port of src/client/clans/test/TestClanStore.ts:
//
//   - Tags are [A-Za-z0-9]{2,5}, case-insensitive (stored uppercase), and
//     must pass the Censor profanity check. Names are 2..35 characters after
//     trimming (and pass the same check); descriptions at most 200.
//   - One clan per player (clan_members' primary key). Joining, creating or
//     being approved deletes the player's other requests. Approving a player
//     who joined another clan meanwhile drops the request (target_in_clan).
//   - The leader cannot leave. Transfer demotes the old leader to officer and
//     promotes the target in one batch, demote first (clan_one_leader).
//   - Managers are the leader and officers. The leader kicks anyone but
//     themselves, an officer only plain members, nobody the leader. A ban
//     may also target a requester or a stranger (managers only); it removes
//     membership and any request. Only the leader promotes, demotes,
//     transfers and disbands.
//
// How a mutation runs: read a snapshot, check the rules on it (that gives the
// precise error), then run ONE batch whose writes are guarded in SQL by the
// same rules (`WHERE EXISTS (caller has role)` ...). D1 runs a batch as one
// transaction and batches one after another, so the guards, not the snapshot,
// are what keep two racing requests from both winning. When a guarded write
// changes nothing, the state moved under us: re-read, re-check, and answer
// with whatever rule now fails (or 409 `conflict`).

import type {
  ClanBan,
  ClanBansResponse,
  ClanBrowseResponse,
  ClanGame,
  ClanGameFilter,
  ClanGamesResponse,
  ClanInfo,
  ClanMember,
  ClanMemberStats,
  ClanMembersResponse,
  ClanRequestsResponse,
} from "@openfront/shared/ClanApiSchemas";
import { profanityMatcher } from "src/server/Censor";
import { HttpError } from "../http";
import type {
  ClanBanRow,
  ClanMemberRow,
  ClanRow,
  GameRow,
  UserRole,
} from "./db";
import { all, changes, first, isConstraintError, normalizeTag } from "./db";
import { isVerified } from "./verification";

// --- Rules -----------------------------------------------------------------------

export const CLAN_TAG_RE = /^[A-Za-z0-9]{2,5}$/;
export const CLAN_NAME_MIN = 2;
export const CLAN_NAME_MAX = 35;
export const CLAN_DESCRIPTION_MAX = 200;
export const CLAN_BAN_REASON_MAX = 200;
/** The stored (normalised) form of a clan Discord link. */
export const CLAN_DISCORD_URL_RE =
  /^https:\/\/discord\.gg\/[A-Za-z0-9-]{2,32}$/;
/** Clans a player may create per UTC day (a ledger row guards it). */
export const CLAN_CREATES_PER_DAY = 1;
/** Page size of GET /clans/:tag/games. */
export const CLAN_GAMES_PAGE = 20;
export const CLAN_PAGE_LIMIT_MAX = 50;
/** Highest page number a listing accepts; larger ones are clamped, so OFFSET stays small. */
export const CLAN_PAGE_MAX = 10_000;

export type ClanRole = ClanMemberRow["role"];

// --- Errors ----------------------------------------------------------------------

/**
 * Every error code the clan routes send, with its status and the English
 * message. `ClanApi.ts` reads the status, the 409 message ("request" means a
 * pending request), `{code:"BANNED", reason}` on join and
 * `{code:"DISCORD_INVALID"}` on PATCH; the other codes are for WP6's
 * createClan and any finer mapping (see CLAN_ERROR_I18N).
 */
export const CLAN_ERRORS = {
  tag_invalid: [400, "Clan tag must be 2-5 letters or digits"],
  name_invalid: [400, "Clan name must be 2-35 characters"],
  description_too_long: [400, "Description is at most 200 characters"],
  DISCORD_INVALID: [400, "Discord link must be https://discord.gg/<code>"],
  bad_cursor: [400, "Invalid cursor"],
  not_allowed: [403, "Not allowed"],
  not_member: [403, "Not a member of this clan"],
  BANNED: [403, "Banned from this clan"],
  not_verified: [403, "Only Verified accounts can create a clan"],
  target_not_verified: [403, "Only a Verified account can lead a clan"],
  not_found: [404, "Clan not found"],
  player_not_found: [404, "Player not found"],
  target_not_member: [404, "Player is not a member of this clan"],
  no_request: [404, "No pending join request"],
  not_banned: [404, "Player is not banned"],
  tag_taken: [409, "Clan tag is taken"],
  already_in_clan: [409, "Already in a clan"],
  already_member: [409, "Already a member of this clan"],
  request_pending: [409, "Join request already pending"],
  leader_cannot_leave: [409, "The leader must transfer leadership first"],
  target_in_clan: [409, "Player joined another clan"],
  conflict: [409, "Clan changed, try again"],
  create_limit: [429, "One new clan per day"],
} as const satisfies Record<string, readonly [number, string]>;
export type ClanErrorCode = keyof typeof CLAN_ERRORS;

/** The translation key for each code (TestClanStore's keys; WP6 maps with it). */
export const CLAN_ERROR_I18N: Record<ClanErrorCode, string> = {
  tag_invalid: "test_clans.error_tag_invalid",
  name_invalid: "test_clans.error_name_invalid",
  description_too_long: "test_clans.error_description_too_long",
  DISCORD_INVALID: "clan_modal.discord_invalid",
  bad_cursor: "clan_modal.error_failed",
  not_allowed: "test_clans.error_not_allowed",
  not_member: "test_clans.error_not_member",
  BANNED: "clan_modal.error_banned",
  not_verified: "verification.locked_clan_create",
  target_not_verified: "verification.locked_clan_transfer",
  not_found: "test_clans.error_not_found",
  player_not_found: "test_clans.error_not_found",
  target_not_member: "test_clans.error_not_member",
  no_request: "test_clans.error_no_request",
  not_banned: "test_clans.error_not_found",
  tag_taken: "test_clans.error_tag_taken",
  already_in_clan: "test_clans.error_already_in_clan",
  already_member: "clan_modal.error_already_member",
  request_pending: "clan_modal.error_request_pending",
  leader_cannot_leave: "test_clans.error_leader_cannot_leave",
  target_in_clan: "test_clans.error_target_in_clan",
  conflict: "clan_modal.error_failed",
  create_limit: "clan_modal.error_rate_limited_generic",
};

export function clanError(
  code: ClanErrorCode,
  extra: Record<string, unknown> = {},
): HttpError {
  const [status, message] = CLAN_ERRORS[code];
  return new HttpError(status, code, message, extra);
}

// --- Validation --------------------------------------------------------------------

/** Same tag rule the game server applies to a clan tag (censorPlayer). */
export function isProfaneTag(tag: string): boolean {
  return profanityMatcher.hasMatch(tag) || tag.toLowerCase() === "ss";
}

/** The canonical (uppercase) tag, or null when it can never be a clan tag. */
export function parseTag(raw: string): string | null {
  const tag = raw.trim();
  return CLAN_TAG_RE.test(tag) ? normalizeTag(tag) : null;
}

export function validateTag(raw: string): string {
  const tag = parseTag(raw);
  if (tag === null || isProfaneTag(tag)) throw clanError("tag_invalid");
  return tag;
}

export function validateName(raw: string): string {
  const name = raw.trim();
  if (
    name.length < CLAN_NAME_MIN ||
    name.length > CLAN_NAME_MAX ||
    profanityMatcher.hasMatch(name)
  ) {
    throw clanError("name_invalid");
  }
  return name;
}

export function validateDescription(raw: string): string {
  const d = raw.trim();
  if (d.length > CLAN_DESCRIPTION_MAX) throw clanError("description_too_long");
  return d;
}

/**
 * The stored form of a Discord invite, null to clear it ("" or null), or
 * DISCORD_INVALID. Accepts discord.gg/x, discord.com/invite/x and
 * discordapp.com/invite/x with or without https:// and www., and stores
 * https://discord.gg/<code>.
 */
export function normalizeDiscordUrl(raw: string | null): string | null {
  if (raw === null) return null;
  const s = raw.trim();
  if (s.length === 0) return null;
  const m =
    /^(?:https?:\/\/)?(?:www\.)?(?:discord\.gg|discord(?:app)?\.com\/invite)\/([A-Za-z0-9-]+)\/?$/i.exec(
      s,
    );
  const url = m ? `https://discord.gg/${m[1]}` : s;
  if (!CLAN_DISCORD_URL_RE.test(url)) throw clanError("DISCORD_INVALID");
  return url;
}

/** Trimmed, cut to 200 characters, null when empty. */
export function normalizeBanReason(
  raw: string | null | undefined,
): string | null {
  const r = raw?.trim() ?? "";
  return r.length === 0 ? null : r.slice(0, CLAN_BAN_REASON_MAX).trim();
}

export function utcDay(now: number): number {
  return Math.floor(now / 86_400_000);
}

// --- People ------------------------------------------------------------------------

export interface ClanActor {
  id: string;
  publicId: string;
  username: string | null;
}

/** The caller's live account: 401 if gone or deleted, 403 if banned. */
export async function loadActor(
  db: D1Database,
  userId: string,
): Promise<ClanActor> {
  const row = await first<{
    id: string;
    public_id: string;
    username: string | null;
    role: UserRole;
    deleted_at: number | null;
  }>(
    db,
    `SELECT id, public_id, username, role, deleted_at FROM users WHERE id = ?`,
    userId,
  );
  if (!row || row.deleted_at !== null) {
    throw new HttpError(401, "unauthorized");
  }
  if (row.role === "banned") throw new HttpError(403, "forbidden", "banned");
  return { id: row.id, publicId: row.public_id, username: row.username };
}

/** A live account by public id, or 404 player_not_found. */
export async function loadTarget(
  db: D1Database,
  publicId: string,
): Promise<ClanActor> {
  const row = await first<{
    id: string;
    public_id: string;
    username: string | null;
  }>(
    db,
    `SELECT id, public_id, username FROM users WHERE public_id = ? AND deleted_at IS NULL`,
    publicId,
  );
  if (!row) throw clanError("player_not_found");
  return { id: row.id, publicId: row.public_id, username: row.username };
}

// --- Snapshot and the ported rules ------------------------------------------------------

interface Membership {
  tag: string;
  role: ClanRole;
}

/** What the rules look at, read in one batch. */
export interface ClanSnapshot {
  clan: ClanRow | null;
  caller: Membership | null; // in any clan
  target: Membership | null; // in any clan
  callerRequested: boolean; // at this clan
  targetRequested: boolean;
  callerBan: { reason: string | null } | null; // at this clan
  targetBanned: boolean;
}

export async function snapshot(
  db: D1Database,
  tag: string,
  callerId: string,
  targetId: string | null = null,
): Promise<ClanSnapshot> {
  const t = targetId ?? "";
  const [clan, caller, target, creq, treq, cban, tban] = await db.batch([
    db.prepare(`SELECT * FROM clans WHERE tag = ?`).bind(tag),
    db
      .prepare(`SELECT tag, role FROM clan_members WHERE user_id = ?`)
      .bind(callerId),
    db.prepare(`SELECT tag, role FROM clan_members WHERE user_id = ?`).bind(t),
    db
      .prepare(`SELECT 1 AS x FROM clan_requests WHERE user_id = ? AND tag = ?`)
      .bind(callerId, tag),
    db
      .prepare(`SELECT 1 AS x FROM clan_requests WHERE user_id = ? AND tag = ?`)
      .bind(t, tag),
    db
      .prepare(`SELECT reason FROM clan_bans WHERE user_id = ? AND tag = ?`)
      .bind(callerId, tag),
    db
      .prepare(`SELECT 1 AS x FROM clan_bans WHERE user_id = ? AND tag = ?`)
      .bind(t, tag),
  ]);
  const one = <T>(r: D1Result<unknown>): T | null =>
    ((r.results ?? [])[0] as T | undefined) ?? null;
  return {
    clan: one<ClanRow>(clan),
    caller: one<Membership>(caller),
    target: targetId === null ? null : one<Membership>(target),
    callerRequested: one(creq) !== null,
    targetRequested: targetId !== null && one(treq) !== null,
    callerBan: one<{ reason: string | null }>(cban),
    targetBanned: targetId !== null && one(tban) !== null,
  };
}

function roleIn(s: ClanSnapshot, who: "caller" | "target"): ClanRole | null {
  const m = s[who];
  return s.clan && m && m.tag === s.clan.tag ? m.role : null;
}

function isManager(role: ClanRole | null): boolean {
  return role === "leader" || role === "officer";
}

type Rule = (s: ClanSnapshot, self: boolean) => ClanErrorCode | null;

/** TestClanStore.managed */
const managed: Rule = (s) => {
  if (!s.clan) return "not_found";
  return isManager(roleIn(s, "caller")) ? null : "not_allowed";
};

/** TestClanStore.moderatable (kick rules) */
const moderatable: Rule = (s, self) => {
  const m = managed(s, self);
  if (m) return m;
  const mine = roleIn(s, "caller");
  const theirs = roleIn(s, "target");
  if (!theirs) return "target_not_member";
  if (self || theirs === "leader") return "not_allowed";
  if (mine === "officer" && theirs !== "member") return "not_allowed";
  return null;
};

const leaderOnly: Rule = (s) => {
  if (!s.clan) return "not_found";
  return roleIn(s, "caller") === "leader" ? null : "not_allowed";
};

export const RULES = {
  join(s: ClanSnapshot): ClanErrorCode | null {
    if (!s.clan) return "not_found";
    if (roleIn(s, "caller")) return "already_member";
    if (s.caller) return "already_in_clan";
    if (s.callerBan) return "BANNED";
    if (s.clan.is_open) return null;
    if (s.callerRequested) return "request_pending";
    return null;
  },
  withdraw(s: ClanSnapshot): ClanErrorCode | null {
    if (!s.clan) return "not_found";
    return s.callerRequested ? null : "no_request";
  },
  approve(s: ClanSnapshot, self: boolean): ClanErrorCode | null {
    const m = managed(s, self);
    if (m) return m;
    if (!s.targetRequested) return "no_request";
    if (s.target) return "target_in_clan";
    return null;
  },
  deny(s: ClanSnapshot, self: boolean): ClanErrorCode | null {
    return managed(s, self) ?? (s.targetRequested ? null : "no_request");
  },
  leave(s: ClanSnapshot): ClanErrorCode | null {
    if (!s.clan) return "not_found";
    const role = roleIn(s, "caller");
    if (!role) return "not_member";
    return role === "leader" ? "leader_cannot_leave" : null;
  },
  kick: moderatable,
  ban(s: ClanSnapshot, self: boolean): ClanErrorCode | null {
    if (!s.clan) return "not_found";
    const check = roleIn(s, "target") ? moderatable(s, self) : managed(s, self);
    if (check) return check;
    return self ? "not_allowed" : null;
  },
  unban(s: ClanSnapshot, self: boolean): ClanErrorCode | null {
    return managed(s, self) ?? (s.targetBanned ? null : "not_banned");
  },
  setRole(from: ClanRole) {
    return (s: ClanSnapshot, self: boolean): ClanErrorCode | null => {
      const l = leaderOnly(s, self);
      if (l) return l;
      const theirs = roleIn(s, "target");
      if (!theirs) return "target_not_member";
      return theirs === from ? null : "not_allowed";
    };
  },
  transfer(s: ClanSnapshot, self: boolean): ClanErrorCode | null {
    const l = leaderOnly(s, self);
    if (l) return l;
    return !roleIn(s, "target") || self ? "target_not_member" : null;
  },
  update: managed,
  disband: leaderOnly,
  /** Reading members (and games): any member. */
  member(s: ClanSnapshot): ClanErrorCode | null {
    if (!s.clan) return "not_found";
    return roleIn(s, "caller") ? null : "not_member";
  },
  /** Reading requests and bans: managers. */
  manager: managed,
};

// --- SQL guards (the same rules, for the batch) ---------------------------------------

/** `?tag`, `?caller` are the numbered params given. */
const callerHas = (tagP: string, callerP: string, roles: ClanRole[]) =>
  `EXISTS (SELECT 1 FROM clan_members WHERE user_id = ${callerP} AND tag = ${tagP} AND role IN (${roles
    .map((r) => `'${r}'`)
    .join(",")}))`;
const MANAGERS: ClanRole[] = ["leader", "officer"];

// --- Mapping rows -------------------------------------------------------------------

const iso = (ms: number) => new Date(ms).toISOString();

export function toClanInfo(c: ClanRow, memberCount: number): ClanInfo {
  return {
    tag: c.tag,
    name: c.name,
    description: c.description,
    discordUrl: c.discord_url,
    isOpen: c.is_open === 1,
    createdAt: iso(c.created_at),
    memberCount,
    boosted: false,
    boostEndsAt: null,
  };
}

async function clanInfo(db: D1Database, tag: string): Promise<ClanInfo | null> {
  const row = await first<ClanRow & { member_count: number }>(
    db,
    `SELECT c.*, (SELECT count(*) FROM clan_members m WHERE m.tag = c.tag) AS member_count
       FROM clans c WHERE c.tag = ?`,
    tag,
  );
  return row ? toClanInfo(row, row.member_count) : null;
}

// --- Runner -----------------------------------------------------------------------------

/**
 * Check `rule` on a snapshot, run the batch, and decide by `didIt` (the
 * results) whether this request made the change. If not, re-check on a fresh
 * snapshot and throw what fails now.
 */
async function mutate(
  db: D1Database,
  args: { tag: string; callerId: string; targetId?: string },
  rule: (s: ClanSnapshot, self: boolean) => ClanErrorCode | null,
  statements: (s: ClanSnapshot) => D1PreparedStatement[],
  didIt: (results: D1Result[]) => boolean,
  errorExtra?: (
    s: ClanSnapshot,
    code: ClanErrorCode,
  ) => Record<string, unknown>,
): Promise<void> {
  const self = args.targetId !== undefined && args.targetId === args.callerId;
  const fail = (s: ClanSnapshot, code: ClanErrorCode) =>
    clanError(code, errorExtra?.(s, code) ?? {});
  const before = await snapshot(db, args.tag, args.callerId, args.targetId);
  const pre = rule(before, self);
  if (pre) throw fail(before, pre);
  let results: D1Result[];
  try {
    results = await db.batch(statements(before));
  } catch (e) {
    if (!isConstraintError(e)) throw e;
    results = [];
  }
  if (results.length > 0 && didIt(results)) return;
  const after = await snapshot(db, args.tag, args.callerId, args.targetId);
  throw fail(after, rule(after, self) ?? "conflict");
}

// --- Mutations -------------------------------------------------------------------------

export interface CreateClanInput {
  tag: string;
  name: string;
  description?: string;
  isOpen?: boolean;
}

/** POST /clans: the caller becomes the leader; their requests are dropped. */
export async function createClan(
  db: D1Database,
  callerId: string,
  input: CreateClanInput,
  now: number = Date.now(),
): Promise<ClanInfo> {
  const tag = validateTag(input.tag);
  const name = validateName(input.name);
  const description = validateDescription(input.description ?? "");
  const isOpen = input.isOpen ?? true;
  const day = `day:${utcDay(now)}`;

  const diagnose = async (): Promise<ClanErrorCode | null> => {
    const [clan, mine, limit] = await db.batch([
      db.prepare(`SELECT 1 FROM clans WHERE tag = ?`).bind(tag),
      db.prepare(`SELECT 1 FROM clan_members WHERE user_id = ?`).bind(callerId),
      db
        .prepare(
          `SELECT count(*) AS n FROM ledger WHERE user_id = ? AND reason = 'clan_create' AND ref = ?`,
        )
        .bind(callerId, day),
    ]);
    if (clan.results.length > 0) return "tag_taken";
    if (mine.results.length > 0) return "already_in_clan";
    const n = (limit.results[0] as { n: number }).n;
    return n >= CLAN_CREATES_PER_DAY ? "create_limit" : null;
  };

  const pre = await diagnose();
  if (pre) throw clanError(pre);

  // ?1 tag ?2 caller ?3 now; "this request made it" = clans row by caller at now.
  const mine = `EXISTS (SELECT 1 FROM clans WHERE tag = ?1 AND created_by = ?2 AND created_at = ?3)`;
  let results: D1Result[] = [];
  try {
    results = await db.batch([
      db
        .prepare(
          `INSERT INTO clans (tag, name, description, discord_url, is_open, created_by, created_at)
           SELECT ?1, ?4, ?5, NULL, ?6, ?2, ?3
            WHERE NOT EXISTS (SELECT 1 FROM clan_members WHERE user_id = ?2)
              AND NOT EXISTS (SELECT 1 FROM ledger WHERE user_id = ?2 AND reason = 'clan_create' AND ref = ?7)
           ON CONFLICT(tag) DO NOTHING`,
        )
        .bind(tag, callerId, now, name, description, isOpen ? 1 : 0, day),
      db
        .prepare(
          `INSERT INTO clan_members (user_id, tag, role, joined_at)
           SELECT ?2, ?1, 'leader', ?3 WHERE ${mine}`,
        )
        .bind(tag, callerId, now),
      // Zero-delta ledger row: the once-per-UTC-day guard (ledger_once),
      // which survives a disband.
      db
        .prepare(
          `INSERT INTO ledger (user_id, reason, ref, at)
           SELECT ?2, 'clan_create', ?4, ?3 WHERE ${mine}
           ON CONFLICT DO NOTHING`,
        )
        .bind(tag, callerId, now, day),
      db
        .prepare(`DELETE FROM clan_requests WHERE user_id = ?2 AND ${mine}`)
        .bind(tag, callerId, now),
    ]);
  } catch (e) {
    if (!isConstraintError(e)) throw e;
  }
  if (results.length === 0 || changes(results[0]) === 0) {
    throw clanError((await diagnose()) ?? "conflict");
  }
  const info = await clanInfo(db, tag);
  if (!info) throw clanError("conflict");
  return info;
}

/** POST /clans/:tag/join: joins an open clan or requests a closed one. */
export async function joinClan(
  db: D1Database,
  callerId: string,
  tag: string,
  now: number = Date.now(),
): Promise<{ status: "joined" | "requested" }> {
  const banExtra = (snap: ClanSnapshot, code: ClanErrorCode) =>
    code === "BANNED" ? { reason: snap.callerBan?.reason ?? null } : {};
  let open = false;
  // ?1 tag ?2 caller ?3 now
  const guard = `NOT EXISTS (SELECT 1 FROM clan_members WHERE user_id = ?2)
    AND NOT EXISTS (SELECT 1 FROM clan_bans WHERE tag = ?1 AND user_id = ?2)`;
  await mutate(
    db,
    { tag, callerId },
    RULES.join,
    (snap) => {
      open = snap.clan!.is_open === 1;
      return open
        ? [
            db
              .prepare(
                `INSERT INTO clan_members (user_id, tag, role, joined_at)
                 SELECT ?2, ?1, 'member', ?3
                  WHERE EXISTS (SELECT 1 FROM clans WHERE tag = ?1 AND is_open = 1) AND ${guard}
                 ON CONFLICT(user_id) DO NOTHING`,
              )
              .bind(tag, callerId, now),
            db
              .prepare(
                `DELETE FROM clan_requests WHERE user_id = ?2
                  AND EXISTS (SELECT 1 FROM clan_members WHERE user_id = ?2 AND tag = ?1 AND joined_at = ?3)`,
              )
              .bind(tag, callerId, now),
          ]
        : [
            db
              .prepare(
                `INSERT INTO clan_requests (user_id, tag, created_at)
                 SELECT ?2, ?1, ?3
                  WHERE EXISTS (SELECT 1 FROM clans WHERE tag = ?1 AND is_open = 0) AND ${guard}
                 ON CONFLICT(user_id, tag) DO NOTHING`,
              )
              .bind(tag, callerId, now),
          ];
    },
    (r) => changes(r[0]) > 0,
    banExtra,
  );
  return { status: open ? "joined" : "requested" };
}

export async function withdrawRequest(
  db: D1Database,
  callerId: string,
  tag: string,
): Promise<void> {
  await mutate(
    db,
    { tag, callerId },
    RULES.withdraw,
    () => [
      db
        .prepare(`DELETE FROM clan_requests WHERE user_id = ? AND tag = ?`)
        .bind(callerId, tag),
    ],
    (r) => changes(r[0]) > 0,
  );
}

export async function approveRequest(
  db: D1Database,
  callerId: string,
  tag: string,
  targetId: string,
  now: number = Date.now(),
): Promise<void> {
  // ?1 tag ?2 caller ?3 target ?4 now
  const voidRequest = () =>
    db
      .prepare(
        `DELETE FROM clan_requests
          WHERE user_id = ?3 AND tag = ?1
            AND ${callerHas("?1", "?2", MANAGERS)}
            AND EXISTS (SELECT 1 FROM clan_members WHERE user_id = ?3)`,
      )
      .bind(tag, callerId, targetId)
      .run();
  try {
    await approveOnce(db, callerId, tag, targetId, now);
  } catch (e) {
    // They joined another clan meanwhile: the request is void (TestClanStore).
    if (e instanceof HttpError && e.code === "target_in_clan")
      await voidRequest();
    throw e;
  }
}

async function approveOnce(
  db: D1Database,
  callerId: string,
  tag: string,
  targetId: string,
  now: number,
): Promise<void> {
  await mutate(
    db,
    { tag, callerId, targetId },
    RULES.approve,
    () => [
      db
        .prepare(
          `INSERT INTO clan_members (user_id, tag, role, joined_at)
           SELECT ?3, ?1, 'member', ?4
            WHERE ${callerHas("?1", "?2", MANAGERS)}
              AND EXISTS (SELECT 1 FROM clan_requests WHERE user_id = ?3 AND tag = ?1)
              AND NOT EXISTS (SELECT 1 FROM clan_members WHERE user_id = ?3)
           ON CONFLICT(user_id) DO NOTHING`,
        )
        .bind(tag, callerId, targetId, now),
      // Joined here: every request of theirs goes. In another clan: this
      // request is void and goes (target_in_clan).
      db
        .prepare(
          `DELETE FROM clan_requests
            WHERE user_id = ?3
              AND ${callerHas("?1", "?2", MANAGERS)}
              AND EXISTS (SELECT 1 FROM clan_members WHERE user_id = ?3)
              AND (tag = ?1 OR EXISTS (SELECT 1 FROM clan_members WHERE user_id = ?3 AND tag = ?1 AND joined_at = ?4))`,
        )
        .bind(tag, callerId, targetId, now),
    ],
    (r) => changes(r[0]) > 0,
  );
}

export async function denyRequest(
  db: D1Database,
  callerId: string,
  tag: string,
  targetId: string,
): Promise<void> {
  await mutate(
    db,
    { tag, callerId, targetId },
    RULES.deny,
    () => [
      db
        .prepare(
          `DELETE FROM clan_requests WHERE user_id = ?3 AND tag = ?1 AND ${callerHas("?1", "?2", MANAGERS)}`,
        )
        .bind(tag, callerId, targetId),
    ],
    (r) => changes(r[0]) > 0,
  );
}

export async function leaveClan(
  db: D1Database,
  callerId: string,
  tag: string,
): Promise<void> {
  await mutate(
    db,
    { tag, callerId },
    RULES.leave,
    () => [
      db
        .prepare(
          `DELETE FROM clan_members WHERE user_id = ? AND tag = ? AND role <> 'leader'`,
        )
        .bind(callerId, tag),
    ],
    (r) => changes(r[0]) > 0,
  );
}

/** The kick rule in SQL: ?1 tag ?2 caller ?3 target. */
const KICKABLE = `user_id = ?3 AND tag = ?1 AND ?3 <> ?2 AND role <> 'leader'
  AND (${callerHas("?1", "?2", ["leader"])}
       OR (role = 'member' AND ${callerHas("?1", "?2", ["officer"])}))`;

export async function kickMember(
  db: D1Database,
  callerId: string,
  tag: string,
  targetId: string,
): Promise<void> {
  await mutate(
    db,
    { tag, callerId, targetId },
    RULES.kick,
    () => [
      db
        .prepare(`DELETE FROM clan_members WHERE ${KICKABLE}`)
        .bind(tag, callerId, targetId),
    ],
    (r) => changes(r[0]) > 0,
  );
}

export async function banPlayer(
  db: D1Database,
  callerId: string,
  tag: string,
  targetId: string,
  reason: string | null,
  now: number = Date.now(),
): Promise<void> {
  // ?1 tag ?2 caller ?3 target ?4 now ?5 reason
  const banned = `EXISTS (SELECT 1 FROM clan_bans WHERE tag = ?1 AND user_id = ?3 AND banned_by = ?2 AND created_at = ?4)`;
  await mutate(
    db,
    { tag, callerId, targetId },
    RULES.ban,
    () => [
      // A member goes under the kick rules ...
      db
        .prepare(`DELETE FROM clan_members WHERE ${KICKABLE}`)
        .bind(tag, callerId, targetId),
      // ... and is banned only if that removed them; anyone else (a
      // requester, a stranger) needs only a manager.
      db
        .prepare(
          `INSERT INTO clan_bans (tag, user_id, banned_by, reason, created_at)
           SELECT ?1, ?3, ?2, ?5, ?4
            WHERE ?3 <> ?2
              AND ${callerHas("?1", "?2", MANAGERS)}
              AND NOT EXISTS (SELECT 1 FROM clan_members WHERE user_id = ?3 AND tag = ?1)
           ON CONFLICT(tag, user_id) DO UPDATE SET
             banned_by = excluded.banned_by, reason = excluded.reason, created_at = excluded.created_at`,
        )
        .bind(tag, callerId, targetId, now, reason),
      db
        .prepare(
          `DELETE FROM clan_requests WHERE user_id = ?3 AND tag = ?1 AND ${banned}`,
        )
        .bind(tag, callerId, targetId, now),
    ],
    (r) => changes(r[1]) > 0,
  );
}

export async function unbanPlayer(
  db: D1Database,
  callerId: string,
  tag: string,
  targetId: string,
): Promise<void> {
  await mutate(
    db,
    { tag, callerId, targetId },
    RULES.unban,
    () => [
      db
        .prepare(
          `DELETE FROM clan_bans WHERE tag = ?1 AND user_id = ?3 AND ${callerHas("?1", "?2", MANAGERS)}`,
        )
        .bind(tag, callerId, targetId),
    ],
    (r) => changes(r[0]) > 0,
  );
}

async function setRole(
  db: D1Database,
  callerId: string,
  tag: string,
  targetId: string,
  from: ClanRole,
  to: ClanRole,
): Promise<void> {
  await mutate(
    db,
    { tag, callerId, targetId },
    RULES.setRole(from),
    () => [
      db
        .prepare(
          `UPDATE clan_members SET role = ?4
            WHERE user_id = ?3 AND tag = ?1 AND role = ?5 AND ${callerHas("?1", "?2", ["leader"])}`,
        )
        .bind(tag, callerId, targetId, to, from),
    ],
    (r) => changes(r[0]) > 0,
  );
}

export const promoteMember = (
  db: D1Database,
  callerId: string,
  tag: string,
  targetId: string,
) => setRole(db, callerId, tag, targetId, "member", "officer");

export const demoteMember = (
  db: D1Database,
  callerId: string,
  tag: string,
  targetId: string,
) => setRole(db, callerId, tag, targetId, "officer", "member");

/**
 * Demote first, then promote (clan_one_leader). The promote runs only when
 * the clan has no leader left, which is true only after this batch's demote:
 * every clan has exactly one leader otherwise.
 */
export async function transferLeadership(
  db: D1Database,
  callerId: string,
  tag: string,
  targetId: string,
): Promise<void> {
  // Only a Verified account may lead a clan, like creating one: otherwise a
  // single Verified account could create clans and hand each to an alt.
  const targetVerified = await isVerified(db, targetId);
  // ?1 tag ?2 caller ?3 target
  await mutate(
    db,
    { tag, callerId, targetId },
    (s, self) =>
      RULES.transfer(s, self) ??
      (targetVerified ? null : "target_not_verified"),
    () => [
      db
        .prepare(
          `UPDATE clan_members SET role = 'officer'
            WHERE user_id = ?2 AND tag = ?1 AND role = 'leader' AND ?3 <> ?2
              AND EXISTS (SELECT 1 FROM clan_members WHERE user_id = ?3 AND tag = ?1)
              AND ${TARGET_VERIFIED}`,
        )
        .bind(tag, callerId, targetId),
      db
        .prepare(
          `UPDATE clan_members SET role = 'leader'
            WHERE user_id = ?3 AND tag = ?1 AND ?3 <> ?2 AND ${TARGET_VERIFIED}
              AND NOT EXISTS (SELECT 1 FROM clan_members WHERE tag = ?1 AND role = 'leader')`,
        )
        .bind(tag, callerId, targetId),
    ],
    (r) => changes(r[0]) > 0 && changes(r[1]) > 0,
  );
}

/** SQL: ?3 is Verified now (verification.ts isVerified). */
const TARGET_VERIFIED = `EXISTS (SELECT 1 FROM account_verification v JOIN users u ON u.id = v.user_id
     WHERE v.user_id = ?3 AND v.status = 'verified'
       AND u.deleted_at IS NULL AND u.role NOT IN ('banned', 'flagged'))`;

export interface ClanPatch {
  name?: string;
  description?: string;
  discordUrl?: string | null;
  isOpen?: boolean;
}

/** PATCH /clans/:tag (managers). */
export async function updateClan(
  db: D1Database,
  callerId: string,
  tag: string,
  patch: ClanPatch,
): Promise<ClanInfo> {
  const name = patch.name === undefined ? null : validateName(patch.name);
  const description =
    patch.description === undefined
      ? null
      : validateDescription(patch.description);
  const setDiscord = patch.discordUrl !== undefined;
  const discord = setDiscord
    ? normalizeDiscordUrl(patch.discordUrl ?? null)
    : null;
  const isOpen = patch.isOpen === undefined ? null : patch.isOpen ? 1 : 0;
  await mutate(
    db,
    { tag, callerId },
    RULES.update,
    () => [
      db
        .prepare(
          `UPDATE clans SET
             name = coalesce(?3, name),
             description = coalesce(?4, description),
             discord_url = CASE WHEN ?5 THEN ?6 ELSE discord_url END,
             is_open = coalesce(?7, is_open)
            WHERE tag = ?1 AND ${callerHas("?1", "?2", MANAGERS)}`,
        )
        .bind(
          tag,
          callerId,
          name,
          description,
          setDiscord ? 1 : 0,
          discord,
          isOpen,
        ),
    ],
    (r) => changes(r[0]) > 0,
  );
  const info = await clanInfo(db, tag);
  if (!info) throw clanError("not_found");
  return info;
}

/** DELETE /clans/:tag (leader): members, requests and bans cascade. */
export async function disbandClan(
  db: D1Database,
  callerId: string,
  tag: string,
): Promise<void> {
  await mutate(
    db,
    { tag, callerId },
    RULES.disband,
    () => [
      db
        .prepare(
          `DELETE FROM clans WHERE tag = ?1 AND ${callerHas("?1", "?2", ["leader"])}`,
        )
        .bind(tag, callerId),
      // A new clan with this tag starts from zero.
      db
        .prepare(
          `DELETE FROM clan_stats WHERE tag = ?1 AND NOT EXISTS (SELECT 1 FROM clans WHERE tag = ?1)`,
        )
        .bind(tag),
    ],
    (r) => changes(r[0]) > 0,
  );
}

// --- Reads ----------------------------------------------------------------------------

export interface Paging {
  page: number;
  limit: number;
}

export function paging(url: URL, defaultLimit = 20): Paging {
  const int = (v: string | null, d: number) => {
    const n = v === null ? NaN : Number(v);
    return Number.isInteger(n) ? n : d;
  };
  const page = Math.min(
    CLAN_PAGE_MAX,
    Math.max(1, int(url.searchParams.get("page"), 1)),
  );
  const limit = Math.min(
    CLAN_PAGE_LIMIT_MAX,
    Math.max(1, int(url.searchParams.get("limit"), defaultLimit)),
  );
  return { page, limit };
}

function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => "\\" + c)}%`;
}

export interface BrowseQuery extends Paging {
  search?: string;
  sortField?: string;
  sortOrder?: string;
  /** true: open only, false: invite only. */
  open?: boolean;
}

/** GET /clans. random, winScore and softBalance fall back to newest. */
export async function browseClans(
  db: D1Database,
  q: BrowseQuery,
): Promise<ClanBrowseResponse> {
  const search = q.search?.trim();
  const pattern = search && search.length >= 2 ? likePattern(search) : null;
  const open = q.open === undefined ? null : q.open ? 1 : 0;
  const dir = (d: "ASC" | "DESC") => {
    const o = q.sortOrder?.toUpperCase();
    return o === "ASC" || o === "DESC" ? o : d;
  };
  let order: string;
  switch (q.sortField) {
    case "memberCount":
      order = `member_count ${dir("DESC")}, c.created_at DESC`;
      break;
    case "createdAt":
      order = `c.created_at ${dir("ASC")}`;
      break;
    case "name":
      order = `c.name COLLATE NOCASE ${dir("ASC")}, c.tag`;
      break;
    case undefined:
      // The search default is alphabetical; browsing, newest first.
      order = pattern
        ? `c.name COLLATE NOCASE ASC, c.tag`
        : `c.created_at DESC`;
      break;
    default:
      order = `c.created_at DESC`;
  }
  const where = `(?1 IS NULL OR c.tag LIKE ?1 ESCAPE '\\' OR c.name LIKE ?1 ESCAPE '\\')
    AND (?2 IS NULL OR c.is_open = ?2)`;
  const memberCount = `(SELECT count(*) FROM clan_members m WHERE m.tag = c.tag)`;
  // Member counts are worked out only for the page's rows, except when they
  // are the sort key. (A stored clans.member_count with indexes would make
  // every sort read only `limit` rows; that needs a WP1 migration.)
  const pageSql =
    q.sortField === "memberCount"
      ? `SELECT c.*, ${memberCount} AS member_count
           FROM clans c WHERE ${where}
          ORDER BY ${order} LIMIT ?3 OFFSET ?4`
      : `SELECT c.*, ${memberCount} AS member_count
           FROM (SELECT * FROM clans c WHERE ${where}
                  ORDER BY ${order} LIMIT ?3 OFFSET ?4) c
          ORDER BY ${order}`;
  const [rows, count] = await db.batch([
    db.prepare(pageSql).bind(pattern, open, q.limit, (q.page - 1) * q.limit),
    db
      .prepare(`SELECT count(*) AS n FROM clans c WHERE ${where}`)
      .bind(pattern, open),
  ]);
  return {
    results: (rows.results as (ClanRow & { member_count: number })[]).map((r) =>
      toClanInfo(r, r.member_count),
    ),
    total: (count.results[0] as { n: number }).n,
    page: q.page,
    limit: q.limit,
    boostedBlock: [],
  };
}

export async function getClan(db: D1Database, tag: string): Promise<ClanInfo> {
  const info = await clanInfo(db, tag);
  if (!info) throw clanError("not_found");
  return info;
}

export async function clanExists(
  db: D1Database,
  tag: string,
): Promise<boolean> {
  return (
    (await first(db, `SELECT 1 AS x FROM clans WHERE tag = ?`, tag)) !== null
  );
}

/** GET /reserved_clan_tags: every registered tag. */
export async function allClanTags(db: D1Database): Promise<string[]> {
  const rows = await all<{ tag: string }>(
    db,
    `SELECT tag FROM clans ORDER BY tag`,
  );
  return rows.map((r) => r.tag);
}

/** Throws unless the caller passes `rule` (members, managers) for the clan. */
export async function requireClanRole(
  db: D1Database,
  callerId: string,
  tag: string,
  rule: (s: ClanSnapshot, self: boolean) => ClanErrorCode | null,
): Promise<ClanSnapshot> {
  const s = await snapshot(db, tag, callerId);
  const err = rule(s, false);
  if (err) throw clanError(err);
  return s;
}

const ROLE_ORDER: Record<ClanRole, number> = {
  leader: 0,
  officer: 1,
  member: 2,
};

const STAT_KEYS = [
  "total",
  "ffa",
  "team",
  "hvn",
  "duos",
  "trios",
  "quads",
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "ranked",
  "1v1",
] as const satisfies readonly (keyof ClanMemberStats)[];

/**
 * clan_stats rows (mode = the games bucket) as ClanMemberStats. The team
 * size breakdown is not recorded, so those stay zero; ranked sums 1v1, 2v2
 * and clan wars.
 */
export function memberStats(
  rows: { mode: string; wins: number; games: number }[],
): ClanMemberStats {
  const s = Object.fromEntries(
    STAT_KEYS.map((k) => [k, { wins: 0, losses: 0 }]),
  ) as ClanMemberStats;
  const add = (k: keyof ClanMemberStats, wins: number, games: number) => {
    s[k].wins += wins;
    s[k].losses += Math.max(0, games - wins);
  };
  for (const r of rows) {
    add("total", r.wins, r.games);
    switch (r.mode) {
      case "ffa":
      case "team":
      case "hvn":
        add(r.mode, r.wins, r.games);
        break;
      case "1v1":
        add("1v1", r.wins, r.games);
        add("ranked", r.wins, r.games);
        break;
      case "2v2":
      case "clanwars":
        add("ranked", r.wins, r.games);
        break;
    }
  }
  return s;
}

type MemberSort =
  | "default"
  | `${"wins" | "losses"}${"Total" | "Ffa" | "Team" | "Hvn" | "Ranked" | "1v1"}`
  | "eloContributed";

const SORT_KEY: Record<string, keyof ClanMemberStats> = {
  Total: "total",
  Ffa: "ffa",
  Team: "team",
  Hvn: "hvn",
  Ranked: "ranked",
  "1v1": "1v1",
};

/** GET /clans/:tag/members (members). Small lists: sorted and paged in JS. */
export async function listMembers(
  db: D1Database,
  callerId: string,
  tag: string,
  q: Paging & { sort?: string; order?: string; search?: string },
): Promise<ClanMembersResponse> {
  const s = await requireClanRole(db, callerId, tag, RULES.member);
  const manager = isManager(roleIn(s, "caller"));
  const [members, stats, requests] = await db.batch([
    db
      .prepare(
        `SELECT m.user_id, m.role, m.joined_at, u.public_id, u.username
           FROM clan_members m JOIN users u ON u.id = m.user_id
          WHERE m.tag = ?`,
      )
      .bind(tag),
    db
      .prepare(
        `SELECT user_id, mode, wins, games FROM clan_stats WHERE tag = ?`,
      )
      .bind(tag),
    db
      .prepare(`SELECT count(*) AS n FROM clan_requests WHERE tag = ?`)
      .bind(tag),
  ]);
  const byUser = new Map<
    string,
    { mode: string; wins: number; games: number }[]
  >();
  for (const r of stats.results as {
    user_id: string;
    mode: string;
    wins: number;
    games: number;
  }[]) {
    const list = byUser.get(r.user_id) ?? [];
    list.push(r);
    byUser.set(r.user_id, list);
  }
  const needle = q.search?.trim().toLowerCase();
  let list: (ClanMember & { _joined: number })[] = (
    members.results as {
      user_id: string;
      role: ClanRole;
      joined_at: number;
      public_id: string;
      username: string | null;
    }[]
  ).map((m) => ({
    role: m.role,
    joinedAt: iso(m.joined_at),
    publicId: m.public_id,
    username: m.username,
    stats: memberStats(byUser.get(m.user_id) ?? []),
    eloContributed: null,
    _joined: m.joined_at,
  }));
  if (needle) {
    list = list.filter((m) =>
      (m.username ?? m.publicId).toLowerCase().includes(needle),
    );
  }
  const byDefault = (a: (typeof list)[number], b: (typeof list)[number]) =>
    ROLE_ORDER[a.role] - ROLE_ORDER[b.role] ||
    a._joined - b._joined ||
    a.publicId.localeCompare(b.publicId);
  const sort = (q.sort ?? "default") as MemberSort;
  const m = /^(wins|losses)(.+)$/.exec(sort);
  const key = m ? SORT_KEY[m[2]] : undefined;
  if (m && key) {
    const field = m[1] as "wins" | "losses";
    const sign = q.order === "asc" ? 1 : -1;
    list.sort(
      (a, b) =>
        sign * (a.stats![key][field] - b.stats![key][field]) || byDefault(a, b),
    );
  } else {
    list.sort(byDefault);
  }
  const start = (q.page - 1) * q.limit;
  return {
    results: list
      .slice(start, start + q.limit)
      .map(({ _joined, ...rest }) => rest),
    total: list.length,
    page: q.page,
    limit: q.limit,
    pendingRequests: manager ? (requests.results[0] as { n: number }).n : 0,
  };
}

/** GET /clans/:tag/requests (managers), oldest first. */
export async function listRequests(
  db: D1Database,
  callerId: string,
  tag: string,
  q: Paging,
): Promise<ClanRequestsResponse> {
  await requireClanRole(db, callerId, tag, RULES.manager);
  const [rows, count] = await db.batch([
    db
      .prepare(
        `SELECT r.created_at, u.public_id, u.username
           FROM clan_requests r JOIN users u ON u.id = r.user_id
          WHERE r.tag = ? ORDER BY r.created_at, u.public_id LIMIT ? OFFSET ?`,
      )
      .bind(tag, q.limit, (q.page - 1) * q.limit),
    db
      .prepare(`SELECT count(*) AS n FROM clan_requests WHERE tag = ?`)
      .bind(tag),
  ]);
  return {
    results: (
      rows.results as {
        created_at: number;
        public_id: string;
        username: string | null;
      }[]
    ).map((r) => ({
      publicId: r.public_id,
      username: r.username,
      createdAt: iso(r.created_at),
    })),
    total: (count.results[0] as { n: number }).n,
    page: q.page,
    limit: q.limit,
  };
}

/** GET /clans/:tag/bans (managers), newest first. */
export async function listBans(
  db: D1Database,
  callerId: string,
  tag: string,
  q: Paging,
): Promise<ClanBansResponse> {
  await requireClanRole(db, callerId, tag, RULES.manager);
  const [rows, count] = await db.batch([
    db
      .prepare(
        `SELECT b.reason, b.created_at,
                u.public_id, u.username, bu.public_id AS by_public_id, bu.username AS by_username
           FROM clan_bans b
           JOIN users u ON u.id = b.user_id
           LEFT JOIN users bu ON bu.id = b.banned_by
          WHERE b.tag = ? ORDER BY b.created_at DESC, u.public_id LIMIT ? OFFSET ?`,
      )
      .bind(tag, q.limit, (q.page - 1) * q.limit),
    db.prepare(`SELECT count(*) AS n FROM clan_bans WHERE tag = ?`).bind(tag),
  ]);
  const results: ClanBan[] = (
    rows.results as (Pick<ClanBanRow, "reason" | "created_at"> & {
      public_id: string;
      username: string | null;
      by_public_id: string | null;
      by_username: string | null;
    })[]
  ).map((r) => ({
    publicId: r.public_id,
    username: r.username,
    bannedBy: r.by_public_id ?? "",
    bannedByUsername: r.by_username,
    reason: r.reason,
    createdAt: iso(r.created_at),
  }));
  return {
    results,
    total: (count.results[0] as { n: number }).n,
    page: q.page,
    limit: q.limit,
  };
}

// --- Clan game history ----------------------------------------------------------------

const FILTER_BUCKETS: Record<ClanGameFilter, string[]> = {
  ffa: ["ffa"],
  team: ["team"],
  hvn: ["hvn"],
  ranked: ["1v1", "2v2", "clanwars"],
};

export function encodeCursor(ingestedAt: number, gameId: string): string {
  return btoa(JSON.stringify([ingestedAt, gameId]))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export function decodeCursor(c: string): [number, string] {
  try {
    const b64 = c.replace(/-/g, "+").replace(/_/g, "/");
    const v: unknown = JSON.parse(
      atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)),
    );
    if (
      Array.isArray(v) &&
      v.length === 2 &&
      Number.isInteger(v[0]) &&
      typeof v[1] === "string"
    ) {
      return [v[0] as number, v[1]];
    }
  } catch {
    // fall through
  }
  throw clanError("bad_cursor");
}

function gameMode(bucket: string): Pick<ClanGame, "mode" | "playerTeams"> {
  switch (bucket) {
    case "ffa":
    case "1v1":
      return { mode: "Free For All", playerTeams: null };
    case "hvn":
      return { mode: "Team", playerTeams: "Humans Vs Nations" };
    case "team":
    case "2v2":
    case "clanwars":
      return { mode: "Team", playerTeams: null };
    default:
      return { playerTeams: null };
  }
}

/**
 * GET /clans/:tag/games (members): games a player wearing the tag took part
 * in, newest ingested first, keyset-paged on (ingested_at, game_id).
 * Rejected (verifier) games are left out.
 */
export async function listClanGames(
  db: D1Database,
  callerId: string,
  tag: string,
  q: { filter?: ClanGameFilter; cursor?: string },
): Promise<ClanGamesResponse> {
  await requireClanRole(db, callerId, tag, RULES.member);
  const buckets = q.filter ? FILTER_BUCKETS[q.filter] : null;
  const [cAt, cId] = q.cursor ? decodeCursor(q.cursor) : [null, null];
  const bucketSql = buckets
    ? `AND g.bucket IN (${buckets.map((b) => `'${b}'`).join(",")})`
    : "";
  const games = await all<GameRow>(
    db,
    // Starts from the clan's own game_players rows (game_players_clan), never
    // from a scan of every game; CROSS JOIN pins that join order.
    `SELECT g.* FROM (SELECT DISTINCT game_id FROM game_players WHERE clan_tag = ?1) p
       CROSS JOIN games g ON g.game_id = p.game_id
      WHERE g.verify_state <> 'rejected'
        ${bucketSql}
        AND (?2 IS NULL OR (g.ingested_at, g.game_id) < (?2, ?3))
      ORDER BY g.ingested_at DESC, g.game_id DESC
      LIMIT ?4`,
    tag,
    cAt,
    cId,
    CLAN_GAMES_PAGE + 1,
  );
  const page = games.slice(0, CLAN_GAMES_PAGE);
  const players =
    page.length === 0
      ? []
      : await all<{
          game_id: string;
          username: string;
          won: number;
          public_id: string | null;
        }>(
          db,
          `SELECT p.game_id, p.username, p.won, u.public_id
             FROM game_players p LEFT JOIN users u ON u.id = p.user_id
            WHERE p.clan_tag = ? AND p.game_id IN (${page.map(() => "?").join(",")})
            ORDER BY p.game_id, p.client_id`,
          tag,
          ...page.map((g) => g.game_id),
        );
  const byGame = new Map<string, typeof players>();
  for (const p of players) {
    const list = byGame.get(p.game_id) ?? [];
    list.push(p);
    byGame.set(p.game_id, list);
  }
  const results: ClanGame[] = page.map((g) => {
    const clanPlayers = (byGame.get(g.game_id) ?? [])
      .filter((p) => p.public_id !== null)
      .map((p) => ({
        publicId: p.public_id!,
        username: p.username,
        verified: true,
        won: p.won === 1,
      }));
    const result: ClanGame["result"] =
      g.winner_json === null
        ? "incomplete"
        : clanPlayers.some((p) => p.won)
          ? "victory"
          : "defeat";
    return {
      gameId: g.game_id,
      start: iso(g.started_at ?? g.ingested_at),
      durationSeconds: Math.max(0, Math.floor(g.duration_s ?? 0)),
      ...(g.map ? { map: g.map } : {}),
      ...gameMode(g.bucket),
      ...(g.ranked_type ? { rankedType: g.ranked_type } : {}),
      result,
      totalPlayers: g.human_count,
      clanPlayers,
    };
  });
  const last = page[page.length - 1];
  return {
    results,
    nextCursor:
      games.length > CLAN_GAMES_PAGE && last
        ? encodeCursor(last.ingested_at, last.game_id)
        : null,
  };
}

// --- For /users/@me (WP2) -------------------------------------------------------------

export interface UserClanState {
  clans: {
    tag: string;
    name: string;
    role: ClanRole;
    joinedAt: string;
    memberCount: number;
  }[];
  clanRequests: { tag: string; name: string; createdAt: string }[];
}

/**
 * The `player.clans` and `player.clanRequests` blocks of UserMeResponse, in
 * one read batch. buildUserMe (WP2) may call this.
 */
export async function userClanState(
  db: D1Database,
  userId: string,
): Promise<UserClanState> {
  const [mine, reqs] = await db.batch([
    db
      .prepare(
        `SELECT c.tag, c.name, m.role, m.joined_at,
                (SELECT count(*) FROM clan_members x WHERE x.tag = c.tag) AS member_count
           FROM clan_members m JOIN clans c ON c.tag = m.tag
          WHERE m.user_id = ?`,
      )
      .bind(userId),
    db
      .prepare(
        `SELECT c.tag, c.name, r.created_at
           FROM clan_requests r JOIN clans c ON c.tag = r.tag
          WHERE r.user_id = ? ORDER BY r.created_at`,
      )
      .bind(userId),
  ]);
  return {
    clans: (
      mine.results as {
        tag: string;
        name: string;
        role: ClanRole;
        joined_at: number;
        member_count: number;
      }[]
    ).map((r) => ({
      tag: r.tag,
      name: r.name,
      role: r.role,
      joinedAt: iso(r.joined_at),
      memberCount: r.member_count,
    })),
    clanRequests: (
      reqs.results as { tag: string; name: string; created_at: number }[]
    ).map((r) => ({ tag: r.tag, name: r.name, createdAt: iso(r.created_at) })),
  };
}
