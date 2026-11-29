// In-game tournament sign-ups. Tournaments, their teams and the team rosters
// are their own tables (migrations/0011_tournaments.sql): nothing here reads
// or writes clan or leaderboard data.
//
// Rules (checked here; the routes add auth, Verified and the mutation gate):
// - an admin creates and edits tournaments and moves their status;
// - while registration is open (status 'open', after reg_opens_at, before
//   reg_closes_at, fewer than max_teams pending + approved teams) a Verified
//   account creates a team and becomes its captain;
// - the captain invites Verified accounts (by username or public id) as
//   players (up to team_size, the captain included) or subs (up to
//   subs_allowed); the invitee accepts or declines;
// - an account is on at most one pending or approved team per tournament;
// - the team is complete when team_size players have accepted; an admin
//   approves only a complete team, or rejects or removes it;
// - the captain can withdraw the team until the tournament is live.
// Public reads show approved teams: name, tag and display names only.

import { HttpError } from "../http";
import { all, changes, first, isConstraintError, newPublicId } from "./db";

export const TOURNAMENT_FORMATS = ["solo", "duos", "trios", "squads"] as const;
export type TournamentFormat = (typeof TOURNAMENT_FORMATS)[number];
export const FORMAT_SIZE: Record<TournamentFormat, number> = {
  solo: 1,
  duos: 2,
  trios: 3,
  squads: 4,
};
export const TOURNAMENT_STATUSES = [
  "draft",
  "open",
  "closed",
  "live",
  "finished",
] as const;
export type TournamentStatus = (typeof TOURNAMENT_STATUSES)[number];
export type TeamStatus = "pending" | "approved" | "rejected" | "withdrawn";
export type MemberRole = "player" | "sub";
export type InviteState = "invited" | "accepted" | "declined";

export const TEAM_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 _.'-]{1,30}[A-Za-z0-9.]$/;
export const TEAM_TAG_RE = /^[A-Z0-9]{2,5}$/;
const PUBLIC_ID_RE = /^[A-Za-z0-9]{10}$/;
const LIST_LIMIT = 50;
/** Active = still in the running (holds a slot, a tag and its members). */
const ACTIVE_SQL = `('pending', 'approved')`;
/** A team may invite an account again this long after it declined or was removed. */
export const REINVITE_COOLDOWN_MS = 6 * 60 * 60 * 1000;

export function tournamentError(status: number, code: string): HttpError {
  return new HttpError(status, code);
}

export interface TournamentRow {
  id: string;
  name: string;
  format: TournamentFormat;
  team_size: number;
  subs_allowed: number;
  max_teams: number;
  reg_opens_at: number | null;
  reg_closes_at: number;
  starts_at: number | null;
  status: TournamentStatus;
  rules: string | null;
  prize: string | null;
  created_at: number;
  updated_at: number;
}

interface TeamRow {
  id: string;
  tournament_id: string;
  name: string;
  tag: string;
  captain_id: string;
  status: TeamStatus;
  created_at: number;
}

interface MemberRow {
  team_id: string;
  user_id: string;
  role: MemberRole;
  state: InviteState;
  username: string | null;
  public_id: string;
}

export function registrationOpen(t: TournamentRow, now: number): boolean {
  return (
    t.status === "open" &&
    (t.reg_opens_at === null || now >= t.reg_opens_at) &&
    now < t.reg_closes_at
  );
}

const displayName = (u: string | null) => u ?? "Player";

// --- Reads ------------------------------------------------------------------------------

async function loadTournament(
  db: D1Database,
  id: string,
  { includeDraft = false } = {},
): Promise<TournamentRow> {
  const t = await first<TournamentRow>(
    db,
    `SELECT * FROM tournaments WHERE id = ?`,
    id,
  );
  if (!t || (t.status === "draft" && !includeDraft)) {
    throw tournamentError(404, "tournament_not_found");
  }
  return t;
}

async function activeTeamCounts(
  db: D1Database,
  ids: string[],
): Promise<Map<string, { active: number; approved: number }>> {
  const out = new Map<string, { active: number; approved: number }>();
  if (ids.length === 0) return out;
  const rows = await all<{
    tournament_id: string;
    active: number;
    approved: number;
  }>(
    db,
    `SELECT tournament_id,
            SUM(status IN ${ACTIVE_SQL}) AS active,
            SUM(status = 'approved') AS approved
       FROM tournament_teams
      WHERE tournament_id IN (${ids.map(() => "?").join(",")})
      GROUP BY tournament_id`,
    ...ids,
  );
  for (const r of rows) out.set(r.tournament_id, r);
  return out;
}

