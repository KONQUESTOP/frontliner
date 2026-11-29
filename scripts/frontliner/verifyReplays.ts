// The offline verifier (docs/Frontliner-Cloudflare.md §1 F2, §5.6, §9).
//
// A ranked game whose winner no two IPs agreed on is stored as
// verify_state='pending' with no credit. The Cloudflare Worker can't replay a
// game (a whole match of simulation needs far more than a Durable Object's
// 128 MB), so this script does it under Node, normally from the
// verify.yml GitHub Actions job: it replays each pending game with the
// unmodified engine *at the commit the game was played on* and posts the
// winner and stats digest it computed. The Worker then marks the game
// verified (credit applied) or rejected (no credit; strikes for the accounts
// that voted for something else).
//
//   npx tsx scripts/frontliner/verifyReplays.ts ci
//       Poll /papi/verifier/pending until it is empty. Games played on this
//       checkout's commit are replayed here; for any other commit a git
//       worktree of that commit is created and its own copy of this script
//       replays them (`run`). A commit that can't be checked out, or that has
//       no copy of this script, is abandoned (rejected without strikes).
//   npx tsx scripts/frontliner/verifyReplays.ts run --games <id,id,...>
//       Replay these pending games with THIS checkout and post the results.
//   npx tsx scripts/frontliner/verifyReplays.ts local <record.json[.gz]>
//       Replay a GameRecord file and print {winner, statsDigest}. No network.
//
// Options:
//   --this-commit <sha>  the commit this checkout counts as (default: git HEAD;
//                        a local `wrangler dev` stamps games "DEV")
//   --max <n>            stop `ci` after this many games (default 50)
// Environment:
//   FRONTLINER_ORIGIN    https://frontliner.<acct>.workers.dev (default: the
//                        PUBLIC_ORIGIN in edge/wrangler.toml)
//   VERIFIER_KEY         the Worker's VERIFIER_KEY secret (never printed)
//
// Engine import: packages/engine/src/WinnerReplay.ts, read-only, the same
// entry point the Node server's replay subprocess uses.

import type { GameMapType } from "@openfront/engine-api/game/GameTypes";
import type { MapManifest } from "@openfront/engine-api/game/MapFiles";
import type { Winner } from "@openfront/engine-api/Schemas";
import { replayWinner } from "@openfront/engine/WinnerReplay";
import {
  type GameMapLoader,
  loadMapFiles,
  type MapData,
} from "@openfront/shared/GameMapLoader";
import {
  decompressGameRecord,
  toWireGameStartInfo,
} from "@openfront/shared/SharedUtil";
import {
  type GameRecord,
  WireGameStartInfoSchema,
} from "@openfront/shared/WireSchemas";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { statsDigest } from "../../src/server/Consensus";
import { readMapFile } from "../../src/server/MapFiles";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const SELF = "scripts/frontliner/verifyReplays.ts";

// --- arguments ---------------------------------------------------------------

