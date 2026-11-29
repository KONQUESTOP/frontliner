// The parts of WinnerReplay.ts that hold no Node: the replayer's type, the
// lone-voter cap and the replay counters. GameServer imports these so it can
// be bundled where there is no child_process (the Cloudflare GameRoom, which
// injects a replayer that always fails). WinnerReplay.ts re-exports them.

import type { GameStartInfo, Turn } from "@openfront/engine-api/Schemas";
import type { ReplayedWinner } from "@openfront/engine/WinnerReplay";

export interface ReplayRequest {
  gameStart: GameStartInfo;
  turns: Turn[];
}

export type ReplayResponse =
  | { ok: true; result: ReplayedWinner }
  | { ok: false; error: string };

// Replays a game and resolves with the simulation's result, or null if the
// replay failed (crashed, threw, or timed out).
export type WinnerReplayer = (
  gameStart: GameStartInfo,
  turns: Turn[],
) => Promise<ReplayedWinner | null>;

// This worker's replays, as WorkerMetrics reports them.
export const winnerReplayMetrics = {
  // Replays waiting their turn or running.
  pending: 0,
  // Finished runs (failed ones included) and their total run time, queue
  // wait excluded.
  runs: 0,
  seconds: 0,
  // How replayed votes settled (disputed or decided by one IP, see
  // GameServer.settleWinner): the replay agreed with the vote, overturned
  // it, or failed and the vote stood; or a one-IP vote skipped the replay
  // because the queue was full (LONE_VOTER_REPLAY_CAP) and stood unconfirmed.
  outcomes: { agreed: 0, overturned: 0, failed: 0, skipped: 0 },
};

// A vote decided by one IP is common (the loser leaves without voting), so it
// queues a replay only while fewer than this many wait or run on the worker;
// past that it is archived unconfirmed. Disputed votes always queue.
export const LONE_VOTER_REPLAY_CAP = 3;
