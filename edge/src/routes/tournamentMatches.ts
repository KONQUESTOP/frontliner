// Tournament match routes (core/tournamentMatches.ts). Reads are public; every
// host path is admin only (requireHost: ADMIN_API_KEY, or an account whose
// current D1 role is admin or root AND that has unlocked the host panel,
// core/hostSession.ts) and a write, for an account, takes a mutation
// token. Registered by routes/tournaments.ts ahead of its `:id` routes.
//
//   GET    /papi/tournaments/matches?tournament=<ref>    a tournament's matches
//   GET    /papi/tournaments/matches/:matchId            one match (share links)
//   GET    /papi/tournaments/admin/matches?tournament=   the host's list (cancelled too)
//   POST   /papi/tournaments/admin/matches               create (opens the lobby when due)
//   PATCH  /papi/tournaments/admin/matches/:matchId      edit
//   POST   /papi/tournaments/admin/matches/:matchId/open    open the lobby now
//   POST   /papi/tournaments/admin/matches/:matchId/start   start the game now
//   POST   /papi/tournaments/admin/matches/:matchId/cancel  cancel
//   GET    /papi/tournaments/admin/matches/:matchId/roster  who is in the room

import { requireHost } from "../core/hostSession";
import {
  adminMatch,
  cancelMatch,
  createMatch,
  getMatch,
  listMatches,
  matchError,
  MatchCreateSchema,
  MatchPatchSchema,
  matchRoster,
  openMatch,
  startMatch,
  updateMatch,
} from "../core/tournamentMatches";
import {
  json,
  readJson,
  takeMutation,
  type Handler,
  type RequestContext,
  type Router,
} from "../http";

async function admin(c: RequestContext, { mutating = true } = {}) {
  // requireAdmin, then (for an account) an open host session.
  const p = await requireHost(c);
  if (mutating && p.kind === "user") await takeMutation(c.env, p.userId);
  return p;
}

const matchId = (c: RequestContext) => c.params.matchId ?? "";

function ref(c: RequestContext): string {
  const r = c.url.searchParams.get("tournament") ?? "";
  if (r.length === 0 || r.length > 64) throw matchError(400, "bad_tournament");
  return r;
}

/** Live data (players in the room): never cached. */
function fresh(res: Response): Response {
  res.headers.set("cache-control", "no-store");
  return res;
}

const list: Handler = async (c) =>
  fresh(json({ matches: await listMatches(c.env, ref(c), Date.now()) }));

const one: Handler = async (c) =>
  fresh(json(await getMatch(c.env, matchId(c), Date.now())));

const adminList: Handler = async (c) => {
  await admin(c, { mutating: false });
  return fresh(
    json({
      matches: await listMatches(c.env, ref(c), Date.now(), { admin: true }),
    }),
  );
};

const create: Handler = async (c) => {
  const p = await admin(c);
  const body = await readJson(c.req, MatchCreateSchema);
  const by = p.kind === "user" ? p.userId : "api_key";
  return json(await createMatch(c.env, body, by, Date.now()), 201);
};

const patch: Handler = async (c) => {
  await admin(c);
  const body = await readJson(c.req, MatchPatchSchema);
  return json(await updateMatch(c.env, matchId(c), body, Date.now()));
};

const openNow: Handler = async (c) => {
  await admin(c);
  const now = Date.now();
  await openMatch(c.env, matchId(c), now);
  return json(await adminMatch(c.env, matchId(c), now));
};

const start: Handler = async (c) => {
  await admin(c);
  return json(await startMatch(c.env, matchId(c), Date.now()));
};

const cancel: Handler = async (c) => {
  await admin(c);
  return json(await cancelMatch(c.env, matchId(c), Date.now()));
};

const roster: Handler = async (c) => {
  await admin(c, { mutating: false });
  return fresh(json(await matchRoster(c.env, matchId(c))));
};

export function register(r: Router): void {
  r.get("/papi/tournaments/matches", list);
  r.get("/papi/tournaments/matches/:matchId", one);
  r.get("/papi/tournaments/admin/matches", adminList);
  r.post("/papi/tournaments/admin/matches", create);
  r.patch("/papi/tournaments/admin/matches/:matchId", patch);
  r.post("/papi/tournaments/admin/matches/:matchId/open", openNow);
  r.post("/papi/tournaments/admin/matches/:matchId/start", start);
  r.post("/papi/tournaments/admin/matches/:matchId/cancel", cancel);
  r.get("/papi/tournaments/admin/matches/:matchId/roster", roster);
}