export function tournamentJson(
  t: TournamentRow,
  counts: { active: number; approved: number } | undefined,
  now: number,
) {
  const active = counts?.active ?? 0;
  return {
    id: t.id,
    name: t.name,
    format: t.format,
    teamSize: t.team_size,
    subsAllowed: t.subs_allowed,
    maxTeams: t.max_teams,
    regOpensAt: t.reg_opens_at,
    regClosesAt: t.reg_closes_at,
    startsAt: t.starts_at,
    status: t.status,
    rules: t.rules,
    prize: t.prize,
    registrationOpen: registrationOpen(t, now) && active < t.max_teams,
    teamsRegistered: active,
    teamsApproved: counts?.approved ?? 0,
  };
}

/** Public list: every tournament but drafts (admins: drafts too). */
export async function listTournaments(
  db: D1Database,
  now: number,
  { includeDrafts = false } = {},
) {
  const rows = await all<TournamentRow>(
    db,
    `SELECT * FROM tournaments ${includeDrafts ? "" : "WHERE status <> 'draft'"}
      ORDER BY CASE status WHEN 'live' THEN 0 WHEN 'open' THEN 1 WHEN 'closed' THEN 2
                           WHEN 'draft' THEN 3 ELSE 4 END,
               reg_closes_at DESC
      LIMIT ${LIST_LIMIT}`,
  );
  const counts = await activeTeamCounts(
    db,
    rows.map((r) => r.id),
  );
  return rows.map((t) => tournamentJson(t, counts.get(t.id), now));
}

async function membersOf(
  db: D1Database,
  tournamentId: string,
): Promise<MemberRow[]> {
  return all<MemberRow>(
    db,
    `SELECT m.team_id, m.user_id, m.role, m.state, u.username, u.public_id
       FROM tournament_members m JOIN users u ON u.id = m.user_id
      WHERE m.tournament_id = ? AND u.deleted_at IS NULL
      ORDER BY m.invited_at, m.rowid`,
    tournamentId,
  );
}

const acceptedNames = (
  members: MemberRow[],
  teamId: string,
  role: MemberRole,
) =>
  members
    .filter(
      (m) => m.team_id === teamId && m.role === role && m.state === "accepted",
    )
    .map((m) => displayName(m.username));

/** One tournament with its approved teams (names, tags, display names). */
export async function getTournament(db: D1Database, id: string, now: number) {
  const t = await loadTournament(db, id);
  const [counts, teams, members] = await Promise.all([
    activeTeamCounts(db, [id]),
    all<TeamRow>(
      db,
      `SELECT * FROM tournament_teams WHERE tournament_id = ? AND status = 'approved'
        ORDER BY created_at`,
      id,
    ),
    membersOf(db, id),
  ]);
  return {
    tournament: tournamentJson(t, counts.get(id), now),
    teams: teams.map((tm) => ({
      name: tm.name,
      tag: tm.tag,
      players: acceptedNames(members, tm.id, "player"),
      subs: acceptedNames(members, tm.id, "sub"),
    })),
  };
}

function teamDetail(
  t: TournamentRow,
  tm: TeamRow,
  members: MemberRow[],
  { withIds }: { withIds: boolean },
) {
  const mine = members.filter(
    (m) => m.team_id === tm.id && m.state !== "declined",
  );
  const players = mine.filter(
    (m) => m.role === "player" && m.state === "accepted",
  );
  return {
    id: tm.id,
    tournamentId: tm.tournament_id,
    name: tm.name,
    tag: tm.tag,
    status: tm.status,
    complete: players.length === t.team_size,
    members: mine.map((m) => ({
      name: displayName(m.username),
      ...(withIds ? { publicId: m.public_id } : {}),
      role: m.role,
      state: m.state,
      captain: m.user_id === tm.captain_id,
    })),
  };
}

