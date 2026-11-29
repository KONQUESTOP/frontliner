// Shared helpers for the headless bot runner (scripts/frontliner/bots/).
// Paths, a tiny line logger, randomness for *intent choice only* (never fed
// into the engine), and the CLI argument reader.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const BOTS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(BOTS_DIR, "../../..");
/**
 * Gitignored: identities, tokens, logs. BOT_STATE_DIR points a run somewhere
 * else (a local test run must not read the live bots' .token files).
 */
export const STATE_DIR = process.env.BOT_STATE_DIR
  ? path.resolve(process.env.BOT_STATE_DIR)
  : path.join(BOTS_DIR, ".state");
export const LOG_DIR = path.join(STATE_DIR, "logs");

export function ensureDirs(): void {
  fs.mkdirSync(LOG_DIR, { recursive: true });
}

// --- randomness (decisions only; the engine has its own seeded PRNG) ---------

export const rand = (min: number, max: number): number =>
  min + Math.random() * (max - min);
export const randInt = (min: number, max: number): number =>
  Math.floor(rand(min, max + 1));
export const chance = (p: number): boolean => Math.random() < p;
export function pick<T>(xs: readonly T[]): T {
  return xs[Math.floor(Math.random() * xs.length)];
}
export const sleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

// --- logging -----------------------------------------------------------------

export type Logger = (
  level: "info" | "warn" | "error",
  msg: string,
  extra?: Record<string, unknown>,
) => void;

/** One JSON object per line, to stdout (the supervisor tees it to a file). */
export function makeLogger(who: string): Logger {
  return (level, msg, extra) => {
    const line = JSON.stringify({
      t: new Date().toISOString(),
      bot: who,
      level,
      msg,
      ...extra,
    });
    // Engine chatter is silenced in bot processes (console.log is a no-op
    // there), so write straight to the stream.
    process.stdout.write(line + "\n");
  };
}

// --- arguments ---------------------------------------------------------------

export function argValue(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  if (i >= 0 && i + 1 < argv.length) return argv[i + 1];
  const eq = argv.find((a) => a.startsWith(name + "="));
  return eq?.slice(name.length + 1);
}

/** "12h", "90m", "45s", "3600" (seconds) -> ms. */
export function parseDuration(s: string): number {
  const m = /^(\d+(?:\.\d+)?)\s*([hms]?)$/.exec(s.trim());
  if (!m) throw new Error(`bad duration: ${s}`);
  const n = Number(m[1]);
  const unit = m[2] || "s";
  return Math.round(n * (unit === "h" ? 3600e3 : unit === "m" ? 60e3 : 1e3));
}

/** http(s) origin -> ws(s) origin, no trailing slash. */
export function wsOrigin(httpOrigin: string): string {
  return httpOrigin.replace(/\/+$/, "").replace(/^http/, "ws");
}
