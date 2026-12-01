// One bot, game after game (a child process of run.ts; also runnable alone):
//
//   npx tsx scripts/frontliner/bots/bot.ts --key kestrel --target http://localhost:9000
//
// Loop: look at the public lobby list -> ask the supervisor for a seat in a
// lobby (it caps bots per lobby) -> play it to the end / elimination -> take
// a 1-5 minute break -> repeat, until the supervisor says stop.
//
// With --ranked (the supervisor passes it), each cycle first asks the
// supervisor for a plan: a public lobby as above, or a ranked queue (1v1 or
// 2v2; ranked.ts). A ranked match is played the same way, staying until the
// end to vote; a queue that finds nobody within --ranked-wait-s falls back
// to a public lobby. Run alone, --ranked-mode 1v1|2v2 queues that mode.
//
// --game <gameID> (what run.ts --low-usage starts): join exactly that public
// lobby, play that one game, exit. With --low-usage the session also leaves
// as soon as no real person is left in the lobby / game (session.ts).

import { argValue, chance, makeLogger, rand, sleep } from "./common";
import { loadIdentity } from "./identities";
import {
  fetchLobbies,
  joinable,
  type LobbyChoice,
  resolveTarget,
  type TargetInfo,
} from "./lobbies";
import { queueRanked, RANKED_MODES, type RankedMode } from "./ranked";
import { GameSession } from "./session";

// The engine logs a lot per tick; a bot only wants warnings and its own lines.
// Our own lines go straight to stdout (common.ts makeLogger); engine
// failures still reach us through the runner's error callback.
console.log =
  console.info =
  console.debug =
  console.warn =
  console.error =
    () => {};

const argv = process.argv.slice(2);
const key = argValue(argv, "--key");
const targetUrl = argValue(argv, "--target") ?? "http://localhost:9000";
const minBreak = Number(argValue(argv, "--min-break-s") ?? 60) * 1000;
const maxBreak = Number(argValue(argv, "--max-break-s") ?? 300) * 1000;
const types = (argValue(argv, "--types") ?? "ffa,team,special").split(",");
const lowUsage = argv.includes("--low-usage");
/** One-shot: this lobby, one game, then exit (run.ts --low-usage). */
const oneGame = argValue(argv, "--game");
const ranked = argv.includes("--ranked") && !lowUsage;
const rankedWaitMs = Number(argValue(argv, "--ranked-wait-s") ?? 240) * 1000;
const soloRankedMode = argValue(argv, "--ranked-mode") as
  | RankedMode
  | undefined;
if (soloRankedMode !== undefined && !RANKED_MODES.includes(soloRankedMode)) {
  process.stderr.write("--ranked-mode must be 1v1 or 2v2\n");
  process.exit(2);
}
if (!key) {
  process.stderr.write("usage: bot.ts --key <botKey> [--target <origin>]\n");
  process.exit(2);
}
const id = loadIdentity(key);
const log = makeLogger(id.username);
let stopping = false;
process.on("SIGINT", () => (stopping = true));
process.on("SIGTERM", () => (stopping = true));

// --- supervisor IPC (optional) ----------------------------------------------

/** What the supervisor has this bot do next (run.ts rounds). */
type Plan =
  | { kind: "public"; lobbyType?: string }
  | { kind: "ranked"; mode: RankedMode };
/** Public lobby type the current round asked for (null = any). */
let roundLobbyType: string | null = null;
let lobbyMisses = 0;

type Reply =
  | { type: "claim_result"; reqId: number; ok: boolean }
  | { type: "plan"; reqId: number; plan: Plan };
