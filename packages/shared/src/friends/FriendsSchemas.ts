// The friends contract (round 2): D1-backed friendships and requests on the
// edge (edge/src/routes/friends.ts, edge/src/core/friends.ts), live presence
// and friend events pushed through each account's UserInbox Durable Object
// (edge/src/party/UserInbox.ts), and the shapes the client reads
// (src/client/friends/*). Pure: zod only.
//
// HTTP (all under /papi, Authorization: Bearer <access JWT>, JSON):
//   GET    /friends/overview                   -> FriendsOverviewResponse
//   POST   /friends/requests                   AddFriendBody -> AddFriendResponse
//   POST   /friends/requests/:publicId         -> SendFriendRequestResponse (ApiSchemas; legacy FriendsApi)
//   POST   /friends/requests/:publicId/accept  -> { ok: true, friend: FriendView }
//   DELETE /friends/requests/:publicId         -> 204 (decline incoming OR withdraw outgoing)
//   DELETE /friends/:publicId                  -> 204 (unfriend)
//   POST   /friends/blocks/:publicId           -> 204 (block: unfriends, drops requests both ways;
//                                                 their requests and party invites stop reaching you)
//   DELETE /friends/blocks/:publicId           -> 204 (unblock; adding them as a friend unblocks too)
//   GET    /friends?page=&limit=               -> FriendsListResponse (ApiSchemas; legacy FriendsApi)
//   GET    /friends/requests                   -> FriendRequestsResponse (ApiSchemas; legacy FriendsApi)
// Errors: { code: FriendErrorCode } with the status in FRIEND_ERROR_STATUS.
//
// Presence: "online" = a signed-in tab on the menu, "in_game" = every open
// tab is in a game, "offline" = no inbox socket. The inbox is the authority;
// it mirrors the status into D1 (`presence`) so the overview can read it in
// one query, and pushes a PresenceUpdate to the inboxes of friends that are
// themselves online (never to offline ones).

import { z } from "zod";

/** Accepted friends per account. */
export const FRIENDS_MAX = 200;
/** Pending outgoing requests per account. */
export const FRIEND_OUTGOING_MAX = 50;
/** New friend requests an account may send per FRIEND_REQUEST_WINDOW_MS. */
export const FRIEND_REQUESTS_PER_WINDOW = 30;
export const FRIEND_REQUEST_WINDOW_MS = 3_600_000;
/**
 * Requests to ONE account per FRIEND_PAIR_WINDOW_MS, withdrawn ones included
 * (a request is counted when sent, not while pending).
 */
export const FRIEND_PAIR_REQUESTS_PER_WINDOW = 3;
export const FRIEND_PAIR_WINDOW_MS = 86_400_000;
/** After a decline, the sender may not ask that account again for this long. */
export const FRIEND_DECLINE_COOLDOWN_MS = 7 * 86_400_000;
/** A D1 presence row older than this reads as offline (lost close events). */
export const PRESENCE_TTL_MS = 3 * 3_600_000;
/** The inbox re-stamps the D1 presence row when it is older than this. */
export const PRESENCE_RESTAMP_MS = 3_600_000;
/** The client re-sends its status this often while connected (keeps the row fresh). */
export const PRESENCE_HEARTBEAT_MS = 50 * 60_000;
/** Clients show a friend as offline only after this long without coming back (reload flap). */
export const PRESENCE_OFFLINE_DEBOUNCE_MS = 8_000;

export const PresenceStatusSchema = z.enum(["online", "in_game", "offline"]);
export type PresenceStatus = z.infer<typeof PresenceStatusSchema>;

/** What one tab tells its inbox: on the menu, or in a game. */
export const ClientActivitySchema = z.enum(["menu", "game"]);
export type ClientActivity = z.infer<typeof ClientActivitySchema>;

const PublicId = z.string().min(1).max(32);
const Username = z.string().max(40);

/** One accepted friend. `since` and `presenceAt` are ms epoch. */
export const FriendViewSchema = z.object({
  publicId: PublicId,
  username: Username,
  presence: PresenceStatusSchema,
  /** When the presence last changed; null when offline and unknown. */
  presenceAt: z.number().nullable(),
  /** When the friendship was made. */
  since: z.number(),
});
export type FriendView = z.infer<typeof FriendViewSchema>;

/** A pending request, from the viewer's side (incoming: they asked you). */
export const FriendRequestViewSchema = z.object({
  publicId: PublicId,
  username: Username,
  at: z.number(),
});
export type FriendRequestView = z.infer<typeof FriendRequestViewSchema>;

/**
 * Everything the Friends panel needs in one request. `friends` is sorted by
 * sortFriends (online, then in game, then offline; by name inside each).
 */
