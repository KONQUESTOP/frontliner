// Friends (round 2): D1 friendships and requests (migration 0021), read and
// changed by routes/friends.ts. Presence is written by each account's
// UserInbox (party/UserInbox.ts) and only read here.
//
// Cost: every operation is at most two D1 round trips (a batch of reads, then
// a batch of writes), and a friend event is pushed to the other account's
// inbox only when its presence row is fresh: an offline account's inbox is
// never woken (or created) by a friends change.
//
// Abuse limits (migration 0022): every request sent is logged
// (friend_request_log), so a withdraw or a decline does not give the sender
// its quota back; one account may be asked at most
// FRIEND_PAIR_REQUESTS_PER_WINDOW times a day by the same sender; a decline
// keeps that sender out for FRIEND_DECLINE_COOLDOWN_MS; and a block
// (friend_blocks) stops the blocked account's requests and party invites for
// good (until the blocker adds them). A blocked sender is told "not_found".

import type { FriendEntry } from "@openfront/shared/ApiSchemas";
import {
  effectivePresence,
  FRIEND_DECLINE_COOLDOWN_MS,
  FRIEND_OUTGOING_MAX,
  FRIEND_PAIR_REQUESTS_PER_WINDOW,
  FRIEND_PAIR_WINDOW_MS,
  FRIEND_REQUEST_WINDOW_MS,
  FRIEND_REQUESTS_PER_WINDOW,
  type FriendCandidate,
  type FriendErrorCode,
  type FriendEvent,
  type FriendRequestView,
  type FriendsOverviewResponse,
  type FriendView,
  FRIENDS_MAX,
  PRESENCE_TTL_MS,
  type PresenceStatus,
  sortFriends,
} from "@openfront/shared/friends/FriendsSchemas";

/** At most this many incoming requests are listed. */
export const INCOMING_LIST_MAX = 100;
/** The name shown for an account that never set one. */
export const FALLBACK_NAME = "Player";

/** A friends rule refused the action: the route answers FRIEND_ERROR_STATUS[code]. */
export class FriendError extends Error {
  constructor(readonly code: FriendErrorCode) {
    super(code);
  }
}

/** Another account, as the friends code sees it. */
export interface FriendTarget {
  id: string;
  publicId: string;
  username: string;
}

/** A friend event for the other account, to push when `online`. */
export interface FriendPush {
  publicId: string;
  /** Their presence row is fresh: their inbox has a socket to forward to. */
  online: boolean;
  event: FriendEvent;
}

type PresenceCols = { p_status: PresenceStatus | null; p_at: number | null };

const nameOf = (u: string | null | undefined) =>
  u === null || u === undefined || u === "" ? FALLBACK_NAME : u;

function presenceOf(row: PresenceCols, now: number) {
  const presence = effectivePresence(row.p_status, row.p_at, now);
  return { presence, presenceAt: presence === "offline" ? null : row.p_at };
}

// --- Lookups ------------------------------------------------------------------------------

/** An account others may befriend: not deleted, never a bot. */
const FINDABLE = `u.deleted_at IS NULL AND u.is_bot = 0`;

/** By publicId; null when unknown, deleted or a bot. */
export async function findByPublicId(
  db: D1Database,
  publicId: string,
): Promise<FriendTarget | null> {
  const row = await db
    .prepare(
      `SELECT u.id, u.public_id, u.username FROM users u
        WHERE u.public_id = ? AND ${FINDABLE}`,
    )
    .bind(publicId)
    .first<{ id: string; public_id: string; username: string | null }>();
  return row === null
    ? null
    : { id: row.id, publicId: row.public_id, username: nameOf(row.username) };
}

/**
 * By name, any case (users_username_nocase, migration 0020): one account,
 * or the candidates (with their clan tag) when several share the name.
 */
export async function findByName(
  db: D1Database,
  name: string,
): Promise<
  | { kind: "one"; target: FriendTarget }
  | { kind: "ambiguous"; candidates: FriendCandidate[] }
  | null