let reqSeq = 0;
const waiting = new Map<number, (ok: boolean) => void>();
const waitingPlan = new Map<number, (plan: Plan) => void>();
process.on("message", (m: unknown) => {
  const msg = m as Reply | { type: "stop" };
  if (msg.type === "stop") {
    stopping = true;
    // A bot waiting for its next plan stops waiting.
    for (const r of waitingPlan.values()) r({ kind: "public" });
  }
  if (msg.type === "claim_result") waiting.get(msg.reqId)?.(msg.ok);
  if (msg.type === "plan") waitingPlan.get(msg.reqId)?.(msg.plan);
});
/** The next cycle's plan: from the supervisor's round, or this bot's flags. */
function nextPlan(): Promise<Plan> {
  if (!ranked || !process.send) {
    return Promise.resolve(
      soloRankedMode !== undefined
        ? { kind: "ranked", mode: soloRankedMode }
        : { kind: "public" },
    );
  }
  const reqId = ++reqSeq;
  return new Promise((resolve) => {
    waitingPlan.set(reqId, (plan) => {
      waitingPlan.delete(reqId);
      resolve(plan);
    });
    process.send!({ type: "next", reqId, bot: key });
  });
}
/** Ranked refused this account (not Verified, banned): public only from now. */
let rankedRefused = false;
function claim(lobby: LobbyChoice): Promise<boolean> {
  if (!process.send) return Promise.resolve(true);
  const reqId = ++reqSeq;
  return new Promise((resolve) => {
    waiting.set(reqId, (ok) => {
      waiting.delete(reqId);
      resolve(ok);
    });
    process.send!({ type: "claim", reqId, gameID: lobby.gameID, bot: key });
  });
}
function release(gameID: string): void {
  process.send?.({ type: "release", gameID, bot: key });
}
function report(result: unknown): void {
  process.send?.({ type: "result", bot: key, result });
}
function joined(gameID: string): void {
  process.send?.({ type: "joined", gameID, bot: key });
}

async function sleepUnlessStopping(ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (!stopping && Date.now() < end)
    await sleep(Math.min(1000, end - Date.now()));
}

async function findLobby(target: TargetInfo): Promise<LobbyChoice | null> {
  let all = joinable(await fetchLobbies(target), types);
  // Stick to this round's lobby type; after a few empty looks take any.
  if (roundLobbyType !== null && lobbyMisses < 6) {
    const want = all.filter((l) => l.type === roundLobbyType);
    if (want.length === 0) {
      lobbyMisses++;
      return null;
    }
    all = want;
  }
  if (all.length === 0) return null;
  // Mostly FFA, sometimes teams; prefer lobbies that already have people.
  const ordered = [...all].sort(
    (a, b) =>
      (b.numClients > 0 ? 1 : 0) -
      (a.numClients > 0 ? 1 : 0) +
      (a.type === "ffa" ? -0.5 : 0) -
      (b.type === "ffa" ? -0.5 : 0) +
      rand(-0.6, 0.6),
  );
  for (const l of ordered) {
    if (
      roundLobbyType === null &&
      l.type === "team" &&
      types.length > 1 &&
      chance(0.4)
    )
      continue;
    if (await claim(l)) return l;
  }
  return null;
}

/**
 * One ranked cycle: queue, then play the match. "fallback" when the queue
 * found nobody (or refused us): the caller plays a public lobby instead.
 */
async function playRanked(
  target: TargetInfo,
  mode: RankedMode,
): Promise<"played" | "fallback" | "error"> {
  // People don't all click "find match" at the same second.
  await sleepUnlessStopping(rand(0, 8_000));
  if (stopping) return "played";
  const q = await queueRanked(
    id,
    target,
    mode,
    rankedWaitMs,
    () => stopping,
    log,
  );
  if (q.status === "stopped") return "played";
  if (q.status === "refused") {
    rankedRefused = true;
    log("error", "ranked refused; public lobbies only", { detail: q.detail });
    return "fallback";
  }
  if (q.status !== "matched") {
    log("info", "no ranked match; playing a public lobby", {
      mode,
      status: q.status,
      detail: q.detail,
    });
    return "fallback";
  }
  log("info", "ranked match", { mode, gameID: q.gameID, waitedS: q.waitedS });
  const session = new GameSession(id, target, q.gameID, log, () => stopping, {
    ranked: true,
  });
  const result = await session.run();
  log("info", "session ended", { ...result, ranked: mode });
  report({ ...result, outcome: `ranked_${mode}_${result.outcome}` });
  return result.outcome === "error" ? "error" : "played";
}

/** --game: the one game the supervisor seated us in, then exit. */
async function playOne(gameID: string): Promise<void> {
  let code = 0;
  try {
    const target = await resolveTarget(targetUrl);
    if (!stopping) {
      log("info", "joining", { gameID, lowUsage });
      const session = new GameSession(id, target, gameID, log, () => stopping, {
        lowUsage,
        onJoined: () => joined(gameID),
      });
      const result = await session.run();
      log("info", "session ended", { ...result });
      report(result);
    }
  } catch (e) {
    log("warn", "one-game run failed", { err: String(e) });
    code = 1;
  }
  release(gameID);
  log("info", "bot stopped");
  // process.send is asynchronous: exiting right away can drop the result /
  // release messages, and the supervisor would then rest us as if the game
  // had not been played. An empty send's callback runs once the queue before
  // it has been handed to the channel.
  if (process.send && process.connected) {
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, 2_000);
      process.send!({ type: "flush" }, undefined, {}, () => {
        clearTimeout(t);
        resolve();
      });
    });
  }
  process.exit(code);
}

