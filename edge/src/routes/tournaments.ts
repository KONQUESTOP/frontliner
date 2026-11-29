// Tournament sign-up routes. Rules and D1 work live in core/tournaments.ts;
// this file parses requests, authenticates, checks Verified and takes the
// mutation token. Admin paths sit under /papi/tournaments/admin and are
// registered before the `:id` ones; an admin account also needs an open host
// session for them (requireHost, core/hostSession.ts).

import { z } from "zod";
import { loadActor } from "../core/clans";
import { first } from "../core/db";
import { hostSessionExpiry, requireHost } from "../core/hostSession";
import {
  adminTournaments,
  createTeam,
  createTournament,
  getTournament,
  inviteMember,
  listTournaments,
  myTournaments,
  removeMember,
  removeTeam,
  respondInvite,
  setTeamStatus,
  TOURNAMENT_FORMATS,
  TOURNAMENT_STATUSES,
  updateTournament,
  withdrawTeam,
} from "../core/tournaments";
import { isVerified, requireVerified } from "../core/verification";
import {
  json,
  readJson,
  requireUser,
  takeMutation,
  type Handler,
  type RequestContext,
  type Router,
} from "../http";
import { register as registerMatches } from "./tournamentMatches";

const MAX_INVITES = 7;

const Role = z.enum(["player", "sub"]);
const InviteBody = z.object({ name: z.string().min(1).max(64), role: Role });
const CreateTeamBody = z.object({
  name: z.string().max(64),
  tag: z.string().max(16),
  invites: z.array(InviteBody).max(MAX_INVITES).optional(),
});
const RemoveBody = z.object({ publicId: z.string().min(1).max(64) });

const time = z.number().int().min(0).max(8_640_000_000_000);
const TournamentBody = z.object({
  name: z.string().trim().min(3).max(80),
  format: z.enum(TOURNAMENT_FORMATS),
  subsAllowed: z.number().int().min(0).max(4).default(0),
  maxTeams: z.number().int().min(2).max(512),
  regOpensAt: time.nullable().default(null),
  regClosesAt: time,
  startsAt: time.nullable().default(null),
  status: z.enum(TOURNAMENT_STATUSES).default("draft"),
  rules: z.string().max(4000).nullable().default(null),
  prize: z.string().max(500).nullable().default(null),
});
const TournamentPatch = z
  .object({
    name: z.string().trim().min(3).max(80),
    format: z.enum(TOURNAMENT_FORMATS),
    subsAllowed: z.number().int().min(0).max(4),
    maxTeams: z.number().int().min(2).max(512),
    regOpensAt: time.nullable(),
    regClosesAt: time,
    startsAt: time.nullable(),
    status: z.enum(TOURNAMENT_STATUSES),
    rules: z.string().max(4000).nullable(),
    prize: z.string().max(500).nullable(),
  })
  .partial();
const TeamStatusBody = z.object({ status: z.enum(["approved", "rejected"]) });

const id = (c: RequestContext, name = "id") => c.params[name] ?? "";

/** The live caller after the mutation gate; `verified` adds requireVerified. */
async function mutatingCaller(c: RequestContext, { verified = false } = {}) {
  const user = await requireUser(c);
  const me = await loadActor(c.env.DB, user.userId);
  if (verified) await requireVerified(c.env.DB, me.id);
  await takeMutation(c.env, me.id);
  return me;
}

/** Admin, and (for an account) a mutation token. */
async function admin(c: RequestContext, { mutating = true } = {}) {
  // requireAdmin, then (for an account) an open host session.
  const p = await requireHost(c);
  if (mutating && p.kind === "user") await takeMutation(c.env, p.userId);
  return p;
}

async function isAdminUser(db: D1Database, userId: string): Promise<boolean> {
  const r = await first<{ role: string }>(
    db,
    `SELECT role FROM users WHERE id = ? AND deleted_at IS NULL`,
    userId,
  );
  return r?.role === "admin" || r?.role === "root";
}

// --- Public -----------------------------------------------------------------------------

const list: Handler = async (c) =>
  json({ tournaments: await listTournaments(c.env.DB, Date.now()) });

const detail: Handler = async (c) =>
  json(await getTournament(c.env.DB, id(c), Date.now()));

// --- Players ----------------------------------------------------------------------------

