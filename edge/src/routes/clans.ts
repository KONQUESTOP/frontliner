// Clan routes (docs/Frontliner-Cloudflare.md §5.3, WP4). Paths are exactly
// what src/client/ClanApi.ts calls, plus POST /papi/clans. The rules and the
// D1 work live in core/clans.ts; this file parses requests, authenticates and
// takes the mutation token (§5.7). Donations, fund transfers and boosts have
// no route, so the index answers 404 for them.

import {
  ClanGameFilterSchema,
  type ClanGameFilter,
} from "@openfront/shared/ClanApiSchemas";
import { z } from "zod";
import {
  allClanTags,
  approveRequest,
  banPlayer,
  browseClans,
  clanError,
  clanExists,
  createClan,
  demoteMember,
  denyRequest,
  disbandClan,
  getClan,
  joinClan,
  kickMember,
  leaveClan,
  listBans,
  listClanGames,
  listMembers,
  listRequests,
  loadActor,
  loadTarget,
  normalizeBanReason,
  paging,
  parseTag,
  promoteMember,
  transferLeadership,
  unbanPlayer,
  updateClan,
  withdrawRequest,
} from "../core/clans";
import { isVerified } from "../core/verification";
import {
  json,
  noContent,
  readJson,
  requireUser,
  takeMutation,
  type Handler,
  type RequestContext,
  type Router,
} from "../http";

const CreateBody = z.object({
  tag: z.string().max(32),
  name: z.string().max(200),
  description: z.string().max(2000).optional(),
  isOpen: z.boolean().optional(),
});

const PatchBody = z.object({
  name: z.string().max(200).optional(),
  description: z.string().max(2000).optional(),
  discordUrl: z.string().max(255).nullable().optional(),
  isOpen: z.boolean().optional(),
});

const TargetBody = z.object({
  targetPublicId: z.string().min(1).max(64),
  reason: z.string().max(2000).nullable().optional(),
});

/** The `:tag` param, canonical; 404 when it can never be a tag. */
function tagParam(c: RequestContext): string {
  const tag = parseTag(c.params.tag ?? "");
  if (tag === null) throw clanError("not_found");
  return tag;
}

/** The authenticated, live caller. */
async function caller(c: RequestContext) {
  const user = await requireUser(c);
  return loadActor(c.env.DB, user.userId);
}

/**
 * The caller, after the mutation gate (429): rate limit, D1 write budget
 * (clan edits are non-essential), a bucket token and a daily-cap slot.
 */
async function mutatingCaller(c: RequestContext) {
  const me = await caller(c);
  await takeMutation(c.env, me.id);
  return me;
}

const ok = () => json({ ok: true });

// --- Handlers -----------------------------------------------------------------------

const create: Handler = async (c) => {
  const me = await caller(c);
  // Creating a clan is a Verified feature (joining stays open to Members).
  if (!(await isVerified(c.env.DB, me.id))) throw clanError("not_verified");
  await takeMutation(c.env, me.id);
  const body = await readJson(c.req, CreateBody);
  return json(await createClan(c.env.DB, me.id, body), 201);
};

const browse: Handler = async (c) => {
  const p = paging(c.url);
  const sp = c.url.searchParams;
  const open = sp.get("open");
  return json(
    await browseClans(c.env.DB, {
      ...p,
      search: sp.get("search") ?? undefined,
      sortField: sp.get("sortField") ?? undefined,
      sortOrder: sp.get("sortOrder") ?? undefined,
      open: open === "true" ? true : open === "false" ? false : undefined,
    }),
  );
};

const reservedTags: Handler = async (c) => json(await allClanTags(c.env.DB));

const exists: Handler = async (c) => {
  const tag = parseTag(c.params.tag ?? "");
  if (tag === null || !(await clanExists(c.env.DB, tag))) {
    throw clanError("not_found");
  }
  return json({ exists: true });
};

const detail: Handler = async (c) => json(await getClan(c.env.DB, tagParam(c)));

const patch: Handler = async (c) => {
  const tag = tagParam(c);
  const me = await mutatingCaller(c);
  const body = await readJson(c.req, PatchBody);
  return json(await updateClan(c.env.DB, me.id, tag, body));
};

const disband: Handler = async (c) => {
  const tag = tagParam(c);
  const me = await mutatingCaller(c);
  await disbandClan(c.env.DB, me.id, tag);
  return noContent();
};

