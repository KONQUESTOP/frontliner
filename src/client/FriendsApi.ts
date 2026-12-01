import {
  type FriendEntry,
  type FriendRequestsResponse,
  FriendRequestsResponseSchema,
  type FriendsListResponse,
  FriendsListResponseSchema,
  type SendFriendRequestResponse,
  SendFriendRequestResponseSchema,
} from "@openfront/shared/ApiSchemas";
import {
  type AcceptFriendResponse,
  AcceptFriendResponseSchema,
  type AddFriendBody,
  type AddFriendResponse,
  AddFriendResponseSchema,
  type FriendErrorCode,
  FriendErrorResponseSchema,
  type FriendsOverviewResponse,
  FriendsOverviewResponseSchema,
} from "@openfront/shared/friends/FriendsSchemas";
import { getApiBase } from "./Api";
import { getAuthHeader } from "./Auth";
import { isFrontlinerApi } from "./FrontlinerFlag";

export const FRIEND_REQUESTS_UPDATED_EVENT = "friend-requests-updated";

/** Friend requests plus their place in {@link nextFriendRequestsSeq}'s order. */
export type FriendRequestsSnapshot = FriendRequestsResponse & { seq: number };

let friendRequestsSeq = 0;

/**
 * Snapshots are ordered by when their fetch started, or when a local edit
 * (accept, deny, withdraw) was made, not by when they were published: the
 * Friends tab and the nav poller fetch independently, so an older fetch can
 * resolve after a newer one. Take a seq before fetching and pass it to
 * {@link publishFriendRequests}; a local edit takes a fresh one as it publishes.
 */
export function nextFriendRequestsSeq(): number {
  return ++friendRequestsSeq;
}

/**
 * Keep every friend-request surface in the tab on the same server snapshot.
 * The account page and nav notification poller both fetch this resource, so
 * whichever one refreshes publishes the result for the other. Listeners keep
 * the highest seq they have seen, so publishing an older snapshot is harmless.
 */
export function publishFriendRequests(
  requests: FriendRequestsResponse,
  seq: number,
): void {
  document.dispatchEvent(
    new CustomEvent<FriendRequestsSnapshot>(FRIEND_REQUESTS_UPDATED_EVENT, {
      detail: { ...requests, seq },
    }),
  );
}

async function friendsFetch(
  path: string,
  options?: RequestInit,
): Promise<Response> {
  return fetch(`${getApiBase()}${path}`, {
    ...options,
    headers: {
      Accept: "application/json",
      ...options?.headers,
      Authorization: await getAuthHeader(),
    },
  });
}

export type FriendActionError =
  | "not_found"
  | "conflict"
  | "bad_request"
  | "request_failed";

export async function fetchFriendRequests(): Promise<
  FriendRequestsResponse | false
> {
  try {
    const res = await friendsFetch("/friends/requests");
    if (!res.ok) return false;
    const parsed = FriendRequestsResponseSchema.safeParse(await res.json());
    if (!parsed.success) {
      console.warn("fetchFriendRequests: zod failed", parsed.error);
      return false;
    }
    return parsed.data;
  } catch (err) {
    console.warn("fetchFriendRequests: request failed", err);
    return false;
  }
}

export async function fetchFriends(
  page: number,
  limit: number,
): Promise<FriendsListResponse | false> {
  try {
    const url = new URL(`${getApiBase()}/friends`);
    url.searchParams.set("page", String(page));
    url.searchParams.set("limit", String(limit));
    const res = await fetch(url.toString(), {
      headers: {
        Accept: "application/json",
        Authorization: await getAuthHeader(),
      },
    });
    if (!res.ok) return false;
    const parsed = FriendsListResponseSchema.safeParse(await res.json());
    if (!parsed.success) {
      console.warn("fetchFriends: zod failed", parsed.error);
      return false;
    }
    return parsed.data;
  } catch (err) {
    console.warn("fetchFriends: request failed", err);
    return false;
  }
}

export async function sendFriendRequest(
  publicId: string,
): Promise<SendFriendRequestResponse | FriendActionError> {
  try {
    const res = await friendsFetch(
      `/friends/requests/${encodeURIComponent(publicId)}`,
      { method: "POST" },
    );
    if (res.status === 404) return "not_found";
    if (res.status === 409) return "conflict";
    if (res.status === 400) return "bad_request";
    if (!res.ok) return "request_failed";
    const parsed = SendFriendRequestResponseSchema.safeParse(await res.json());
    if (!parsed.success) return "request_failed";
    return parsed.data;
  } catch (err) {
    console.warn("sendFriendRequest: request failed", err);
    return "request_failed";
  }
}

export async function acceptFriendRequest(
  publicId: string,
): Promise<true | FriendActionError> {
  try {
    const res = await friendsFetch(
      `/friends/requests/${encodeURIComponent(publicId)}/accept`,
      { method: "POST" },
    );
    if (res.status === 404) return "not_found";
    if (!res.ok) return "request_failed";
    return true;
  } catch (err) {
    console.warn("acceptFriendRequest: request failed", err);
    return "request_failed";
  }
}

export async function deleteFriendRequest(
  publicId: string,
): Promise<true | FriendActionError> {
  try {
    const res = await friendsFetch(
      `/friends/requests/${encodeURIComponent(publicId)}`,
      { method: "DELETE" },
    );
    if (res.status === 404) return "not_found";
    if (!res.ok) return "request_failed";
    return true;
  } catch (err) {
    console.warn("deleteFriendRequest: request failed", err);
    return "request_failed";
  }
}

