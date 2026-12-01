// The party contract: the JSON frames between the client and the PartyRoom /
// UserInbox Durable Objects, plus the shared constants. Parties are never
// sent in the game join message (its zbin presence header is full); the game
// server learns about them from the PartyRoom over RPC (PartyContract.ts).
//
// Round 2: a member's chosen `land` (PARTY_LAND_IDS), invite delivery that
// holds invites for players in a game or offline (InviteDelivery), and the
// inbox frames for friends and presence (../friends/FriendsSchemas.ts).

import { z } from "zod";
import {
  ClientActivitySchema,
  FriendEventSchema,
  PresenceUpdateSchema,
} from "../friends/FriendsSchemas";

export const PARTY_MAX_SIZE = 4;
export const PARTY_OFFLINE_GRACE_MS = 180_000; // offline member pruned lazily after this
export const PARTY_RESERVATION_MS = 30_000; // GameServer seat hold after registerParty
export const PARTY_JOIN_MIN_LEAD_MS = 5_000; // refuse registerParty if lobby starts sooner
export const PARTY_QUEUE_TTL_MS = 600_000; // Matchmaking party registration lifetime
export const PARTY_SLOT_COLORS = [
  "#60a5fa",
  "#f87171",
  "#34d399",
  "#fbbf24",
] as const;
// TERRITORY_SHAPES ids: each slot's default land when the member chose none.
export const PARTY_SLOT_SHAPES = [
  "north_island",
  "iceland",
  "madagascar",
  "great_britain",
] as const;

/**
 * Every piece of land a player may stand on: the TERRITORY_SHAPES ids
 * (src/client/inventory/TerritoryShapes.ts; edge/test/node/partyLand.test.ts
 * keeps the two lists equal). A member's `land` is one of these, or null for
 * their slot's default (PARTY_SLOT_SHAPES[slot]).
 */
export const PARTY_LAND_IDS = [
  "north_island",
  "iceland",
  "australia",
  "madagascar",
  "hawaii",
  "great_britain",
] as const;
export type PartyLandId = (typeof PARTY_LAND_IDS)[number];
export const PartyLandSchema = z.string().max(32);

/** The server's check: a known land id, else null (slot default). */
export function partyLandOrNull(
  raw: string | null | undefined,
): PartyLandId | null {
  return (PARTY_LAND_IDS as readonly string[]).includes(raw ?? "")
    ? (raw as PartyLandId)
    : null;
}

/** A party invite to someone in a game or offline waits this long in their inbox. */
export const INVITE_HOLD_MS = 600_000;
/** At most this many held invites per inbox (newest kept; one per sender). */
export const MAX_HELD_INVITES = 5;

export const PartyIdSchema = z.string().regex(/^[A-Za-z0-9]{16}$/);
export const PublicIdSchema = z.string().regex(/^[A-Za-z0-9]{6,16}$/);

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const PARTY_ID_LENGTH = 16;

/** 16 base62 chars from crypto.getRandomValues (client-side generator). */
export function newPartyId(): string {
  let out = "";
  const buf = new Uint8Array(32);
  while (out.length < PARTY_ID_LENGTH) {
    crypto.getRandomValues(buf);
    for (const b of buf) {
      // Rejection sampling: 248 = 4 * 62, so every char is equally likely.
      if (b >= 248) continue;
      out += BASE62[b % 62];
      if (out.length === PARTY_ID_LENGTH) break;
    }
  }
  return out;
}

export const PartyMemberSchema = z.object({
  publicId: z.string(),
  username: z.string(),
  skin: z.string().nullable(), // bare skin id, no "skin:" prefix
  /** Chosen land (PARTY_LAND_IDS), or null/absent for the slot default. */
  land: z.string().nullable().optional(),
  ready: z.boolean(),
  online: z.boolean(),
  leader: z.boolean(),
});
export type PartyMember = z.infer<typeof PartyMemberSchema>;

export const PartyTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("lobby"), gameID: z.string().min(1).max(64) }),
  z.object({ kind: z.literal("ranked2v2") }),
]);
export type PartyTarget = z.infer<typeof PartyTargetSchema>;

export const PartyErrorCodeSchema = z.enum([
  "not_leader",
  "not_ready",
  "member_offline",
  "lobby_not_found",
  "lobby_started",
  "lobby_starting",
  "lobby_full",
  "team_too_small",
  "not_team_game",
  "not_public",
  "ranked_size",
  "not_verified",
  "rate_limited",
  "budget",
  "generic",
]);
export type PartyErrorCode = z.infer<typeof PartyErrorCodeSchema>;

