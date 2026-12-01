// FROZEN round-2 client contract between the locker package (front-page
// scene: PlayPage.ts, PartyPanel.ts) and the friends-client package
// (src/client/friends/*, InboxClient.ts, PartyInviteToast.ts). Change it only
// as a coordinated change. Homepage-safe: no imports beyond types.
//
// Components (light DOM, defined by friends-client, MOUNTED by locker):
//
//   <friends-panel>     The Friends panel in the front-page scene. Reads
//                       everything from FriendsStore; no data props.
//     variant: "rail" | "sheet"   (attribute; default "rail")
//                       rail  = desktop, a HUD panel in the left column under
//                               the party strip (locker positions the host
//                               with the class `scene-friends`);
//                       sheet = phones, a collapsed "Friends · N online" bar
//                               that expands in place.
//     Signed out it renders a one-line sign-in prompt; it never throws.
//
//   <add-friend-chip>   One-click "Add friend" on a party member's tile.
//     .publicId: string (property)  the member's publicId
//     .username: string (property)  for the toast text
//     compact: boolean (attribute)  icon-only (phones / narrow tiles)
//                       Renders NOTHING for yourself, signed out, an existing
//                       friend, or before FriendsStore loaded; "Requested"
//                       (disabled) for a pending outgoing request; "Accept"
//                       for a pending incoming one.
//
// Imports: locker does `import "../friends/FriendsPanel";` and
// `import "../friends/AddFriendChip";` for the side effect (the element
// definitions) and never imports anything else from src/client/friends.
//
// Document events (CustomEvent on `document`), dispatched by InboxClient.ts:
//   INBOX_FRIEND_EVENT    detail FriendEvent       (FriendsSchemas.ts)
//   INBOX_PRESENCE_EVENT  detail PresenceUpdate
//   INBOX_CONNECTED_EVENT detail { publicId }      after each successful hello
//                         (FriendsStore refetches /friends/overview then)
//   party-invite          detail PartyInviteDetail (existing name; PARTY_INVITE_EVENT)
// and by FriendsStore.ts:
//   FRIENDS_CHANGED_EVENT detail FriendsSnapshot

import type {
  FriendRequestView,
  FriendView,
} from "@openfront/shared/friends/FriendsSchemas";
import type { PartyInvite } from "@openfront/shared/party/PartySchemas";

export const FRIENDS_PANEL_TAG = "friends-panel";
export const ADD_FRIEND_CHIP_TAG = "add-friend-chip";

export const INBOX_FRIEND_EVENT = "inbox-friend";
export const INBOX_PRESENCE_EVENT = "inbox-presence";
export const INBOX_CONNECTED_EVENT = "inbox-connected";
export const FRIENDS_CHANGED_EVENT = "friends-changed";

export type FriendsPanelVariant = "rail" | "sheet";

/** The `party-invite` event's detail since round 2 (`held` is new and optional). */
export interface PartyInviteDetail extends PartyInvite {
  held?: "in_game" | "offline";
}

/** What FriendsStore publishes; `loaded` is false until the first overview. */
export interface FriendsSnapshot {
  loaded: boolean;
  friends: FriendView[];
  incoming: FriendRequestView[];
  outgoing: FriendRequestView[];
}

/** The relation add-friend-chip renders from. */
export type FriendRelation =
  | "self"
  | "friend"
  | "outgoing"
  | "incoming"
  | "none"
  | "unknown";
