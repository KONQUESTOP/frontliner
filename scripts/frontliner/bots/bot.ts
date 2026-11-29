// One bot, game after game (a child process of run.ts; also runnable alone):
//
//   npx tsx scripts/frontliner/bots/bot.ts --key kestrel --target http://localhost:9000
//
// Loop: look at the public lobby list -> ask the supervisor for a seat in a
// lobby (it caps bots per lobby) -> play it to the end / elimination -> take
// a 1-5 minute break -> repeat, until the supervisor says stop.

import { argValue, chance, makeLogger, rand, sleep } from "./common";
import { loadIdentity } from "./identities";
import {
  fetchLobbies,
  joinable,
  type LobbyChoice,
  resolveTarget,
  type TargetInfo,
} from "./lobbies";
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

type Reply = { type: "claim_result"; reqId: number; ok: boolean };
let reqSeq = 0;
const waiting = new Map<number, (ok: boolean) => void>();
process.on("message", (m: unknown) => {
  const msg = m as Reply | { type: "stop" };
  if (msg.type === "stop") stopping = true;
  if (msg.type === "claim_result") waiting.get(msg.reqId)?.(msg.ok);
});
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

async function sleepUnlessStopping(ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (!stopping && Date.now() < end)
    await sleep(Math.min(1000, end - Date.now()));
}

async function findLobby(target: TargetInfo): Promise<LobbyChoice | null> {
  const all = joinable(await fetchLobbies(target), types);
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
    if (l.type === "team" && types.length > 1 && chance(0.4)) continue;
    if (await claim(l)) return l;
  }
  return null;
}

async function main(): Promise<void> {
  log("info", "bot starting", {
    target: targetUrl,
    persistentId: id.persistentId.slice(0, 8) + "…",
  });
  let target: TargetInfo | null = null;
  let failures = 0;
  // People don't all show up at the same second.
  await sleepUnlessStopping(rand(0, 20_000));
  while (!stopping) {
    try {
      target ??= await resolveTarget(targetUrl);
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
      );
      const result = await session.run();
      release(lobby.gameID);
      log("info", "session ended", { ...result });
      report(result);
      if (result.outcome === "error" || result.outcome === "rejected") {
        failures++;
        target = null; // re-read commit/workers: maybe a deploy happened
      } else {
        failures = 0;
      }
      if (result.outcome === "rejected" || result.outcome === "never_started") {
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