/** The caller's invites and teams (GET /papi/tournaments/me). */
export async function myTournaments(db: D1Database, userId: string) {
  const invites = await all<{
    team_id: string;
    role: MemberRole;
    team_name: string;
    tag: string;
    tournament_id: string;
    tournament_name: string;
    captain: string | null;
  }>(
    db,
    `SELECT m.team_id, m.role, tt.name AS team_name, tt.tag, t.id AS tournament_id,
            t.name AS tournament_name, cu.username AS captain
       FROM tournament_members m
       JOIN tournament_teams tt ON tt.id = m.team_id
       JOIN tournaments t ON t.id = m.tournament_id
       JOIN users cu ON cu.id = tt.captain_id
      WHERE m.user_id = ? AND m.state = 'invited' AND tt.status IN ${ACTIVE_SQL}
        AND t.status IN ('open', 'closed')
      ORDER BY m.invited_at DESC LIMIT ${LIST_LIMIT}`,
    userId,
  );
  const teams = await all<TeamRow>(
    db,
    `SELECT tt.* FROM tournament_members m JOIN tournament_teams tt ON tt.id = m.team_id
      WHERE m.user_id = ? AND m.state = 'accepted'
      ORDER BY tt.status IN ${ACTIVE_SQL} DESC, tt.created_at DESC LIMIT ${LIST_LIMIT}`,
    userId,
  );
  const out = [];
  for (const tm of teams) {
    const t = await loadTournament(db, tm.tournament_id, {
      includeDraft: true,
    });
    const members = (await membersOf(db, t.id)).filter(
      (m) => m.team_id === tm.id,
    );
    out.push(teamDetail(t, tm, members, { withIds: tm.captain_id === userId }));
  }
  return {
    invites: invites.map((i) => ({
      teamId: i.team_id,
      tournamentId: i.tournament_id,
      tournamentName: i.tournament_name,
      teamName: i.team_name,
      teamTag: i.tag,
      captain: displayName(i.captain),
      role: i.role,
    })),
    teams: out,
    captainOf: teams.filter((t) => t.captain_id === userId).map((t) => t.id),
  };
}

// --- Player mutations -------------------------------------------------------------------

function requireOpen(t: TournamentRow, now: number): void {
  if (!registrationOpen(t, now)) {
    throw tournamentError(409, "registration_closed");
  }
}

/** SQL: the user is accepted on an active team of tournament ?T (params ?1 user, ?2 tournament). */
const ON_ACTIVE_TEAM_SQL = `EXISTS (
  SELECT 1 FROM tournament_members om JOIN tournament_teams ot ON ot.id = om.team_id
   WHERE om.user_id = ?1 AND om.tournament_id = ?2 AND om.state = 'accepted'
     AND ot.status IN ${ACTIVE_SQL})`;

async function onActiveTeam(
  db: D1Database,
  userId: string,
  tournamentId: string,
): Promise<boolean> {
  const r = await db
    .prepare(`SELECT ${ON_ACTIVE_TEAM_SQL} AS on_team`)
    .bind(userId, tournamentId)
    .first<{ on_team: number }>();
  return r?.on_team === 1;
}

export function parseTeamName(raw: string): string {
  const name = raw.trim().replace(/\s+/g, " ");
  if (!TEAM_NAME_RE.test(name)) throw tournamentError(400, "bad_team_name");
  return name;
}

export function parseTeamTag(raw: string): string {
  const tag = raw.trim().toUpperCase();
  if (!TEAM_TAG_RE.test(tag)) throw tournamentError(400, "bad_team_tag");
  return tag;
}

/** Creates a pending team with the caller as captain (and first player). */
export async function createTeam(
  db: D1Database,
  userId: string,
  tournamentId: string,
  input: { name: string; tag: string },
  now: number,
): Promise<{ id: string; name: string; tag: string }> {
  const t = await loadTournament(db, tournamentId);
  requireOpen(t, now);
  const name = parseTeamName(input.name);
  const tag = parseTeamTag(input.tag);
  if (await onActiveTeam(db, userId, t.id)) {
    throw tournamentError(409, "already_on_team");
  }
  const id = newPublicId(12);
  let results: D1Result[];
  try {
    results = await db.batch([
      db
        .prepare(
          `INSERT INTO tournament_teams (id, tournament_id, name, tag, captain_id, status, created_at, updated_at)
           SELECT ?3, ?2, ?4, ?5, ?1, 'pending', ?6, ?6
            WHERE (SELECT COUNT(*) FROM tournament_teams
                    WHERE tournament_id = ?2 AND status IN ${ACTIVE_SQL}) < ?7
              AND NOT ${ON_ACTIVE_TEAM_SQL}`,
        )
        .bind(userId, t.id, id, name, tag, now, t.max_teams),
      db
        .prepare(
          `INSERT INTO tournament_members (team_id, tournament_id, user_id, role, state, invited_at, responded_at)
           SELECT ?1, ?2, ?3, 'player', 'accepted', ?4, ?4
            WHERE EXISTS (SELECT 1 FROM tournament_teams WHERE id = ?1)`,
        )
        .bind(id, t.id, userId, now),
    ]);
  } catch (e) {
    if (!isConstraintError(e)) throw e;
    const clash = await first<{ tag: string }>(
      db,
      `SELECT tag FROM tournament_teams
        WHERE tournament_id = ? AND status IN ${ACTIVE_SQL} AND tag = ?`,
      t.id,
      tag,
    );
    throw tournamentError(409, clash ? "tag_taken" : "name_taken");
  }
  if (changes(results[0]) === 0) {
    if (await onActiveTeam(db, userId, t.id)) {
      throw tournamentError(409, "already_on_team");
    }
    throw tournamentError(409, "tournament_full");
  }
  return { id, name, tag };
}

