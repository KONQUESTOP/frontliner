// RPC types between the PartyRoom DO (edge, package B) and the game / queue
// DOs (package C).
//
//   GameRoom.registerParty(p: RegisterPartyParams): Promise<RegisterPartyResult>
//   Matchmaking.registerParty(p: RegisterQueuePartyParams): Promise<RegisterQueuePartyResult>
//   UserInbox.notify(invite: PartyInvite): Promise<boolean>   (inside B)

import type { PartyErrorCode } from "./PartySchemas";

export interface RegisterPartyParams {
  partyId: string;
  publicIds: string[];
}

export type RegisterPartyReason =
  | "not_found"
  | "not_public"
  | "started"
  | "starting"
  | "full"
  | "not_team_game"
  | "team_too_small";

export type RegisterPartyResult =
  | { ok: true }
  | { ok: false; reason: RegisterPartyReason };

export interface RegisterQueuePartyParams {
  partyId: string;
  publicIds: string[];
  mode: "2v2";
}

export type RegisterQueuePartyResult =
  | { ok: true }
  | { ok: false; reason: "size" | "mode" };

const REASON_TO_ERROR: Record<RegisterPartyReason, PartyErrorCode> = {
  not_found: "lobby_not_found",
  started: "lobby_started",
  starting: "lobby_starting",
  full: "lobby_full",
  team_too_small: "team_too_small",
  not_team_game: "not_team_game",
  not_public: "not_public",
};

/** Maps a GameRoom.registerParty refusal to the error frame sent to the leader. */
export function registerReasonToError(r: RegisterPartyReason): PartyErrorCode {
  return REASON_TO_ERROR[r] ?? "generic";
}