> {
  const rows = (
    await db
      .prepare(
        `SELECT u.id, u.public_id, u.username, m.tag
           FROM users u LEFT JOIN clan_members m ON m.user_id = u.id
          WHERE u.username = ? COLLATE NOCASE AND ${FINDABLE}
          ORDER BY u.created_at LIMIT 5`,
      )
      .bind(name)
      .all<{
        id: string;
        public_id: string;
        username: string;
        tag: string | null;
      }>()
  ).results;
  if (rows.length === 0) return null;
  if (rows.length === 1) {
    const r = rows[0];
    return {
      kind: "one",
      target: { id: r.id, publicId: r.public_id, username: nameOf(r.username) },
    };
  }
  return {
    kind: "ambiguous",
    candidates: rows.map((r) => ({
      publicId: r.public_id,
      username: nameOf(r.username),
      clanTag: r.tag,
    })),
  };
}

/**
 * Everything a request or an accept checks, in one statement: both sides'
 * friend counts, the caller's pending and recent requests, the requests
 * between the two, and both presence rows (fresh ones only).
 */
interface PairState {
  me_pid: string | null;
  me_name: string | null;
  friends: number;
  me_count: number;
  them_count: number;
  me_out: number;
  me_recent: number;
  pair_recent: number;
  declined_at: number | null;
  blocked_by_them: number;
  i_blocked: number;
  their_req: number | null;
  my_req: number | null;
  me_status: PresenceStatus | null;
  me_at: number | null;
  them_status: PresenceStatus | null;
  them_at: number | null;
}

function pairState(
  db: D1Database,
  meId: string,
  themId: string,
  now: number,
): D1PreparedStatement {
  const countFriends = (who: string) =>
    `(SELECT count(*) FROM friendships f JOIN users x ON x.id = f.friend_id AND x.deleted_at IS NULL
       WHERE f.user_id = ${who})`;
  const fresh = (who: string, col: string) =>
    `(SELECT ${col} FROM presence WHERE user_id = ${who} AND at > ?4)`;
  return db
    .prepare(
      `SELECT
         (SELECT public_id FROM users WHERE id = ?1) AS me_pid,
         (SELECT username FROM users WHERE id = ?1) AS me_name,
         EXISTS (SELECT 1 FROM friendships WHERE user_id = ?1 AND friend_id = ?2) AS friends,
         ${countFriends("?1")} AS me_count,
         ${countFriends("?2")} AS them_count,
         (SELECT count(*) FROM friend_requests r JOIN users x ON x.id = r.to_id AND x.deleted_at IS NULL
           WHERE r.from_id = ?1) AS me_out,
         (SELECT count(*) FROM friend_request_log WHERE from_id = ?1 AND created_at > ?3) AS me_recent,
         (SELECT count(*) FROM friend_request_log WHERE from_id = ?1 AND to_id = ?2 AND created_at > ?5) AS pair_recent,
         (SELECT at FROM friend_declines WHERE from_id = ?1 AND to_id = ?2) AS declined_at,
         EXISTS (SELECT 1 FROM friend_blocks WHERE user_id = ?2 AND blocked_id = ?1) AS blocked_by_them,
         EXISTS (SELECT 1 FROM friend_blocks WHERE user_id = ?1 AND blocked_id = ?2) AS i_blocked,
         (SELECT created_at FROM friend_requests WHERE from_id = ?2 AND to_id = ?1) AS their_req,
         (SELECT created_at FROM friend_requests WHERE from_id = ?1 AND to_id = ?2) AS my_req,
         ${fresh("?1", "status")} AS me_status,
         ${fresh("?1", "at")} AS me_at,
         ${fresh("?2", "status")} AS them_status,
         ${fresh("?2", "at")} AS them_at`,
    )
    .bind(
      meId,
      themId,
      now - FRIEND_REQUEST_WINDOW_MS,
      now - PRESENCE_TTL_MS,
      now - FRIEND_PAIR_WINDOW_MS,
    );
}