// client -> PartyRoom (JSON text frames; first frame MUST be hello)
export const PartyClientFrameSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("hello"),
    jwt: z.string().min(1).max(4096),
    intent: z.enum(["create", "join"]),
    username: z.string().max(40),
    skin: z.string().max(64).nullable(),
    land: PartyLandSchema.nullable().optional(),
    gitCommit: z.string().max(64).optional(),
  }),
  z.object({
    type: z.literal("profile"),
    username: z.string().max(40).optional(),
    skin: z.string().max(64).nullable().optional(),
    land: PartyLandSchema.nullable().optional(),
  }),
  z.object({ type: z.literal("ready"), ready: z.boolean() }),
  z.object({
    type: z.literal("invite"),
    username: z.string().min(1).max(40).optional(),
    publicId: PublicIdSchema.optional(),
  }),
  z.object({ type: z.literal("kick"), publicId: PublicIdSchema }),
  z.object({ type: z.literal("promote"), publicId: PublicIdSchema }),
  z.object({ type: z.literal("leave") }),
  z.object({ type: z.literal("go"), target: PartyTargetSchema }),
  z.object({ type: z.literal("cancel") }),
]);
export type PartyClientFrame = z.infer<typeof PartyClientFrameSchema>;

export const PartyInviteReasonSchema = z.enum([
  "not_found",
  "ambiguous",
  "offline",
  "full",
  "self",
  "already_member",
  "rate_limited",
]);
export type PartyInviteReason = z.infer<typeof PartyInviteReasonSchema>;

/**
 * What became of an invite that went out (inviteResult ok:true): shown at
 * once, or held in the target's inbox (INVITE_HOLD_MS) until they are back on
 * the menu. Since round 2 an offline target is held too, never refused, so
 * the "offline" reason is no longer sent (kept for old clients).
 */
export const InviteDeliverySchema = z.enum([
  "sent",
  "held_in_game",
  "held_offline",
]);
export type InviteDelivery = z.infer<typeof InviteDeliverySchema>;

// PartyRoom -> client
export const PartyServerFrameSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("state"),
    partyId: PartyIdSchema,
    you: z.string(),
    members: z.array(PartyMemberSchema),
  }),
  z.object({
    type: z.literal("go"),
    goId: z.string(),
    target: PartyTargetSchema,
  }),
  z.object({ type: z.literal("cancel"), by: z.string() }),
  z.object({
    type: z.literal("inviteResult"),
    ok: z.boolean(),
    username: z.string().optional(),
    reason: PartyInviteReasonSchema.optional(),
    delivery: InviteDeliverySchema.optional(),
    candidates: z
      .array(z.object({ publicId: z.string(), username: z.string() }))
      .optional(),
  }),
  z.object({ type: z.literal("error"), code: PartyErrorCodeSchema }),
]);
export type PartyServerFrame = z.infer<typeof PartyServerFrameSchema>;

// UserInbox
//
// client -> inbox. The first frame is `hello` (with the tab's activity since
// round 2); `status` reports every later menu <-> game switch, and is re-sent
// every PRESENCE_HEARTBEAT_MS. InboxClientFrameSchema stays the hello alone
// (its existing importers read `.jwt`); parse with InboxClientMessageSchema.
export const InboxClientFrameSchema = z.object({
  type: z.literal("hello"),
  jwt: z.string().min(1).max(4096),
  status: ClientActivitySchema.optional(),
});
export type InboxClientFrame = z.infer<typeof InboxClientFrameSchema>;

export const InboxStatusFrameSchema = z.object({
  type: z.literal("status"),
  status: ClientActivitySchema,
});
export type InboxStatusFrame = z.infer<typeof InboxStatusFrameSchema>;

export const InboxClientMessageSchema = z.discriminatedUnion("type", [
  InboxClientFrameSchema,
  InboxStatusFrameSchema,
]);
export type InboxClientMessage = z.infer<typeof InboxClientMessageSchema>;

export const PartyInviteSchema = z.object({
  partyId: PartyIdSchema,
  fromName: z.string(),
  fromPublicId: z.string(),
  at: z.number(),
});
export type PartyInvite = z.infer<typeof PartyInviteSchema>;

// inbox -> client
//   invite    a party invite; `held` when it waited while you were in a game / offline
//   friend    a friend event (FriendsSchemas.FriendEvent)
//   presence  a friend's presence changed
export const InboxServerFrameSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("invite"),
    invite: PartyInviteSchema,
    held: z.enum(["in_game", "offline"]).optional(),
  }),
  z.object({ type: z.literal("friend"), event: FriendEventSchema }),
  z.object({ type: z.literal("presence"), update: PresenceUpdateSchema }),
]);
export type InboxServerFrame = z.infer<typeof InboxServerFrameSchema>;

export const PartyCloseCode = {
  BadRequest: 4400,
  Unauthorized: 4401,
  Kicked: 4403,
  NotFound: 4404,
  Full: 4409,
  Replaced: 4410,
  VersionMismatch: 4426,
  RateLimited: 4429,
  Left: 4000,
} as const;

export const PARTY_PING = "ping";
export const PARTY_PONG = "pong";
export const PARTY_SESSION_KEY = "fl.partyId"; // sessionStorage key used by the client