async function main(): Promise<void> {
  if (oneGame !== undefined) return playOne(oneGame);
  if (lowUsage) {
    // The free-roaming loop below picks lobbies itself, empty ones included;
    // low-usage bots only ever run seated by the supervisor (run.ts).
    log("error", "--low-usage needs --game (start it through run.ts)");
    process.exit(2);
  }
  log("info", "bot starting", {
    target: targetUrl,
    persistentId: id.persistentId.slice(0, 8) + "…",
  });
  let target: TargetInfo | null = null;
  let failures = 0;
  // The current cycle is public and still looking for a lobby.
  let pendingPublic = false;
  // People don't all show up at the same second.
  await sleepUnlessStopping(rand(0, 20_000));
  while (!stopping) {
    try {
      target ??= await resolveTarget(targetUrl);
      if (!pendingPublic) {
        const plan = await nextPlan();
        if (stopping) break;
        if (plan.kind === "ranked" && !rankedRefused) {
          const played = await playRanked(target, plan.mode);
          if (played !== "fallback") {
            if (played === "error") target = null;
            if (!stopping) {
              const pause = rand(minBreak, maxBreak);
              log("info", "taking a break", {
                seconds: Math.round(pause / 1000),
              });
              await sleepUnlessStopping(pause);
            }
            continue;
          }
        }
        // A public cycle (or a ranked queue that found nobody): look for a
        // lobby until one is joined, without asking for a new plan.
        roundLobbyType =
          plan.kind === "public" ? (plan.lobbyType ?? null) : null;
        lobbyMisses = 0;
        pendingPublic = true;
      }
      const lobby = await findLobby(target);
      if (lobby === null) {
        await sleepUnlessStopping(rand(5_000, 15_000));
        continue;
      }
      // A moment to read the lobby card before clicking.
      const startsIn = lobby.startsInMs ?? 60_000;
      await sleepUnlessStopping(
        Math.min(rand(500, 4000), Math.max(0, startsIn - 1500)),
      );
      if (stopping) {
        release(lobby.gameID);
        break;
      }
      log("info", "joining", {
        gameID: lobby.gameID,
        type: lobby.type,
        map: lobby.map,
        players: lobby.numClients,
        startsInS: Math.round(startsIn / 1000),
      });
      const session = new GameSession(
        id,
        target,
        lobby.gameID,
        log,
        () => stopping,
        { lowUsage },
      );
      const result = await session.run();
      // A game that ran and was then cut off (a deploy restarting the room,
      // a network drop) counts as played: ask for the next plan rather than
      // looking for the same lobby type again, or the supervisor's rounds
      // (FFA, ranked) never come round.
      const played = result.ticks > 0;
      // A lobby that refused us or never started: keep looking.
      if (
        played ||
        (result.outcome !== "rejected" && result.outcome !== "never_started")
      )
        pendingPublic = false;
      release(lobby.gameID);
      log("info", "session ended", { ...result });
      report(result);
      if (result.outcome === "error" || result.outcome === "rejected") {
        failures++;
        target = null; // re-read commit/workers: maybe a deploy happened
      } else {
        failures = 0;
      }
      if (
        !played &&
        (result.outcome === "rejected" || result.outcome === "never_started")
      ) {
        await sleepUnlessStopping(
          rand(5_000, 20_000) * Math.min(8, 2 ** failures),
        );
      } else if (!stopping) {
        const pause = rand(minBreak, maxBreak);
        log("info", "taking a break", { seconds: Math.round(pause / 1000) });
        await sleepUnlessStopping(pause);
      }
    } catch (e) {
      failures++;
      target = null;
      const backoff =
        Math.min(300_000, 5_000 * 2 ** Math.min(failures, 6)) *
        rand(0.75, 1.25);
      log("warn", "loop error; backing off", {
        err: String(e),
        backoffS: Math.round(backoff / 1000),
      });
      await sleepUnlessStopping(backoff);
    }
  }
  log("info", "bot stopped");
  process.exit(0);
}

void main();