/** Blocks a player: unfriends, drops requests, stops their requests and invites. */
export async function blockPlayer(
  publicId: string,
): Promise<true | FriendActionError> {
  try {
    const res = await friendsFetch(
      `/friends/blocks/${encodeURIComponent(publicId)}`,
      { method: "POST" },
    );
    if (res.status === 404) return "not_found";
    if (!res.ok) return "request_failed";
    return true;
  } catch (err) {
    console.warn("blockPlayer: request failed", err);
    return "request_failed";
  }
}

export async function removeFriend(
  publicId: string,
): Promise<true | FriendActionError> {
  try {
    const res = await friendsFetch(`/friends/${encodeURIComponent(publicId)}`, {
      method: "DELETE",
    });
    if (res.status === 404) return "not_found";
    if (!res.ok) return "request_failed";
    return true;
  } catch (err) {
    console.warn("removeFriend: request failed", err);
    return "request_failed";
  }
}

// ---- Round 2 (Frontliner edge): overview, add by name, accept -------------
// See packages/shared/src/friends/FriendsSchemas.ts for the routes. The
// legacy functions above stay for the OpenFront API and older callers.

/** An action's failure: the server's FriendErrorCode, or no usable answer. */
export interface FriendApiError {
  error: FriendErrorCode | "request_failed";
}

async function errorOf(res: Response): Promise<FriendApiError> {
  try {
    const parsed = FriendErrorResponseSchema.safeParse(await res.json());
    if (parsed.success) return { error: parsed.data.code };
  } catch {
    // Not JSON: fall through to the status.
  }
  if (res.status === 404) return { error: "not_found" };
  if (res.status === 429) return { error: "rate_limited" };
  if (res.status === 400) return { error: "bad_request" };
  return { error: "request_failed" };
}

function legacyToView(e: FriendEntry): {
  publicId: string;
  username: string;
  at: number;
} {
  const at = Date.parse(e.createdAt);
  return {
    publicId: e.publicId,
    username: e.username ?? e.publicId,
    at: Number.isFinite(at) ? at : 0,
  };
}

/**
 * Everything the Friends panel shows, in one request. Off the Frontliner
 * edge (no /friends/overview) it is assembled from the legacy list and
 * requests, with every friend offline.
 */
export async function fetchFriendsOverview(): Promise<
  FriendsOverviewResponse | false
> {
  if (!isFrontlinerApi()) {
    const [list, requests] = await Promise.all([
      fetchFriends(1, 100),
      fetchFriendRequests(),
    ]);
    if (list === false || requests === false) return false;
    return {
      friends: list.results.map((e) => {
        const v = legacyToView(e);
        return {
          publicId: v.publicId,
          username: v.username,
          presence: "offline" as const,
          presenceAt: null,
          since: v.at,
        };
      }),
      incoming: requests.incoming.map(legacyToView),
      outgoing: requests.outgoing.map(legacyToView),
    };
  }
  try {
    const res = await friendsFetch("/friends/overview");
    if (!res.ok) return false;
    const parsed = FriendsOverviewResponseSchema.safeParse(await res.json());
    if (!parsed.success) {
      console.warn("fetchFriendsOverview: zod failed", parsed.error);
      return false;
    }
    return parsed.data;
  } catch (err) {
    console.warn("fetchFriendsOverview: request failed", err);
    return false;
  }
}

/** Add by username (case-insensitive) or by publicId (after "ambiguous"). */
export async function addFriend(
  body: AddFriendBody,
): Promise<AddFriendResponse | FriendApiError> {
  if (!isFrontlinerApi()) {
    // The OpenFront API resolves a name or an id on the legacy route.
    const target = body.publicId ?? body.username ?? "";
    const r = await sendFriendRequest(target);
    if (typeof r === "string") {
      return {
        error:
          r === "conflict"
            ? "already_requested"
            : r === "request_failed"
              ? "request_failed"
              : r,
      };
    }
    const now = Date.now();
    return r.status === "accepted"
      ? {
          status: "accepted",
          friend: {
            publicId: target,
            username: body.username ?? target,
            presence: "offline",
            presenceAt: null,
            since: now,
          },
        }
      : {
          status: "requested",
          to: { publicId: target, username: body.username ?? target, at: now },
        };
  }
  try {
    const res = await friendsFetch("/friends/requests", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) return await errorOf(res);
    const parsed = AddFriendResponseSchema.safeParse(await res.json());
    if (!parsed.success) {
      console.warn("addFriend: zod failed", parsed.error);
      return { error: "request_failed" };
    }
    return parsed.data;
  } catch (err) {
    console.warn("addFriend: request failed", err);
    return { error: "request_failed" };
  }
}

/** Accepts an incoming request; answers the new friend's row. */
export async function acceptFriend(
  publicId: string,
): Promise<AcceptFriendResponse | FriendApiError> {
  try {
    const res = await friendsFetch(
      `/friends/requests/${encodeURIComponent(publicId)}/accept`,
      { method: "POST" },
    );
    if (!res.ok) return await errorOf(res);
    if (!isFrontlinerApi()) {
      return {
        ok: true,
        friend: {
          publicId,
          username: publicId,
          presence: "offline",
          presenceAt: null,
          since: Date.now(),
        },
      };
    }
    const parsed = AcceptFriendResponseSchema.safeParse(await res.json());
    if (!parsed.success) {
      console.warn("acceptFriend: zod failed", parsed.error);
      return { error: "request_failed" };
    }
    return parsed.data;
  } catch (err) {
    console.warn("acceptFriend: request failed", err);
    return { error: "request_failed" };
  }
}
