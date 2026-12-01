// Friends routes (round 2; contract in packages/shared/src/friends/
// FriendsSchemas.ts, logic in core/friends.ts). Ownership: core/contracts.ts.
//
//   GET    /papi/friends/overview                   FriendsOverviewResponse
//   POST   /papi/friends/requests                   AddFriendBody -> AddFriendResponse
//   POST   /papi/friends/requests/:publicId         legacy SendFriendRequestResponse
//   POST   /papi/friends/requests/:publicId/accept  AcceptFriendResponse
//   DELETE /papi/friends/requests/:publicId         204 (decline or withdraw)
//   DELETE /papi/friends/:publicId                  204 (unfriend)
//   POST   /papi/friends/blocks/:publicId           204 (block)
//   DELETE /papi/friends/blocks/:publicId           204 (unblock)
//   GET    /papi/friends?page=&limit=               legacy FriendsListResponse
//   GET    /papi/friends/requests                   legacy FriendRequestsResponse
//
// Every route needs an account JWT; every mutation takes a mutation token
// (takeMutation). The other account hears about a change through its
// UserInbox, and only when its presence row is fresh (one RPC, after the
// response, in waitUntil); an offline account costs nothing.

import {
  type AcceptFriendResponse,
  AddFriendBodySchema,
  type AddFriendResponse,
  FRIEND_ERROR_STATUS,
  type FriendErrorCode,
} from "@openfront/shared/friends/FriendsSchemas";
import { PublicIdSchema } from "@openfront/shared/party/PartySchemas";
import { userInboxStub } from "../core/contracts";
import {
  acceptFriend,
  blockUser,
  findByName,
  findByPublicId,
  FriendError,
  type FriendPush,
  type FriendTarget,
  friendsOverview,
  legacyFriendRequests,
  legacyFriendsPage,
  publicIdOf,
  removeFriend,
  removeRequest,
  requestFriend,
  unblockUser,
} from "../core/friends";
import { edgeLog } from "../game/runtime";
import {
  HttpError,
  json,
  noContent,
  readJson,
  type RequestContext,
  requireUser,
  type Router,
  takeMutation,
} from "../http";

const log = edgeLog({ comp: "friends" });

/** Legacy list paging. */
const LEGACY_PAGE_MAX_LIMIT = 100;

function fail(code: FriendErrorCode): HttpError {
  return new HttpError(FRIEND_ERROR_STATUS[code], code);
}

/** Runs a friends action, turning FriendError into its HttpError. */
async function guarded<T>(f: () => Promise<T>): Promise<T> {
  try {
    return await f();
  } catch (e) {
    if (e instanceof FriendError) throw fail(e.code);
    throw e;
  }
}

function pathPublicId(c: RequestContext): string {
  const id = c.params.publicId ?? "";
  if (!PublicIdSchema.safeParse(id).success) throw fail("not_found");
  return id;
}

/** Pushes the event to the other account's inbox when it is online. */
function push(c: RequestContext, p: FriendPush): void {
  if (!p.online) return;
  c.ctx.waitUntil(
    userInboxStub(c.env, p.publicId)
      .friendEvent(p.event)
      .catch((e: unknown) => log.warn(`friend push failed: ${e}`)),
  );
}

/** The caller's userId after auth and a mutation token. */
async function mutator(c: RequestContext): Promise<string> {
  const user = await requireUser(c);
  await takeMutation(c.env, user.userId);
  return user.userId;
}

async function target(
  c: RequestContext,
  publicId: string,
): Promise<FriendTarget> {
  const t = await findByPublicId(c.env.DB, publicId);
  if (t === null) throw fail("not_found");
  return t;
}

// --- Handlers -----------------------------------------------------------------------------

async function overview(c: RequestContext): Promise<Response> {
  const user = await requireUser(c);
  return json(await friendsOverview(c.env.DB, user.userId));
}