/** Both friendship rows, and no request, decline or block left in either direction. */
function befriendStatements(
  db: D1Database,
  a: string,
  b: string,
  now: number,
): D1PreparedStatement[] {
  return [
    db
      .prepare(
        `INSERT INTO friendships (user_id, friend_id, created_at) VALUES (?1, ?2, ?3), (?2, ?1, ?3)
         ON CONFLICT DO NOTHING`,
      )
      .bind(a, b, now),
    db
      .prepare(
        `DELETE FROM friend_requests
          WHERE (from_id = ?1 AND to_id = ?2) OR (from_id = ?2 AND to_id = ?1)`,
      )
      .bind(a, b),
    db
      .prepare(
        `DELETE FROM friend_declines
          WHERE (from_id = ?1 AND to_id = ?2) OR (from_id = ?2 AND to_id = ?1)`,
      )
      .bind(a, b),
    db
      .prepare(
        `DELETE FROM friend_blocks
          WHERE (user_id = ?1 AND blocked_id = ?2) OR (user_id = ?2 AND blocked_id = ?1)`,
      )
      .bind(a, b),
  ];
}

function views(st: PairState, them: FriendTarget, now: number) {
  const theirs = presenceOf(
    { p_status: st.them_status, p_at: st.them_at },
    now,
  );
  const mine = presenceOf({ p_status: st.me_status, p_at: st.me_at }, now);
  /** The other account, for the caller. */
  const themView: FriendView = {
    publicId: them.publicId,
    username: them.username,
    ...theirs,
    since: now,
  };
  /** The caller, for the other account. */
  const meView: FriendView = {
    publicId: st.me_pid ?? "",
    username: nameOf(st.me_name),
    ...mine,
    since: now,
  };
  return { themView, meView, themOnline: theirs.presence !== "offline" };
}

// --- Mutations ----------------------------------------------------------------------------

export type AddResult =
  | { status: "requested"; to: FriendRequestView; push: FriendPush }
  | { status: "accepted"; friend: FriendView; push: FriendPush };

/**
 * A friend request from `meId` to `them`, or an accept when they had already
 * asked (auto-accept). Throws FriendError.
 */
export async function requestFriend(
  db: D1Database,
  meId: string,
  them: FriendTarget,
  now: number = Date.now(),
): Promise<AddResult> {
  if (them.id === meId) throw new FriendError("self");
  const st = await pairState(db, meId, them.id, now).first<PairState>();
  if (st === null || st.me_pid === null) throw new FriendError("not_found");
  if (st.friends) throw new FriendError("already_friends");
  // Blocked: answered like an unknown name, so the block is not revealed.
  if (st.blocked_by_them) throw new FriendError("not_found");
  const { themView, meView, themOnline } = views(st, them, now);
  if (st.their_req !== null) {
    if (st.me_count >= FRIENDS_MAX || st.them_count >= FRIENDS_MAX) {
      throw new FriendError("friend_limit");
    }
    await db.batch(befriendStatements(db, meId, them.id, now));
    return {
      status: "accepted",
      friend: themView,
      push: {
        publicId: them.publicId,
        online: themOnline,
        event: { kind: "accepted", friend: meView },
      },
    };
  }
  if (st.my_req !== null) throw new FriendError("already_requested");
  if (st.me_count >= FRIENDS_MAX || st.them_count >= FRIENDS_MAX) {
    throw new FriendError("friend_limit");
  }
  if (
    st.me_out >= FRIEND_OUTGOING_MAX ||
    st.me_recent >= FRIEND_REQUESTS_PER_WINDOW ||
    st.pair_recent >= FRIEND_PAIR_REQUESTS_PER_WINDOW ||
    (st.declined_at !== null &&
      st.declined_at > now - FRIEND_DECLINE_COOLDOWN_MS)
  ) {
    throw new FriendError("request_limit");
  }
  const writes = [
    db
      .prepare(
        `INSERT INTO friend_requests (from_id, to_id, created_at) VALUES (?, ?, ?)
         ON CONFLICT DO NOTHING`,
      )
      .bind(meId, them.id, now),
    db
      .prepare(
        `INSERT INTO friend_request_log (from_id, to_id, created_at) VALUES (?, ?, ?)`,
      )
      .bind(meId, them.id, now),
    // The log only needs the longest window (a day).
    db
      .prepare(
        `DELETE FROM friend_request_log WHERE from_id = ? AND created_at <= ?`,
      )
      .bind(
        meId,
        now - Math.max(FRIEND_PAIR_WINDOW_MS, FRIEND_REQUEST_WINDOW_MS),
      ),
  ];
  // Asking someone you blocked unblocks them.
  if (st.i_blocked) {
    writes.push(
      db
        .prepare(
          `DELETE FROM friend_blocks WHERE user_id = ? AND blocked_id = ?`,
        )
        .bind(meId, them.id),
    );
  }
  await db.batch(writes);
  return {
    status: "requested",
    to: { publicId: them.publicId, username: them.username, at: now },
    push: {
      publicId: them.publicId,
      online: themOnline,
      event: {
        kind: "request",
        from: { publicId: meView.publicId, username: meView.username, at: now },
      },
    },
  };
}

