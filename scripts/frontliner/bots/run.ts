// Bot supervisor: runs N headless bots (one child process each, so one slow
// map never stalls the others and a crash restarts only that bot).
//
//   npx tsx scripts/frontliner/bots/run.ts [options]      (or: npm run bots -- …)
//
//   --target <origin>    http://localhost:9000 (default) or the live origin
//   --bots <n>           how many (default 5; identities in identities.ts)
//   --keys a,b,c         exactly these identities instead of the first n
//   --duration <d>       stop after e.g. 12h / 90m / 600s (default: forever)
//   --per-lobby <n>      most bots in one lobby (default 3 = the per-IP seat
//                        cap public games enforce; keep <= 3)
//   --min-break-s / --max-break-s   pause between games (default 60 / 300)
//   --types ffa,team,special  public lobby types to play (default: all three)
//   --together           all bots pile into one public lobby at a time
//   --ranked             also play ranked (1v1 / 2v2 matchmaking), in rounds:
//                        a ranked round sends 4 bots to the 2v2 queue (they
//                        meet each other) and the rest to 1v1 (paired with
//                        each other, a leftover waits for a person), or every
//                        bot to 1v1; a public round is the usual lobby play
//   --ranked-share <f>   share of rounds that are ranked (default 0.5: they
//                        alternate)
//   --ranked-modes 1v1,2v2  ranked round types, taken in turn (default both)
//   --ranked-wait-s <s>  longest a bot waits in a ranked queue before it
//                        plays a public lobby instead (default 240)
//   --round-wait-s <s>   longest a bot that finished waits for the others
//                        before the next round starts without them (default 240)
//
// Logs: scripts/frontliner/bots/.state/logs/bots-<date>.log (JSON lines, all
// bots) and the same lines on stdout. Ctrl-C stops gracefully: each bot leaves
// its game (closing its socket as a tab would) and exits; a second Ctrl-C
// kills them.
//
// Tokens: see identities.ts (env BOT_TOKEN_<KEY>, .state/<key>.token,
// BOT_TOKEN_URL, else the identity's UUID — dev only).

import { type ChildProcess, fork } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  argValue,
  BOTS_DIR,
  ensureDirs,
  LOG_DIR,
  parseDuration,
  rand,
  ROOT,
} from "./common";
import { loadIdentity, ROSTER } from "./identities";
import { RANKED_MODES, type RankedMode } from "./ranked";

const argv = process.argv.slice(2);
const target = argValue(argv, "--target") ?? "http://localhost:9000";
const n = Number(argValue(argv, "--bots") ?? 5);
const keys =
  argValue(argv, "--keys")?.split(",") ?? ROSTER.slice(0, n).map((r) => r.key);
const durationArg = argValue(argv, "--duration");
const durationMs = durationArg ? parseDuration(durationArg) : Infinity;
// --together: all bots pile into ONE public lobby at a time (bot accounts
// are exempt from the per-IP seat cap on the server).
const together = argv.includes("--together");
const perLobby = together
  ? 99
  : Math.min(3, Number(argValue(argv, "--per-lobby") ?? 3));
// --together: the lobby the group is gathering in, and when it was picked.
let groupGame: string | null = null;
let groupSince = 0;
const GROUP_WINDOW_MS = 4 * 60_000;
const ranked = argv.includes("--ranked");
const publicTypes = (argValue(argv, "--types") ?? "ffa,team,special").split(
  ",",
);
const rankedShare = Math.min(
  1,
  Math.max(0, Number(argValue(argv, "--ranked-share") ?? 0.5)),
);
const rankedModes = (argValue(argv, "--ranked-modes") ?? "1v1,2v2")
  .split(",")
  .filter((m): m is RankedMode => RANKED_MODES.includes(m as RankedMode));
if (ranked && rankedModes.length === 0) {
  process.stderr.write("--ranked-modes: give 1v1 and/or 2v2\n");
  process.exit(2);
}
const roundWaitMs = Number(argValue(argv, "--round-wait-s") ?? 240) * 1000;
const passThrough = [
  ...["--min-break-s", "--max-break-s", "--types", "--ranked-wait-s"].flatMap(
    (f) => {
      const v = argValue(argv, f);
      return v === undefined ? [] : [f, v];
    },
  ),
  ...(ranked ? ["--ranked"] : []),
];

ensureDirs();
const logFile = path.join(
  LOG_DIR,
  `bots-${new Date().toISOString().slice(0, 10)}.log`,
);
const out = fs.createWriteStream(logFile, { flags: "a" });
function line(s: string): void {
  out.write(s + "\n");
  process.stdout.write(s + "\n");
}
function slog(msg: string, extra?: Record<string, unknown>): void {
  line(
    JSON.stringify({
      t: new Date().toISOString(),
      bot: "supervisor",
      level: "info",
      msg,
      ...extra,
    }),
  );
}