/** The caller's active team in the tournament, as captain (404 / 403 otherwise). */
async function captainTeam(
  db: D1Database,
  userId: string,
  tournamentId: string,
): Promise<TeamRow> {
  const team = await first<TeamRow>(
    db,
    `SELECT tt.* FROM tournament_teams tt
       JOIN tournament_members m ON m.team_id = tt.id AND m.user_id = ?1 AND m.state = 'accepted'
      WHERE tt.tournament_id = ?2 AND tt.status IN ${ACTIVE_SQL}`,
    userId,
    tournamentId,
  );
  if (!team) throw tournamentError(404, "no_team");
  if (team.captain_id !== userId) throw tournamentError(403, "not_captain");
  return team;
}

interface InviteTarget {
  id: string;
  username: string | null;
}

/** A live, Verified, non-bot account by public id or (unique) username. */
export async function findInvitee(
  db: D1Database,
  query: string,
): Promise<InviteTarget> {
  const q = query.trim();
  if (q.length === 0 || q.length > 64)
    throw tournamentError(404, "player_not_found");
  const rows = await all<
    InviteTarget & { public_id: string; verified: number }
  >(
    db,
    `SELECT u.id, u.username, u.public_id,
            EXISTS (SELECT 1 FROM account_verification v
                     WHERE v.user_id = u.id AND v.status = 'verified') AS verified
       FROM users u
      WHERE u.deleted_at IS NULL AND u.is_bot = 0 AND u.role NOT IN ('banned', 'flagged')
        AND (${PUBLIC_ID_RE.test(q) ? "u.public_id = ?1 OR " : ""}lower(u.username) = lower(?1))
      LIMIT 6`,
    q,
  );
  if (rows.length === 0) throw tournamentError(404, "player_not_found");
  // An exact public id wins over a username that happens to look like one.
  const exact = rows.filter((r) => r.public_id === q);
  const pool = exact.length > 0 ? exact : rows;
  const verified = pool.filter((r) => r.verified === 1);
  if (verified.length === 0) throw tournamentError(409, "target_not_verified");
  if (verified.length > 1) throw tournamentError(409, "ambiguous_name");
  return { id: verified[0].id, username: verified[0].username };
}