async function addFriend(c: RequestContext): Promise<Response> {
  const user = await requireUser(c);
  const body = await readJson(c.req, AddFriendBodySchema);
  await takeMutation(c.env, user.userId);
  const meId = user.userId;
  return guarded(async () => {
    let them: FriendTarget;
    if (body.publicId !== undefined) {
      them = await target(c, body.publicId);
    } else {
      const found = await findByName(c.env.DB, body.username ?? "");
      if (found === null) throw fail("not_found");
      if (found.kind === "ambiguous") {
        return json({
          status: "ambiguous",
          candidates: found.candidates,
        } satisfies AddFriendResponse);
      }
      them = found.target;
    }
    const res = await requestFriend(c.env.DB, meId, them);
    push(c, res.push);
    return json(
      (res.status === "accepted"
        ? { status: "accepted", friend: res.friend }
        : { status: "requested", to: res.to }) satisfies AddFriendResponse,
    );
  });
}

/** Legacy FriendsApi.sendFriendRequest: by publicId, `{status}` only. */
async function addFriendLegacy(c: RequestContext): Promise<Response> {
  const meId = await mutator(c);
  const publicId = pathPublicId(c);
  return guarded(async () => {
    const res = await requestFriend(c.env.DB, meId, await target(c, publicId));
    push(c, res.push);
    return json({ status: res.status });
  });
}

async function accept(c: RequestContext): Promise<Response> {
  const meId = await mutator(c);
  const publicId = pathPublicId(c);
  return guarded(async () => {
    const res = await acceptFriend(c.env.DB, meId, await target(c, publicId));
    push(c, res.push);
    return json({
      ok: true,
      friend: res.friend,
    } satisfies AcceptFriendResponse);
  });
}

async function deleteRequest(c: RequestContext): Promise<Response> {
  const meId = await mutator(c);
  const publicId = pathPublicId(c);
  return guarded(async () => {
    const me = await publicIdOf(c.env.DB, meId);
    if (me === null) throw fail("not_found");
    push(c, await removeRequest(c.env.DB, meId, me, publicId));
    return noContent();
  });
}

async function unfriend(c: RequestContext): Promise<Response> {
  const meId = await mutator(c);
  const publicId = pathPublicId(c);
  return guarded(async () => {
    const me = await publicIdOf(c.env.DB, meId);
    if (me === null) throw fail("not_found");
    push(c, await removeFriend(c.env.DB, meId, me, publicId));
    return noContent();
  });
}

async function block(c: RequestContext): Promise<Response> {
  const meId = await mutator(c);
  const publicId = pathPublicId(c);
  return guarded(async () => {
    const me = await publicIdOf(c.env.DB, meId);
    if (me === null) throw fail("not_found");
    const p = await blockUser(c.env.DB, meId, me, await target(c, publicId));
    if (p !== null) push(c, p);
    return noContent();
  });
}

async function unblock(c: RequestContext): Promise<Response> {
  const meId = await mutator(c);
  const publicId = pathPublicId(c);
  return guarded(async () => {
    await unblockUser(c.env.DB, meId, publicId);
    return noContent();
  });
}

async function legacyList(c: RequestContext): Promise<Response> {
  const user = await requireUser(c);
  const int = (v: string | null, d: number) => {
    const n = Number.parseInt(v ?? "", 10);
    return Number.isFinite(n) && n > 0 ? n : d;
  };
  const page = int(c.url.searchParams.get("page"), 1);
  const limit = Math.min(
    LEGACY_PAGE_MAX_LIMIT,
    int(c.url.searchParams.get("limit"), 20),
  );
  return json(await legacyFriendsPage(c.env.DB, user.userId, page, limit));
}

async function legacyRequests(c: RequestContext): Promise<Response> {
  const user = await requireUser(c);
  return json(await legacyFriendRequests(c.env.DB, user.userId));
}

export function register(r: Router): void {
  // Fixed paths before the :publicId ones.
  r.get("/papi/friends", legacyList);
  r.get("/papi/friends/overview", overview);
  r.get("/papi/friends/requests", legacyRequests);
  r.post("/papi/friends/requests", addFriend);
  r.post("/papi/friends/requests/:publicId/accept", accept);
  r.post("/papi/friends/blocks/:publicId", block);
  r.delete("/papi/friends/blocks/:publicId", unblock);
  r.post("/papi/friends/requests/:publicId", addFriendLegacy);
  r.delete("/papi/friends/requests/:publicId", deleteRequest);
  r.delete("/papi/friends/:publicId", unfriend);
}