// --- rounds (--ranked) ----------------------------------------------------------
//
// Every bot asks for its next plan when it is ready for a game. A round gives
// each bot one plan. A bot that already had this round's plan waits for the
// next round, which starts once every bot is waiting, or once one has waited
// --round-wait-s (a bot stuck in a long game is not waited for). So the bots
// that queue for ranked together are the ones ready at the same time.

type PublicType = "ffa" | "team" | "special";
type Plan =
  | { kind: "public"; lobbyType?: PublicType }
  | { kind: "ranked"; mode: RankedMode };
interface Round {
  n: number;
  plans: Map<string, Plan>;
  served: Set<string>;
}
let round: Round | null = null;
let roundSeq = 0;
// bot key -> its pending "next" request
const waitingNext = new Map<
  string,
  { reqId: number; child: ChildProcess; since: number }
>();

function shuffle<T>(xs: T[]): T[] {
  for (let i = xs.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [xs[i], xs[j]] = [xs[j], xs[i]];
  }
  return xs;
}

/**
 * The plans of a new round over these bots (ready ones first). Each round
 * picks at random what everyone plays next: ranked 1v1, ranked 2v2, or a
 * public FFA / Team / Special lobby (owner: "randomly choose what to play").
 * --ranked-share still weights ranked vs public rounds.
 */
function planRound(ready: string[], busy: string[]): Map<string, Plan> {
  const plans = new Map<string, Plan>();
  const all = [...shuffle([...ready]), ...shuffle([...busy])];
  const isRanked = ranked && Math.random() < rankedShare;
  if (!isRanked) {
    const lobbyTypes = (["ffa", "team", "special"] as const).filter((t) =>
      publicTypes.includes(t),
    );
    const lobbyType =
      lobbyTypes[Math.floor(Math.random() * lobbyTypes.length)] ?? "ffa";
    for (const k of all) plans.set(k, { kind: "public", lobbyType });
    return plans;
  }
  let mode =
    rankedModes[Math.floor(Math.random() * rankedModes.length)] ?? "1v1";
  // A 2v2 needs four bots ready now; otherwise this round is 1v1.
  if (mode === "2v2" && ready.length < 4) mode = "1v1";
  if (mode === "2v2") {
    all.forEach((k, i) =>
      plans.set(k, { kind: "ranked", mode: i < 4 ? "2v2" : "1v1" }),
    );
  } else {
    for (const k of all) plans.set(k, { kind: "ranked", mode: "1v1" });
  }
  return plans;
}

function servePlan(key: string, reqId: number, child: ChildProcess): void {
  const plan = round!.plans.get(key) ?? { kind: "public" };
  round!.served.add(key);
  if (child.connected) child.send({ type: "plan", reqId, plan });
}

function maybeStartRound(): void {
  if (stopping || waitingNext.size === 0) return;
  const live = [...children.keys()];
  const oldest = Math.min(...[...waitingNext.values()].map((w) => w.since));
  const allReady = live.every((k) => waitingNext.has(k));
  if (!allReady && Date.now() - oldest < roundWaitMs) return;
  const ready = live.filter((k) => waitingNext.has(k));
  const busy = live.filter((k) => !waitingNext.has(k));
  round = { n: ++roundSeq, plans: planRound(ready, busy), served: new Set() };
  slog("round", {
    n: round.n,
    plans: Object.fromEntries(
      [...round.plans].map(([k, p]) => [
        k,
        p.kind === "public" ? `public:${p.lobbyType ?? "any"}` : p.mode,
      ]),
    ),
    waitingFor: busy,
  });
  for (const [k, w] of [...waitingNext]) {
    waitingNext.delete(k);
    servePlan(k, w.reqId, w.child);
  }
}

function onNext(key: string, reqId: number, child: ChildProcess): void {
  if (round !== null && !round.served.has(key)) {
    // A bot that was busy when the round was planned, or new since (a
    // restarted bot plays public).
    if (!round.plans.has(key)) round.plans.set(key, { kind: "public" });
    servePlan(key, reqId, child);
    return;
  }
  waitingNext.set(key, { reqId, child, since: Date.now() });
  maybeStartRound();
}

if (ranked) setInterval(maybeStartRound, 5_000).unref();

// gameID -> bot keys seated there
const seats = new Map<string, Set<string>>();
const children = new Map<string, ChildProcess>();
const restarts = new Map<string, number>();
let stopping = false;
const startedAt = Date.now();
const tally = new Map<string, Record<string, number>>();

