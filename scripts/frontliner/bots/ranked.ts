// Ranked matchmaking for a bot, as the browser's matchmaking modal does it
// (src/client/Matchmaking.ts, edge/src/lobby/Matchmaking.ts): open
// /papi/matchmaking/join?mode=, send {type:"join", jwt} once, wait through
// queue-size frames for {type:"match-assignment", gameId}, then close the
// socket and join that game like any other (session.ts).
//
// The server closes a socket that waited too long with TryAgainLater (the
// client re-queues), and refuses an account that may not play ranked with
// NotTrusted (4103) or Unauthorized/Banned: those are not retried.

import { CloseCode } from "@openfront/shared/CloseCodes";
import WebSocket from "ws";
import { type Logger, rand, sleep } from "./common";
import { type BotIdentity, getToken } from "./identities";
import type { TargetInfo } from "./lobbies";

export type RankedMode = "1v1" | "2v2";
export const RANKED_MODES: readonly RankedMode[] = ["1v1", "2v2"];

export type QueueResult =
  | { status: "matched"; gameID: string; waitedS: number }
  | { status: "timeout" | "stopped" | "refused" | "error"; detail?: string };

/** No frame for this long = a dead socket (the server writes every <= 12 s). */
const SILENCE_MS = 30_000;

/** One socket's life in the queue. */
function queueOnce(
  id: BotIdentity,
  target: TargetInfo,
  mode: RankedMode,
  deadline: number,
  shouldStop: () => boolean,
  log: Logger,
): Promise<QueueResult & { retry?: boolean }> {
  return new Promise((resolve) => {
    const ws = new WebSocket(
      `${target.wsOrigin}/papi/matchmaking/join?mode=${mode}`,
      { headers: { Origin: target.httpOrigin } },
    );
    let settled = false;
    let lastFrame = Date.now();
    let lastCount = -1;
    const done = (r: QueueResult & { retry?: boolean }) => {
      if (settled) return;
      settled = true;
      clearInterval(tick);
      try {
        ws.close(1000);
      } catch {
        // already closed
      }
      resolve(r);
    };
    const tick = setInterval(() => {
      if (shouldStop()) done({ status: "stopped" });
      else if (Date.now() >= deadline) done({ status: "timeout" });
      else if (Date.now() - lastFrame > SILENCE_MS)
        done({ status: "error", detail: "queue socket silent", retry: true });
    }, 1000);
    ws.on("open", () => {
      lastFrame = Date.now();
      // The modal waits a moment before it queues, too.
      void sleep(rand(1000, 2500)).then(async () => {
        if (settled) return;
        try {
          const { token } = await getToken(id);
          ws.send(JSON.stringify({ type: "join", jwt: token }));
        } catch (e) {
          done({ status: "error", detail: `token: ${String(e)}` });
        }
      });
    });
    ws.on("message", (data) => {
      lastFrame = Date.now();
      let msg: { type?: string; gameId?: string; count?: number };
      try {
        msg = JSON.parse(String(data)) as typeof msg;
      } catch {
        return;
      }
      if (msg.type === "queue-size") {
        if (msg.count !== lastCount) {
          lastCount = msg.count ?? -1;
          log("info", "ranked queue", { mode, queued: msg.count });
        }
      } else if (msg.type === "match-assignment" && msg.gameId) {
        done({ status: "matched", gameID: msg.gameId, waitedS: 0 });
      }
    });
    ws.on("error", (e) => {
      log("warn", "ranked queue socket error", { err: e.message });
    });
    ws.on("close", (code, reasonBuf) => {
      const reason = reasonBuf.toString();
      if (
        code === CloseCode.NotTrusted ||
        code === CloseCode.Unauthorized ||
        code === CloseCode.Banned
      ) {
        done({ status: "refused", detail: `${code} ${reason}` });
      } else {
        // TryAgainLater (the server's wait limit), a replaced socket, a drop.
        done({ status: "error", detail: `${code} ${reason}`, retry: true });
      }
    });
  });
}

/**
 * Queues until matched, refused, stopped, or `maxWaitMs` passes, re-queuing
 * after a dropped or expired socket as the browser does.
 */
export async function queueRanked(
  id: BotIdentity,
  target: TargetInfo,
  mode: RankedMode,
  maxWaitMs: number,
  shouldStop: () => boolean,
  log: Logger,
): Promise<QueueResult> {
  const start = Date.now();
  const deadline = start + maxWaitMs;
  log("info", "joining ranked queue", {
    mode,
    maxWaitS: Math.round(maxWaitMs / 1000),
  });
  for (let attempt = 0; ; attempt++) {
    const r = await queueOnce(id, target, mode, deadline, shouldStop, log);
    if (r.status === "matched") {
      return { ...r, waitedS: Math.round((Date.now() - start) / 1000) };
    }
    if (!r.retry || Date.now() >= deadline - 5_000 || attempt >= 10) {
      // A socket that kept closing until the wait ran out: nobody matched.
      if (r.retry) return { status: "timeout", detail: r.detail };
      return r;
    }
    log("info", "ranked queue closed; re-queuing", { mode, detail: r.detail });
    await sleep(rand(2_000, 5_000));
  }
}