export const FriendsOverviewResponseSchema = z.object({
  friends: z.array(FriendViewSchema),
  incoming: z.array(FriendRequestViewSchema),
  outgoing: z.array(FriendRequestViewSchema),
});
export type FriendsOverviewResponse = z.infer<
  typeof FriendsOverviewResponseSchema
>;

/** Add a friend by name (case-insensitive) or, after "ambiguous", by publicId. */
export const AddFriendBodySchema = z
  .object({
    username: z.string().trim().min(1).max(40).optional(),
    publicId: PublicId.optional(),
  })
  .refine((b) => b.username !== undefined || b.publicId !== undefined, {
    message: "username or publicId required",
  });
export type AddFriendBody = z.infer<typeof AddFriendBodySchema>;

export const FriendCandidateSchema = z.object({
  publicId: PublicId,
  username: Username,
  /** The candidate's first clan tag, to tell same-named players apart. */
  clanTag: z.string().nullable(),
});
export type FriendCandidate = z.infer<typeof FriendCandidateSchema>;

export const AddFriendResponseSchema = z.discriminatedUnion("status", [
  /** A request is now pending (or already was, from you). */
  z.object({ status: z.literal("requested"), to: FriendRequestViewSchema }),
  /** They had already asked you: you are friends now. */
  z.object({ status: z.literal("accepted"), friend: FriendViewSchema }),
  /** Several accounts have that name: pick one and POST again with publicId. */
  z.object({
    status: z.literal("ambiguous"),
    candidates: z.array(FriendCandidateSchema).max(5),
  }),
]);
export type AddFriendResponse = z.infer<typeof AddFriendResponseSchema>;

export const AcceptFriendResponseSchema = z.object({
  ok: z.literal(true),
  friend: FriendViewSchema,
});
export type AcceptFriendResponse = z.infer<typeof AcceptFriendResponseSchema>;

export const FriendErrorCodeSchema = z.enum([
  "not_found",
  "self",
  "already_friends",
  "already_requested",
  "friend_limit",
  "request_limit",
  "rate_limited",
  "bad_request",
]);
export type FriendErrorCode = z.infer<typeof FriendErrorCodeSchema>;

export const FRIEND_ERROR_STATUS: Record<FriendErrorCode, number> = {
  not_found: 404,
  self: 400,
  already_friends: 409,
  already_requested: 409,
  friend_limit: 409,
  request_limit: 429,
  rate_limited: 429,
  bad_request: 400,
};

export const FriendErrorResponseSchema = z.object({
  code: FriendErrorCodeSchema,
});

/** A friend's presence changed (UserInbox -> friends' inboxes -> their tabs). */
export const PresenceUpdateSchema = z.object({
  publicId: PublicId,
  status: PresenceStatusSchema,
  at: z.number(),
});
export type PresenceUpdate = z.infer<typeof PresenceUpdateSchema>;

/**
 * A change to the receiver's friends, pushed by the friends routes to the
 * OTHER account's inbox (the actor gets the HTTP response instead):
 *   request          someone asked you
 *   accepted         someone accepted your request (or auto-accepted: you are friends)
 *   request_removed  a pending request between you was declined or withdrawn
 *   removed          someone unfriended you
 */
export const FriendEventSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("request"), from: FriendRequestViewSchema }),
  z.object({ kind: z.literal("accepted"), friend: FriendViewSchema }),
  z.object({ kind: z.literal("request_removed"), publicId: PublicId }),
  z.object({ kind: z.literal("removed"), publicId: PublicId }),
]);
export type FriendEvent = z.infer<typeof FriendEventSchema>;

const PRESENCE_ORDER: Record<PresenceStatus, number> = {
  online: 0,
  in_game: 1,
  offline: 2,
};

/** Online first, then in game, then offline; by name (case-insensitive) inside each. */
export function sortFriends<
  T extends Pick<FriendView, "presence" | "username">,
>(friends: readonly T[]): T[] {
  return [...friends].sort(
    (a, b) =>
      PRESENCE_ORDER[a.presence] - PRESENCE_ORDER[b.presence] ||
      a.username.localeCompare(b.username, undefined, { sensitivity: "base" }),
  );
}

/** A presence row's effective status at `now` (stale rows read offline). */
export function effectivePresence(
  status: PresenceStatus | null | undefined,
  at: number | null | undefined,
  now: number,
): PresenceStatus {
  if (
    status === null ||
    status === undefined ||
    at === null ||
    at === undefined
  )
    return "offline";
  if (at < now - PRESENCE_TTL_MS) return "offline";
  return status;
}