const members: Handler = async (c) => {
  const tag = tagParam(c);
  const me = await caller(c);
  const sp = c.url.searchParams;
  return json(
    await listMembers(c.env.DB, me.id, tag, {
      ...paging(c.url),
      sort: sp.get("sort") ?? undefined,
      order: sp.get("order") ?? undefined,
      search: sp.get("search") ?? undefined,
    }),
  );
};

const join: Handler = async (c) => {
  const tag = tagParam(c);
  const me = await mutatingCaller(c);
  return json(await joinClan(c.env.DB, me.id, tag));
};

const leave: Handler = async (c) => {
  const tag = tagParam(c);
  const me = await mutatingCaller(c);
  await leaveClan(c.env.DB, me.id, tag);
  return ok();
};

const withdraw: Handler = async (c) => {
  const tag = tagParam(c);
  const me = await mutatingCaller(c);
  await withdrawRequest(c.env.DB, me.id, tag);
  return ok();
};

type TargetAction = (
  db: D1Database,
  callerId: string,
  tag: string,
  targetId: string,
  reason: string | null,
) => Promise<unknown>;

/** POST /clans/:tag/<action> with `{targetPublicId, reason?}`. */
function targetAction(action: TargetAction): Handler {
  return async (c) => {
    const tag = tagParam(c);
    const me = await mutatingCaller(c);
    const body = await readJson(c.req, TargetBody);
    const target = await loadTarget(c.env.DB, body.targetPublicId);
    await action(
      c.env.DB,
      me.id,
      tag,
      target.id,
      normalizeBanReason(body.reason),
    );
    return ok();
  };
}

/** Actions that take no reason (and no other extra argument). */
const plain =
  (
    fn: (
      db: D1Database,
      callerId: string,
      tag: string,
      targetId: string,
    ) => Promise<void>,
  ): TargetAction =>
  (db, callerId, tag, targetId) =>
    fn(db, callerId, tag, targetId);

const ban: TargetAction = (db, callerId, tag, targetId, reason) =>
  banPlayer(db, callerId, tag, targetId, reason);

const requests: Handler = async (c) => {
  const tag = tagParam(c);
  const me = await caller(c);
  return json(await listRequests(c.env.DB, me.id, tag, paging(c.url)));
};

const bans: Handler = async (c) => {
  const tag = tagParam(c);
  const me = await caller(c);
  return json(await listBans(c.env.DB, me.id, tag, paging(c.url)));
};

const games: Handler = async (c) => {
  const tag = tagParam(c);
  const me = await caller(c);
  const sp = c.url.searchParams;
  const f = sp.get("filter");
  let filter: ClanGameFilter | undefined;
  if (f) {
    const parsed = ClanGameFilterSchema.safeParse(f);
    if (!parsed.success) throw clanError("bad_cursor");
    filter = parsed.data;
  }
  return json(
    await listClanGames(c.env.DB, me.id, tag, {
      filter,
      cursor: sp.get("cursor") ?? undefined,
    }),
  );
};

export function register(r: Router): void {
  r.post("/papi/clans", create);
  r.get("/papi/clans", browse);
  r.get("/papi/reserved_clan_tags", reservedTags);
  r.get("/papi/public/clan/:tag/exists", exists);

  r.get("/papi/clans/:tag", detail);
  r.patch("/papi/clans/:tag", patch);
  r.delete("/papi/clans/:tag", disband);

  r.get("/papi/clans/:tag/members", members);
  r.post("/papi/clans/:tag/join", join);
  r.post("/papi/clans/:tag/leave", leave);
  r.post("/papi/clans/:tag/kick", targetAction(plain(kickMember)));
  r.post("/papi/clans/:tag/promote", targetAction(plain(promoteMember)));
  r.post("/papi/clans/:tag/demote", targetAction(plain(demoteMember)));
  r.post("/papi/clans/:tag/transfer", targetAction(plain(transferLeadership)));
  r.post("/papi/clans/:tag/ban", targetAction(ban));
  r.post("/papi/clans/:tag/unban", targetAction(plain(unbanPlayer)));

  r.get("/papi/clans/:tag/requests", requests);
  r.post(
    "/papi/clans/:tag/requests/approve",
    targetAction(plain(approveRequest)),
  );
  r.post("/papi/clans/:tag/requests/deny", targetAction(plain(denyRequest)));
  r.post("/papi/clans/:tag/requests/withdraw", withdraw);

  r.get("/papi/clans/:tag/bans", bans);
  r.get("/papi/clans/:tag/games", games);
}