/** Accepts `them`'s pending request. Throws FriendError (not_found without one). */
export async function acceptFriend(
  db: D1Database,
  meId: string,
  them: FriendTarget,
  now: number = Date.now(),
): Promise<{ friend: FriendView; push: FriendPush }> {
  const st = await pairState(db, meId, them.id, now).first<PairState>();
  if (st === null || st.me_pid === null) throw new FriendError("not_found");
  if (st.friends) throw new FriendError("already_friends");
  if (st.their_req === null) throw new FriendError("not_found");
  if (st.me_count >= FRIENDS_MAX || st.them_count >= FRIENDS_MAX) {
    throw new FriendError("friend_limit");
  }
  await db.batch(befriendStatements(db, meId, them.id, now));
  const { themView, meView, themOnline } = views(st, them, now);
  return {
    friend: themView,
    push: {
      publicId: them.publicId,
      online: themOnline,
      event: { kind: "accepted", friend: meView },
    },
  };
}

/** The other account's id and whether its presence row is fresh, by publicId. */
function otherStatement(db: D1Database, publicId: string, now: number) {
  return db
    .prepare(
      `SELECT u.id, EXISTS (SELECT 1 FROM presence p WHERE p.user_id = u.id AND p.at > ?2) AS online
         FROM users u WHERE u.public_id = ?1`,
    )
    .bind(publicId, now - PRESENCE_TTL_MS);
}

/**
 * Deletes the pending request between the caller and `publicId`, either
 * direction (decline or withdraw). A decline also starts the sender's
 * FRIEND_DECLINE_COOLDOWN_MS. Throws not_found when there is none.
 */
export async function removeRequest(
  db: D1Database,
  meId: string,
  mePublicId: string,
  publicId: string,
  now: number = Date.now(),
): Promise<FriendPush> {
  const [, del, other] = await db.batch([
    db
      .prepare(
        `INSERT INTO friend_declines (from_id, to_id, at)
         SELECT from_id, to_id, ?3 FROM friend_requests
          WHERE to_id = ?1 AND from_id = (SELECT id FROM users WHERE public_id = ?2)
         ON CONFLICT (from_id, to_id) DO UPDATE SET at = excluded.at`,
      )
      .bind(meId, publicId, now),
    db
      .prepare(
        `DELETE FROM friend_requests
          WHERE (from_id = ?1 AND to_id = (SELECT id FROM users WHERE public_id = ?2))
             OR (to_id = ?1 AND from_id = (SELECT id FROM users WHERE public_id = ?2))`,
      )
      .bind(meId, publicId),
    otherStatement(db, publicId, now),
  ]);
  if ((del.meta?.changes ?? 0) === 0) throw new FriendError("not_found");
  const o = other.results[0] as { online: number } | undefined;
  return {
    publicId,
    online: o?.online === 1,
    event: { kind: "request_removed", publicId: mePublicId },
  };
}

