// The Node server's GameServerDeps: the archive upload to the API, the replay
// subprocess, the tribe fetch and the environment. Moved out of GameServer.ts
// so the game itself bundles without Node (the Cloudflare GameRoom passes its
// own deps); the Node behaviour is unchanged.

import { randomBytes } from "crypto";
import { archive, finalizeGameRecord } from "./Archive";
import { fetchCustomTribes } from "./CustomTribes";
import type { GameServerDeps } from "./GameServer";
import { noopGatekeeper } from "./GatekeeperTypes";
import { ServerEnv } from "./ServerEnv";
import { replayWinnerInChild, winnerReplayMetrics } from "./WinnerReplay";

// 16 URL-safe characters of CSPRNG output — 12 bytes is exactly 16 base64url
// characters, so there is no padding to strip and no truncation to reason
// about. Deliberately NOT a hash or any other function of the game id: the id
// is a private lobby's join secret, and anything derived from it hands a
// holder of the token a head start on the id.
export function mintGroupToken(): string {
  return randomBytes(12).toString("base64url");
}

export function defaultGameServerDeps(
  overrides: Partial<GameServerDeps> = {},
): GameServerDeps {
  return {
    archive: (record) => archive(finalizeGameRecord(record)),
    replayWinner: replayWinnerInChild,
    replayPending: () => winnerReplayMetrics.pending,
    fetchTribes: fetchCustomTribes,
    env: () => ServerEnv.env(),
    turnIntervalMs: () => ServerEnv.turnIntervalMs(),
    gatekeeper: noopGatekeeper,
    mintGroupToken,
    ...overrides,
  };
}
