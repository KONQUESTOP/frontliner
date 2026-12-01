import type { PartyMember } from "@openfront/shared/party/PartySchemas";

// The client's view of the party, fed by PartyClient.ts and read by the party
// screen, the mode selector's gating, the matchmaking modal and the backdrop.
// A party of 1 (no party) is null: there is no socket and every screen
// behaves exactly as it does solo.
//
// Changes go out as a document `party-changed` CustomEvent whose detail is
// the new view (or null).

export const PARTY_CHANGED_EVENT = "party-changed";

export interface PartyView {
  partyId: string;
  /** In join order; the leader is the one with `leader: true`. */
  members: PartyMember[];
  /** The local player's publicId. */
  you: string;
  isLeader: boolean;
  size: number;
}

/**
 * The connection behind the view: `idle` with no party, `connecting` until
 * the first state frame, `open` while live, `reconnecting` after a drop (the
 * last view is kept meanwhile).
 */
export type PartyStatus = "idle" | "connecting" | "open" | "reconnecting";

let view: PartyView | null = null;
let status: PartyStatus = "idle";

/** The current party, or null when the player is solo. */
export function partyState(): PartyView | null {
  return view;
}

/** Members in the party; 1 when solo. */
export function partySize(): number {
  return view?.size ?? 1;
}

export function partyStatus(): PartyStatus {
  return status;
}

/** The local member's row, when in a party. */
export function partySelf(): PartyMember | null {
  if (view === null) return null;
  return view.members.find((m) => m.publicId === view?.you) ?? null;
}

function emit(): void {
  if (typeof document === "undefined") return;
  document.dispatchEvent(
    new CustomEvent<PartyView | null>(PARTY_CHANGED_EVENT, { detail: view }),
  );
}

/** Builds the view from a `state` frame. */
export function toPartyView(
  partyId: string,
  you: string,
  members: PartyMember[],
): PartyView {
  const self = members.find((m) => m.publicId === you);
  return {
    partyId,
    members,
    you,
    isLeader: self?.leader ?? false,
    size: members.length,
  };
}

/** PartyClient only. */
export function setPartyState(next: PartyView | null, s?: PartyStatus): void {
  view = next;
  if (s !== undefined) status = s;
  else if (next === null) status = "idle";
  emit();
}

/** PartyClient only. */
export function setPartyStatus(s: PartyStatus): void {
  if (s === status) return;
  status = s;
  emit();
}