/** Unfriends `publicId` (both rows). Throws not_found when not friends. */
export async function removeFriend(
  db: D1Database,
  meId: string,
  mePublicId: string,
  publicId: string,
  now: number = Date.now(),
): Promise<FriendPush> {
  const [del, other] = await db.batch([
    db
      .prepare(
        `DELETE FROM friendships
          WHERE (user_id = ?1 AND friend_id = (SELECT id FROM users WHERE public_id = ?2))
             OR (friend_id = ?1 AND user_id = (SELECT id FROM users WHERE public_id = ?2))`,
      )
      .bind(meId, publicId),
    otherStatement(db, publicId, now),
  ]);
  if ((del.meta?.changes ?? 0) === 0) throw new FriendError("not_found");
  const o = other.results[0] as { online: number } | undefined;
  return {
    publicId,
    online: o?.online === 1,
    event: { kind: "removed", publicId: mePublicId },
  };
}

/**
 * Blocks `them`: unfriends, drops the requests both ways, and from then on
 * their friend requests answer not_found and their party invites are
 * dropped. The push (if any) tells them the friendship or request is gone,
 * the same event an unfriend or a decline sends.
 */
export async function blockUser(
  db: D1Database,
  meId: string,
  mePublicId: string,
  them: FriendTarget,
  now: number = Date.now(),
): Promise<FriendPush | null> {
  if (them.id === meId) throw new FriendError("self");
  const [, friends, requests, other] = await db.batch([
    db
      .prepare(
        `INSERT INTO friend_blocks (user_id, blocked_id, created_at) VALUES (?, ?, ?)
         ON CONFLICT DO NOTHING`,
      )
      .bind(meId, them.id, now),
    db
      .prepare(
        `DELETE FROM friendships
          WHERE (user_id = ?1 AND friend_id = ?2) OR (user_id = ?2 AND friend_id = ?1)`,
      )
      .bind(meId, them.id),
    db
      .prepare(
        `DELETE FROM friend_requests
          WHERE (from_id = ?1 AND to_id = ?2) OR (from_id = ?2 AND to_id = ?1)`,
      )
      .bind(meId, them.id),
    otherStatement(db, them.publicId, now),
  ]);
  const online =
    (other.results[0] as { online: number } | undefined)?.online === 1;
  if ((friends.meta?.changes ?? 0) > 0) {
    return {
      publicId: them.publicId,
      online,
      event: { kind: "removed", publicId: mePublicId },
    };
  }
  if ((requests.meta?.changes ?? 0) > 0) {
    return {
      publicId: them.publicId,
      online,
      event: { kind: "request_removed", publicId: mePublicId },
    };
  }
  return null;
}

/** Lifts the caller's block on `publicId`. Throws not_found when there is none. */
export async function unblockUser(
  db: D1Database,
  meId: string,
  publicId: string,
): Promise<void> {
  const res = await db
    .prepare(
      `DELETE FROM friend_blocks
        WHERE user_id = ? AND blocked_id = (SELECT id FROM users WHERE public_id = ?)`,
    )
    .bind(meId, publicId)
    .run();
  if ((res.meta?.changes ?? 0) === 0) throw new FriendError("not_found");
}

/**
 * Party invites: whether `fromId` may invite `toId` (false when toId blocked
 * them) and whether they are friends (only friends learn where the invite
 * went: shown now, held in a game, held offline).
 */
export async function inviteRelation(
  db: D1Database,
  fromId: string,
  toId: string,
): Promise<{ blocked: boolean; friends: boolean }> {
  const row = await db
    .prepare(
      `SELECT
         EXISTS (SELECT 1 FROM friend_blocks WHERE user_id = ?2 AND blocked_id = ?1) AS blocked,
         EXISTS (SELECT 1 FROM friendships WHERE user_id = ?1 AND friend_id = ?2) AS friends`,
    )
    .bind(fromId, toId)
    .first<{ blocked: number; friends: number }>();
  return { blocked: row?.blocked === 1, friends: row?.friends === 1 };
}

/** The caller's publicId (null when deleted). */
export async function publicIdOf(
  db: D1Database,
  userId: string,
): Promise<string | null> {
  const row = await db
    .prepare(`SELECT public_id FROM users WHERE id = ? AND deleted_at IS NULL`)
    .bind(userId)
    .first<{ public_id: string }>();
  return row?.public_id ?? null;
}

// --- Reads --------------------------------------------------------------------------------