const argv = process.argv.slice(2);
const command = argv[0];
function opt(name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

function usage(): never {
  console.error(
    `usage: verifyReplays.ts ci [--max n] [--this-commit sha]
       verifyReplays.ts run --games id,id [--this-commit sha]
       verifyReplays.ts local <record.json[.gz]>`,
  );
  process.exit(2);
}

// --- the replay itself ---------------------------------------------------------

class NodeMapLoader implements GameMapLoader {
  getMapData(map: GameMapType): MapData {
    const bin = (name: string) => async () =>
      new Uint8Array(await readMapFile(map, name));
    return {
      mapBin: bin("map.bin"),
      map4xBin: bin("map4x.bin"),
      map16xBin: bin("map16x.bin"),
      manifest: async () =>
        JSON.parse(
          (await readMapFile(map, "manifest.json")).toString("utf8"),
        ) as MapManifest,
      webpPath: "",
      layerImage: async () => {
        throw new Error("the verifier never renders map layers");
      },
    };
  }
}

export interface Verdict {
  winner: Winner;
  statsDigest: string;
  tick: number | null;
}

/** Replays a GameRecord exactly as the players' clients simulated it. */
export async function replayRecord(record: GameRecord): Promise<Verdict> {
  // The start info the live clients got (ReplayProcessor.wireGameStartInfo):
  // record-only fields dropped, then the server's wire blanking applied.
  const gameStart = toWireGameStartInfo(
    WireGameStartInfoSchema.parse(record.info),
  );
  // decompressGameRecord rewrites the record's turns: give it a copy.
  const { turns } = decompressGameRecord({ ...record });
  const map = await loadMapFiles(
    new NodeMapLoader(),
    gameStart.config.gameMap,
    gameStart.config.gameMapSize,
  );
  // The engine logs every tick's chatter; keep warnings and errors only.
  const { log, info, debug } = console;
  console.log = console.info = console.debug = () => {};
  try {
    const r = await replayWinner(gameStart, turns, map);
    return {
      winner: r.winner,
      statsDigest: statsDigest(r.allPlayersStats),
      tick: r.tick,
    };
  } finally {
    Object.assign(console, { log, info, debug });
  }
}

function parseRecord(bytes: Uint8Array): GameRecord {
  const isGzip = bytes[0] === 0x1f && bytes[1] === 0x8b;
  const text = Buffer.from(isGzip ? gunzipSync(bytes) : bytes).toString("utf8");
  return JSON.parse(text) as GameRecord;
}

// --- the Worker's verifier API -------------------------------------------------

function apiOrigin(): string {
  const fromEnv = process.env.FRONTLINER_ORIGIN;
  if (fromEnv) return fromEnv.replace(/\/+$/, "");
  const toml = fs.readFileSync(path.join(ROOT, "edge/wrangler.toml"), "utf8");
  const m = /^PUBLIC_ORIGIN\s*=\s*"([^"]+)"/m.exec(toml);
  if (!m || /ACCOUNT/.test(m[1])) {
    throw new Error(
      "set FRONTLINER_ORIGIN (e.g. https://frontliner.<acct>.workers.dev)",
    );
  }
  return m[1].replace(/\/+$/, "");
}

function verifierKey(): string {
  const k = process.env.VERIFIER_KEY;
  if (!k) throw new Error("VERIFIER_KEY is not set");
  return k;
}

class ApiError extends Error {
  constructor(
    readonly status: number,
    msg: string,
  ) {
    super(msg);
  }
}

async function api(
  method: "GET" | "POST",
  route: string,
  body?: unknown,
): Promise<Response> {
  const init: RequestInit = {
    method,
    headers: { "x-verifier-key": verifierKey() },
    signal: AbortSignal.timeout(60_000),
  };
  if (method === "POST") {
    init.headers = { ...init.headers, "content-type": "application/json" };
    init.body = JSON.stringify(body ?? {});
  }
  const res = await fetch(`${apiOrigin()}/papi/verifier/${route}`, init);
  if (!res.ok) {
    const text = (await res.text()).slice(0, 300);
    throw new ApiError(
      res.status,
      `${method} ${route}: HTTP ${res.status} ${text}`,
    );
  }
  return res;
}

async function pending(): Promise<{ gameId: string; gitCommit: string }[]> {
  return (await (await api("GET", "pending")).json()) as {
    gameId: string;
    gitCommit: string;
  }[];
}

async function abandon(gameId: string, why: string): Promise<void> {
  console.warn(`abandon ${gameId}: ${why}`);
  try {
    await api("POST", "abandon", { gameId });
  } catch (e) {
    // 409: someone settled it meanwhile. Anything else surfaces next run.
    if (!(e instanceof ApiError && e.status === 409)) throw e;
  }
}

/** Replays one pending game with this checkout and posts the verdict. */
async function verifyOne(gameId: string, thisCommit: string): Promise<void> {
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(
      await (
        await api("GET", `game/${encodeURIComponent(gameId)}`)
      ).arrayBuffer(),
    );
  } catch (e) {
    // 404: no longer pending, or its record is gone (the Worker settles that).
    if (e instanceof ApiError && e.status === 404) {
      console.log(`${gameId}: not pending any more, skipped`);
      return;
    }
    throw e;
  }
  const record = parseRecord(bytes);
  if (record.info.gameID !== gameId) {
    await abandon(gameId, `record names game ${record.info.gameID}`);
    return;
  }
  if (record.gitCommit !== thisCommit) {
    // Never judge a game with another build's engine.
    throw new Error(
      `${gameId} was played on ${record.gitCommit}, this checkout is ${thisCommit}`,
    );
  }
  let verdict: Verdict;
  const started = Date.now();
  try {
    verdict = await replayRecord(record);
  } catch (e) {
    // The engine is deterministic: a replay that throws always throws.
    await abandon(gameId, `replay failed: ${(e as Error).message}`);
    return;
  }
  const res = await api("POST", "result", {
    gameId,
    winner: verdict.winner,
    statsDigest: verdict.statsDigest,
  });
  const out = (await res.json()) as { status: string };
  console.log(
    `${gameId}: ${out.status} (winner ${JSON.stringify(verdict.winner ?? null)}, tick ${verdict.tick}, ${((Date.now() - started) / 1000).toFixed(1)}s)`,
  );
}