/** The captain invites a Verified account as a player or a sub. */
export async function inviteMember(
  db: D1Database,
  captainId: string,
  tournamentId: string,
  query: string,
  role: MemberRole,
  now: number,
): Promise<{ name: string; role: MemberRole }> {
  const t = await loadTournament(db, tournamentId);
  requireOpen(t, now);
  const team = await captainTeam(db, captainId, t.id);
  const cap = role === "player" ? t.team_size : t.subs_allowed;
  if (cap === 0) throw tournamentError(409, "subs_not_allowed");
  const target = await findInvitee(db, query);
  if (target.id === captainId) throw tournamentError(400, "cannot_invite_self");
  if (await onActiveTeam(db, target.id, t.id)) {
    const same = await first<{ ok: number }>(
      db,
      `SELECT 1 AS ok FROM tournament_members WHERE team_id = ? AND user_id = ? AND state = 'accepted'`,
      team.id,
      target.id,
    );
    throw tournamentError(409, same ? "already_invited" : "target_on_team");
  }
  const res = await db
    .prepare(
      `INSERT INTO tournament_members (team_id, tournament_id, user_id, role, state, invited_at)
       SELECT ?1, ?2, ?3, ?4, 'invited', ?5
        WHERE (SELECT COUNT(*) FROM tournament_members
                WHERE team_id = ?1 AND role = ?4 AND state IN ('invited', 'accepted')) < ?6
       ON CONFLICT (team_id, user_id) DO UPDATE
         SET state = 'invited', role = excluded.role, invited_at = excluded.invited_at,
             responded_at = NULL
       WHERE tournament_members.state = 'declined'
         AND COALESCE(tournament_members.responded_at, 0) <= ?7`,
    )
    .bind(team.id, t.id, target.id, role, now, cap, now - REINVITE_COOLDOWN_MS)
    .run();
  if (changes(res) === 0) {
    const existing = await first<{
      state: InviteState;
      responded_at: number | null;
    }>(
      db,
      `SELECT state, responded_at FROM tournament_members WHERE team_id = ? AND user_id = ?`,
      team.id,
      target.id,
    );
    if (existing && existing.state !== "declined") {
      throw tournamentError(409, "already_invited");
    }
    if (existing && (existing.responded_at ?? 0) > now - REINVITE_COOLDOWN_MS) {
      throw tournamentError(409, "invite_cooldown");
    }
    throw tournamentError(409, role === "player" ? "team_full" : "subs_full");
  }
  return { name: displayName(target.username), role };
}

/** The invitee accepts or declines an invite to team `teamId`. */
export async function respondInvite(
  db: D1Database,
  userId: string,
  teamId: string,
  accept: boolean,
  now: number,
): Promise<void> {
  const row = await first<{
    role: MemberRole;
    tournament_id: string;
    team_status: TeamStatus;
  }>(
    db,
    `SELECT m.role, m.tournament_id, tt.status AS team_status
       FROM tournament_members m JOIN tournament_teams tt ON tt.id = m.team_id
      WHERE m.team_id = ? AND m.user_id = ? AND m.state = 'invited'`,
    teamId,
    userId,
  );
  if (!row) throw tournamentError(404, "invite_not_found");
  if (!accept) {
    await db
      .prepare(
        `UPDATE tournament_members SET state = 'declined', responded_at = ?3
          WHERE team_id = ?1 AND user_id = ?2 AND state = 'invited'`,
      )
      .bind(teamId, userId, now)
      .run();
    return;
  }
  if (row.team_status !== "pending" && row.team_status !== "approved") {
    throw tournamentError(409, "team_inactive");
  }
  const t = await loadTournament(db, row.tournament_id);
  requireOpen(t, now);
  const cap = row.role === "player" ? t.team_size : t.subs_allowed;
  const [res] = await db.batch([
    db
      .prepare(
        `UPDATE tournament_members SET state = 'accepted', responded_at = ?4
          WHERE team_id = ?3 AND user_id = ?1 AND state = 'invited'
            AND NOT ${ON_ACTIVE_TEAM_SQL}
            AND (SELECT COUNT(*) FROM tournament_members
                  WHERE team_id = ?3 AND role = ?5 AND state = 'accepted') < ?6`,
      )
      .bind(userId, t.id, teamId, now, row.role, cap),
    // Other invites in this tournament lapse once the account is on a team.
    db
      .prepare(
        `UPDATE tournament_members SET state = 'declined', responded_at = ?4
          WHERE user_id = ?1 AND tournament_id = ?2 AND team_id <> ?3 AND state = 'invited'
            AND EXISTS (SELECT 1 FROM tournament_members
                         WHERE team_id = ?3 AND user_id = ?1 AND state = 'accepted')`,
      )
      .bind(userId, t.id, teamId, now),
    // A roster change sends an approved team back for review.
    db
      .prepare(
        `UPDATE tournament_teams SET status = 'pending', updated_at = ?3
          WHERE id = ?2 AND status = 'approved'
            AND EXISTS (SELECT 1 FROM tournament_members
                         WHERE team_id = ?2 AND user_id = ?1 AND state = 'accepted')`,
      )
      .bind(userId, teamId, now),
  ]);
  if (changes(res) === 0) {
    throw tournamentError(
      409,
      (await onActiveTeam(db, userId, t.id)) ? "already_on_team" : "team_full",
    );
  }
}