/** The Friends panel's data: one batch of three statements. */
export async function friendsOverview(
  db: D1Database,
  userId: string,
  now: number = Date.now(),
): Promise<FriendsOverviewResponse> {
  const [friends, incoming, outgoing] = await db.batch([
    db
      .prepare(
        `SELECT u.public_id, u.username, f.created_at, p.status AS p_status, p.at AS p_at
           FROM friendships f
           JOIN users u ON u.id = f.friend_id AND u.deleted_at IS NULL
           LEFT JOIN presence p ON p.user_id = f.friend_id
          WHERE f.user_id = ? ORDER BY f.created_at LIMIT ${FRIENDS_MAX}`,
      )
      .bind(userId),
    db
      .prepare(
        `SELECT u.public_id, u.username, r.created_at
           FROM friend_requests r JOIN users u ON u.id = r.from_id AND u.deleted_at IS NULL
          WHERE r.to_id = ? ORDER BY r.created_at DESC LIMIT ${INCOMING_LIST_MAX}`,
      )
      .bind(userId),
    db
      .prepare(
        `SELECT u.public_id, u.username, r.created_at
           FROM friend_requests r JOIN users u ON u.id = r.to_id AND u.deleted_at IS NULL
          WHERE r.from_id = ? ORDER BY r.created_at DESC LIMIT ${FRIEND_OUTGOING_MAX}`,
      )
      .bind(userId),
  ]);
  type FriendRow = PresenceCols & {
    public_id: string;
    username: string | null;
    created_at: number;
  };
  type ReqRow = {
    public_id: string;
    username: string | null;
    created_at: number;
  };
  const req = (r: ReqRow): FriendRequestView => ({
    publicId: r.public_id,
    username: nameOf(r.username),
    at: r.created_at,
  });
  return {
    friends: sortFriends(
      (friends.results as FriendRow[]).map((r) => ({
        publicId: r.public_id,
        username: nameOf(r.username),
        ...presenceOf(r, now),
        since: r.created_at,
      })),
    ),
    incoming: (incoming.results as ReqRow[]).map(req),
    outgoing: (outgoing.results as ReqRow[]).map(req),
  };
}

const iso = (ms: number) => new Date(ms).toISOString();

/** Legacy GET /friends (ApiSchemas FriendsListResponse); `page` is 1-based. */
export async function legacyFriendsPage(
  db: D1Database,
  userId: string,
  page: number,
  limit: number,
): Promise<{
  results: FriendEntry[];
  total: number;
  page: number;
  limit: number;
}> {
  const [rows, total] = await db.batch([
    db
      .prepare(
        `SELECT u.public_id, u.username, f.created_at
           FROM friendships f JOIN users u ON u.id = f.friend_id AND u.deleted_at IS NULL
          WHERE f.user_id = ? ORDER BY f.created_at, u.public_id LIMIT ? OFFSET ?`,
      )
      .bind(userId, limit, (page - 1) * limit),
    db
      .prepare(
        `SELECT count(*) AS n FROM friendships f
           JOIN users u ON u.id = f.friend_id AND u.deleted_at IS NULL
          WHERE f.user_id = ?`,
      )
      .bind(userId),
  ]);
  return {
    results: (
      rows.results as {
        public_id: string;
        username: string | null;
        created_at: number;
      }[]
    ).map((r) => ({
      publicId: r.public_id,
      username: r.username,
      createdAt: iso(r.created_at),
    })),
    total: (total.results[0] as { n: number } | undefined)?.n ?? 0,
    page,
    limit,
  };
}

/** Legacy GET /friends/requests (ApiSchemas FriendRequestsResponse). */
export async function legacyFriendRequests(
  db: D1Database,
  userId: string,
): Promise<{ incoming: FriendEntry[]; outgoing: FriendEntry[] }> {
  const o = await friendsOverview(db, userId);
  const entry = (r: FriendRequestView): FriendEntry => ({
    publicId: r.publicId,
    username: r.username,
    createdAt: iso(r.at),
  });
  return { incoming: o.incoming.map(entry), outgoing: o.outgoing.map(entry) };
}