const me: Handler = async (c) => {
  const user = await requireUser(c);
  const actor = await loadActor(c.env.DB, user.userId);
  const [verified, isAdmin, mine] = await Promise.all([
    isVerified(c.env.DB, actor.id),
    isAdminUser(c.env.DB, actor.id),
    myTournaments(c.env.DB, actor.id),
  ]);
  // Admins: whether the host panel is unlocked (core/hostSession.ts).
  const hostUntil = isAdmin
    ? await hostSessionExpiry(c.env, c.req, actor.id)
    : null;
  return json({
    verified,
    admin: isAdmin,
    ...(isAdmin
      ? { host: { unlocked: hostUntil !== null, expiresAt: hostUntil } }
      : {}),
    ...mine,
  });
};

const createTeamH: Handler = async (c) => {
  const me = await mutatingCaller(c, { verified: true });
  const body = await readJson(c.req, CreateTeamBody);
  const now = Date.now();
  const team = await createTeam(c.env.DB, me.id, id(c), body, now);
  // Invites are best effort: the team exists either way, each gets a result.
  const invites = [];
  for (const inv of body.invites ?? []) {
    try {
      invites.push({
        ok: true as const,
        ...(await inviteMember(
          c.env.DB,
          me.id,
          id(c),
          inv.name,
          inv.role,
          now,
        )),
      });
    } catch (e) {
      const code = (e as { code?: string }).code ?? "error";
      invites.push({
        ok: false as const,
        name: inv.name,
        role: inv.role,
        code,
      });
    }
  }
  return json({ team, invites }, 201);
};

const invite: Handler = async (c) => {
  const me = await mutatingCaller(c, { verified: true });
  const body = await readJson(c.req, InviteBody);
  return json(
    await inviteMember(
      c.env.DB,
      me.id,
      id(c),
      body.name,
      body.role,
      Date.now(),
    ),
  );
};

const removeMemberH: Handler = async (c) => {
  const me = await mutatingCaller(c);
  const body = await readJson(c.req, RemoveBody);
  await removeMember(c.env.DB, me.id, id(c), body.publicId, Date.now());
  return json({ ok: true });
};

const withdraw: Handler = async (c) => {
  const me = await mutatingCaller(c);
  await withdrawTeam(c.env.DB, me.id, id(c), Date.now());
  return json({ ok: true });
};

const respond =
  (accept: boolean): Handler =>
  async (c) => {
    // Declining needs no Verified status (anyone can say no).
    const me = await mutatingCaller(c, { verified: accept });
    await respondInvite(c.env.DB, me.id, id(c, "teamId"), accept, Date.now());
    return json({ ok: true });
  };

// --- Admin ------------------------------------------------------------------------------

const adminList: Handler = async (c) => {
  await admin(c, { mutating: false });
  return json({ tournaments: await adminTournaments(c.env.DB, Date.now()) });
};

const adminCreate: Handler = async (c) => {
  await admin(c);
  const body = await readJson(c.req, TournamentBody);
  return json(await createTournament(c.env.DB, body, Date.now()), 201);
};

const adminPatch: Handler = async (c) => {
  await admin(c);
  const body = await readJson(c.req, TournamentPatch);
  return json(await updateTournament(c.env.DB, id(c), body, Date.now()));
};

const adminTeamStatus: Handler = async (c) => {
  await admin(c);
  const body = await readJson(c.req, TeamStatusBody);
  await setTeamStatus(c.env.DB, id(c, "teamId"), body.status, Date.now());
  return json({ ok: true });
};

const adminRemoveTeam: Handler = async (c) => {
  await admin(c);
  await removeTeam(c.env.DB, id(c, "teamId"));
  return json({ ok: true });
};

export function register(r: Router): void {
  // Matches first: /papi/tournaments/matches would otherwise be an `:id`.
  registerMatches(r);
  r.get("/papi/tournaments", list);
  r.get("/papi/tournaments/me", me);
  r.get("/papi/tournaments/admin", adminList);
  r.post("/papi/tournaments/admin", adminCreate);
  r.patch("/papi/tournaments/admin/:id", adminPatch);
  r.post("/papi/tournaments/admin/teams/:teamId/status", adminTeamStatus);
  r.delete("/papi/tournaments/admin/teams/:teamId", adminRemoveTeam);
  r.post("/papi/tournaments/teams/:teamId/accept", respond(true));
  r.post("/papi/tournaments/teams/:teamId/decline", respond(false));
  r.get("/papi/tournaments/:id", detail);
  r.post("/papi/tournaments/:id/teams", createTeamH);
  r.post("/papi/tournaments/:id/team/invite", invite);
  r.post("/papi/tournaments/:id/team/remove", removeMemberH);
  r.post("/papi/tournaments/:id/team/withdraw", withdraw);
}