/**
 * The captain takes back an invite or drops a member (not themself). The row
 * stays as `declined` (hidden), so re-inviting waits out the cooldown, and
 * dropping an accepted member sends an approved team back for review.
 */
export async function removeMember(
  db: D1Database,
  captainId: string,
  tournamentId: string,
  publicId: string,
  now: number,
): Promise<void> {
  const t = await loadTournament(db, tournamentId);
  if (t.status === "live" || t.status === "finished") {
    throw tournamentError(409, "tournament_locked");
  }
  const team = await captainTeam(db, captainId, t.id);
  const target = `(SELECT id FROM users WHERE public_id = ?3)`;
  const [, res] = await db.batch([
    db
      .prepare(
        `UPDATE tournament_teams SET status = 'pending', updated_at = ?4
          WHERE id = ?1 AND status = 'approved'
            AND EXISTS (SELECT 1 FROM tournament_members
                         WHERE team_id = ?1 AND user_id <> ?2 AND user_id = ${target}
                           AND state = 'accepted')`,
      )
      .bind(team.id, captainId, publicId, now),
    db
      .prepare(
        `UPDATE tournament_members SET state = 'declined', responded_at = ?4
          WHERE team_id = ?1 AND user_id <> ?2 AND user_id = ${target}
            AND state IN ('invited', 'accepted')`,
      )
      .bind(team.id, captainId, publicId, now),
  ]);
  if (changes(res) === 0) throw tournamentError(404, "member_not_found");
}

/** The captain withdraws the team (until the tournament is live). */
export async function withdrawTeam(
  db: D1Database,
  captainId: string,
  tournamentId: string,
  now: number,
): Promise<void> {
  const t = await loadTournament(db, tournamentId);
  if (t.status === "live" || t.status === "finished") {
    throw tournamentError(409, "tournament_locked");
  }
  const team = await captainTeam(db, captainId, t.id);
  await db
    .prepare(
      `UPDATE tournament_teams SET status = 'withdrawn', updated_at = ? WHERE id = ?`,
    )
    .bind(now, team.id)
    .run();
}

// --- Admin ------------------------------------------------------------------------------

export interface TournamentInput {
  name: string;
  format: TournamentFormat;
  subsAllowed: number;
  maxTeams: number;
  regOpensAt: number | null;
  regClosesAt: number;
  startsAt: number | null;
  status: TournamentStatus;
  rules: string | null;
  prize: string | null;
}

function checkTimes(i: Pick<TournamentInput, "regOpensAt" | "regClosesAt">) {
  if (i.regOpensAt !== null && i.regOpensAt >= i.regClosesAt) {
    throw tournamentError(400, "bad_times");
  }
}

