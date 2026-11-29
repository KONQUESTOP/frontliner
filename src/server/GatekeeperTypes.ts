// Hooks for an optional security module (see src/server/README.md and
// Gatekeeper.ts, which loads it). Kept apart from the loader, which needs
// node:fs, so the game code that calls the hooks bundles without Node.

import type { Client } from "./Client";

export interface IntentObservation {
  client: Client;
  // The intent as received, stamped with the sender's clientID when it got
  // far enough to be stamped.
  intent: unknown;
  intentType: string | null;
  outcome: "accepted" | "rejected";
  // The turn the intent arrived during.
  turn: number;
  reasonCode?: string;
}

// One match's hooks. Calls arrive in game order.
export interface MatchGatekeeper {
  clientJoined(client: Client): void;
  intentObserved(observation: IntentObservation): void;
  // intents is the committed turn's list, in the order the archived record
  // stores it. Entries that came through intentObserved are the same objects
  // it received; the rest (the server's mark_disconnected, admin-bot intents)
  // were never observed.
  turnCommitted(
    turnNumber: number,
    intentCount: number,
    intents: readonly unknown[],
  ): void;
  // Called when the match ends, whether or not it started. GameServer.end()
  // can run more than once; guardGatekeeper passes on only the first call.
  matchEnded(totalTurns: number): void;
}

export interface Gatekeeper {
  matchOpened(match: { gameID: string }): MatchGatekeeper;
}

export const noopMatchGatekeeper: MatchGatekeeper = {
  clientJoined: () => undefined,
  intentObserved: () => undefined,
  turnCommitted: () => undefined,
  matchEnded: () => undefined,
};

export const noopGatekeeper: Gatekeeper = {
  matchOpened: () => noopMatchGatekeeper,
};