// --- commands ------------------------------------------------------------------

function headCommit(cwd = ROOT): string {
  return execFileSync("git", ["rev-parse", "HEAD"], {
    cwd,
    encoding: "utf8",
  }).trim();
}

function git(args: string[], quiet = false): boolean {
  return (
    spawnSync("git", args, {
      cwd: ROOT,
      stdio: quiet ? "ignore" : "inherit",
    }).status === 0
  );
}

/** Replays `ids` (all played on `commit`) in a worktree of that commit. */
async function verifyAtCommit(commit: string, ids: string[]): Promise<void> {
  if (!/^[0-9a-f]{7,40}$/.test(commit)) {
    for (const id of ids) await abandon(id, `unbuildable commit "${commit}"`);
    return;
  }
  const have = () => git(["cat-file", "-e", `${commit}^{commit}`], true);
  if (!have()) git(["fetch", "--quiet", "origin", commit], true);
  if (!have()) {
    for (const id of ids) await abandon(id, `commit ${commit} not found`);
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "frontliner-verify-"));
  try {
    if (!git(["worktree", "add", "--detach", "--quiet", dir, commit])) {
      throw new Error(`git worktree add ${commit} failed`);
    }
    if (!fs.existsSync(path.join(dir, SELF))) {
      for (const id of ids) {
        await abandon(id, `commit ${commit} predates the verifier`);
      }
      return;
    }
    console.log(`${commit}: installing dependencies for ${ids.length} game(s)`);
    const npm = spawnSync("npm", ["ci", "--ignore-scripts", "--no-audit"], {
      cwd: dir,
      stdio: ["ignore", "ignore", "inherit"],
    });
    if (npm.status !== 0) throw new Error(`npm ci at ${commit} failed`);
    const run = spawnSync(
      "npx",
      ["tsx", SELF, "run", "--games", ids.join(","), "--this-commit", commit],
      { cwd: dir, stdio: "inherit", env: process.env },
    );
    if (run.status !== 0) {
      throw new Error(`verifier at ${commit} exited with ${run.status}`);
    }
  } finally {
    git(["worktree", "remove", "--force", dir]);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function ci(): Promise<void> {
  const thisCommit = opt("--this-commit") ?? headCommit();
  const max = Number(opt("--max") ?? 50);
  const seen = new Set<string>();
  for (;;) {
    const batch = (await pending()).filter((g) => !seen.has(g.gameId));
    if (batch.length === 0) break;
    if (seen.size >= max) {
      console.log(
        `stopping after ${seen.size} games; the rest wait for the next run`,
      );
      break;
    }
    const byCommit = new Map<string, string[]>();
    for (const g of batch) {
      seen.add(g.gameId);
      byCommit.set(g.gitCommit, [
        ...(byCommit.get(g.gitCommit) ?? []),
        g.gameId,
      ]);
    }
    for (const [commit, ids] of byCommit) {
      if (commit === thisCommit) {
        for (const id of ids) await verifyOne(id, thisCommit);
      } else {
        await verifyAtCommit(commit, ids);
      }
    }
  }
  console.log(`done: ${seen.size} game(s) handled`);
}

async function main(): Promise<void> {
  switch (command) {
    case "ci":
      return ci();
    case "run": {
      const ids = (opt("--games") ?? "").split(",").filter(Boolean);
      if (ids.length === 0) usage();
      const thisCommit = opt("--this-commit") ?? headCommit();
      for (const id of ids) await verifyOne(id, thisCommit);
      return;
    }
    case "local": {
      const file = argv[1];
      if (!file) usage();
      const v = await replayRecord(parseRecord(fs.readFileSync(file)));
      console.log(JSON.stringify(v));
      return;
    }
    default:
      usage();
  }
}

main().then(
  () => process.exit(0),
  (e: unknown) => {
    console.error(`verifyReplays: ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  },
);