export async function createTournament(
  db: D1Database,
  input: TournamentInput,
  now: number,
) {
  checkTimes(input);
  const id = newPublicId();
  await db
    .prepare(
      `INSERT INTO tournaments (id, name, format, team_size, subs_allowed, max_teams, reg_opens_at,
                                reg_closes_at, starts_at, status, rules, prize, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      input.name.trim(),
      input.format,
      FORMAT_SIZE[input.format],
      input.subsAllowed,
      input.maxTeams,
      input.regOpensAt,
      input.regClosesAt,
      input.startsAt,
      input.status,
      input.rules,
      input.prize,
      now,
      now,
    )
    .run();
  return tournamentJson(
    await loadTournament(db, id, { includeDraft: true }),
    undefined,
    now,
  );
}

export async function updateTournament(
  db: D1Database,
  id: string,
  patch: Partial<TournamentInput>,
  now: number,
) {
  const t = await loadTournament(db, id, { includeDraft: true });
  const merged = {
    name: patch.name?.trim() ?? t.name,
    format: patch.format ?? t.format,
    subsAllowed: patch.subsAllowed ?? t.subs_allowed,
    maxTeams: patch.maxTeams ?? t.max_teams,
    regOpensAt:
      patch.regOpensAt !== undefined ? patch.regOpensAt : t.reg_opens_at,
    regClosesAt: patch.regClosesAt ?? t.reg_closes_at,
    startsAt: patch.startsAt !== undefined ? patch.startsAt : t.starts_at,
    status: patch.status ?? t.status,
    rules: patch.rules !== undefined ? patch.rules : t.rules,
    prize: patch.prize !== undefined ? patch.prize : t.prize,
  };
  checkTimes(merged);
  // The format fixes the roster size: it can change only before any team.
  if (merged.format !== t.format) {
    const any = await first<{ ok: number }>(
      db,
      `SELECT 1 AS ok FROM tournament_teams WHERE tournament_id = ? LIMIT 1`,
      id,
    );
    if (any) throw tournamentError(409, "format_locked");
  }
  await db
    .prepare(
      `UPDATE tournaments SET name = ?, format = ?, team_size = ?, subs_allowed = ?, max_teams = ?,
              reg_opens_at = ?, reg_closes_at = ?, starts_at = ?, status = ?, rules = ?, prize = ?,
              updated_at = ?
        WHERE id = ?`,
    )
    .bind(
      merged.name,
      merged.format,
      FORMAT_SIZE[merged.format],
      merged.subsAllowed,
      merged.maxTeams,
      merged.regOpensAt,
      merged.regClosesAt,
      merged.startsAt,
      merged.status,
      merged.rules,
      merged.prize,
      now,
      id,
    )
    .run();
  const counts = await activeTeamCounts(db, [id]);
  return tournamentJson(
    await loadTournament(db, id, { includeDraft: true }),
    counts.get(id),
    now,
  );
}

/** Every tournament (drafts too) with every team and roster, for admins. */
export async function adminTournaments(db: D1Database, now: number) {
  const list = await listTournaments(db, now, { includeDrafts: true });
  const out = [];
  for (const t of list) {
    const row = await loadTournament(db, t.id, { includeDraft: true });
    const [teams, members] = await Promise.all([
      all<TeamRow>(
        db,
        `SELECT * FROM tournament_teams WHERE tournament_id = ?
          ORDER BY status IN ${ACTIVE_SQL} DESC, created_at`,
        t.id,
      ),
      membersOf(db, t.id),
    ]);
    out.push({
      ...t,
      teams: teams.map((tm) =>
        teamDetail(row, tm, members, { withIds: false }),
      ),
    });
  }
  return out;
}

/**
 * Approve (pending, complete teams only) or reject (pending or approved) a
 * team. A rejected team is never re-approved: its members were free to join
 * other teams and its slot may be gone, so its captain registers it again.
 */
export async function setTeamStatus(
  db: D1Database,
  teamId: string,
  status: "approved" | "rejected",
  now: number,
): Promise<void> {
  const team = await first<TeamRow>(
    db,
    `SELECT * FROM tournament_teams WHERE id = ?`,
    teamId,
  );
  if (!team) throw tournamentError(404, "team_not_found");
  if (team.status === status) return;
  if (team.status === "withdrawn" || team.status === "rejected") {
    throw tournamentError(409, "team_inactive");
  }
  let teamSize = 0;
  if (status === "approved") {
    const t = await loadTournament(db, team.tournament_id, {
      includeDraft: true,
    });
    teamSize = t.team_size;
    const r = await first<{ n: number }>(
      db,
      `SELECT COUNT(*) AS n FROM tournament_members
        WHERE team_id = ? AND role = 'player' AND state = 'accepted'`,
      teamId,
    );
    if ((r?.n ?? 0) !== t.team_size)
      throw tournamentError(409, "team_incomplete");
  }
  // Conditional on the state read above: a withdraw, a reject or a roster
  // change in between makes this a no-op instead of approving a stale team.
  const res = await db
    .prepare(
      status === "approved"
        ? `UPDATE tournament_teams SET status = 'approved', updated_at = ?2
            WHERE id = ?1 AND status = 'pending'
              AND (SELECT COUNT(*) FROM tournament_members
                    WHERE team_id = ?1 AND role = 'player' AND state = 'accepted') = ?3`
        : `UPDATE tournament_teams SET status = 'rejected', updated_at = ?2
            WHERE id = ?1 AND status IN ${ACTIVE_SQL}`,
    )
    .bind(teamId, now, ...(status === "approved" ? [teamSize] : []))
    .run();
  if (changes(res) === 0) throw tournamentError(409, "team_inactive");
}

/** Deletes a team and its roster. */
export async function removeTeam(
  db: D1Database,
  teamId: string,
): Promise<void> {
  const [, res] = await db.batch([
    db.prepare(`DELETE FROM tournament_members WHERE team_id = ?`).bind(teamId),
    db.prepare(`DELETE FROM tournament_teams WHERE id = ?`).bind(teamId),
  ]);
  if (changes(res) === 0) throw tournamentError(404, "team_not_found");
}