function spawnBot(key: string): void {
  const child = fork(
    path.join(BOTS_DIR, "bot.ts"),
    ["--key", key, "--target", target, ...passThrough],
    {
      cwd: ROOT,
      execArgv: ["--import", "tsx"],
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    },
  );
  children.set(key, child);
  const spawnedAt = Date.now();
  const pipeLines = (stream: NodeJS.ReadableStream | null, isErr: boolean) => {
    let buf = "";
    stream?.on("data", (d: Buffer) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const l = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (l.trim() === "") continue;
        line(
          isErr
            ? JSON.stringify({
                t: new Date().toISOString(),
                bot: key,
                level: "stderr",
                msg: l.slice(0, 2000),
              })
            : l,
        );
      }
    });
  };
  pipeLines(child.stdout, false);
  pipeLines(child.stderr, true);
  child.on("message", (m: unknown) => {
    const msg = m as
      | { type: "claim"; reqId: number; gameID: string; bot: string }
      | { type: "release"; gameID: string; bot: string }
      | { type: "next"; reqId: number; bot: string }
      | { type: "result"; bot: string; result: { outcome: string } };
    if (msg.type === "next") {
      onNext(key, msg.reqId, child);
    } else if (msg.type === "claim") {
      const s = seats.get(msg.gameID) ?? new Set<string>();
      // Spread out: a second bot joins a lobby 60 % of the time, a third
      // 30 %, so games usually have 1-2 of them and sometimes 3.
      const joinOdds = [1, 0.6, 0.3][s.size] ?? 0;
      let ok: boolean;
      if (together) {
        // Join the group's lobby; start a new group only when there is none
        // gathering (none picked in the last few minutes).
        const fresh =
          groupGame !== null && Date.now() - groupSince < GROUP_WINDOW_MS;
        if (!fresh) {
          groupGame = msg.gameID;
          groupSince = Date.now();
        }
        ok = !stopping && (s.has(msg.bot) || msg.gameID === groupGame);
      } else {
        ok =
          !stopping &&
          (s.has(msg.bot) || (s.size < perLobby && Math.random() < joinOdds));
      }
      if (ok) {
        s.add(msg.bot);
        seats.set(msg.gameID, s);
      }
      child.send({ type: "claim_result", reqId: msg.reqId, ok });
    } else if (msg.type === "release") {
      const s = seats.get(msg.gameID);
      s?.delete(msg.bot);
      if (s?.size === 0) seats.delete(msg.gameID);
    } else if (msg.type === "result") {
      const t = tally.get(msg.bot) ?? {};
      t[msg.result.outcome] = (t[msg.result.outcome] ?? 0) + 1;
      tally.set(msg.bot, t);
    }
  });
  child.on("exit", (code, signal) => {
    children.delete(key);
    waitingNext.delete(key);
    for (const s of seats.values()) s.delete(key);
    if (stopping) {
      if (children.size === 0) finish();
      return;
    }
    // A child that ran a good while was healthy: start the backoff over.
    if (Date.now() - spawnedAt > 15 * 60_000) restarts.delete(key);
    const r = (restarts.get(key) ?? 0) + 1;
    restarts.set(key, r);
    const delay =
      Math.min(300_000, 5_000 * 2 ** Math.min(r, 6)) * rand(0.75, 1.25);
    slog("bot exited; restarting", {
      key,
      code,
      signal,
      delayS: Math.round(delay / 1000),
    });
    setTimeout(() => !stopping && spawnBot(key), delay);
  });
}

function stop(why: string): void {
  if (stopping) {
    slog("second stop: killing bots");
    for (const c of children.values()) c.kill("SIGKILL");
    process.exit(1);
  }
  stopping = true;
  slog("stopping", {
    why,
    runningMin: Math.round((Date.now() - startedAt) / 60000),
  });
  for (const c of children.values()) {
    if (c.connected) c.send({ type: "stop" });
    else c.kill("SIGTERM");
  }
  if (children.size === 0) finish();
  // A bot mid-game leaves within a second or two; don't hang forever.
  setTimeout(() => {
    for (const c of children.values()) c.kill("SIGKILL");
    finish();
  }, 20_000).unref();
}

function finish(): void {
  slog("done", { results: Object.fromEntries(tally) });
  out.end(() => process.exit(0));
}

process.on("SIGINT", () => stop("SIGINT"));
process.on("SIGTERM", () => stop("SIGTERM"));
if (Number.isFinite(durationMs))
  setTimeout(() => stop("duration reached"), durationMs);

const ids = keys.map(loadIdentity);
slog("supervisor starting", {
  target,
  bots: ids.map((i) => i.username),
  perLobby,
  ranked: ranked ? { share: rankedShare, modes: rankedModes } : false,
  duration: durationArg ?? "forever",
  logFile: path.relative(ROOT, logFile),
});
setInterval(() => {
  slog("status", {
    running: children.size,
    seats: Object.fromEntries([...seats].map(([g, s]) => [g, [...s]])),
    results: Object.fromEntries(tally),
  });
}, 5 * 60_000).unref();
for (const id of ids) spawnBot(id.key);
