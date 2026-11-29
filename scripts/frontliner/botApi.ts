// Shared by botTokens.ts and seedBotClans.ts: the edge admin API for bot
// accounts (POST/GET /papi/admin/bots, POST /papi/admin/bots/:id/token).
// The admin key is read from ~/.frontliner/admin_api_key (or
// FRONTLINER_ADMIN_KEY) and is never printed.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ROSTER } from "./bots/identities";

export const ORIGIN = (
  process.env.FRONTLINER_ORIGIN ?? "https://frontliner.konquest.workers.dev"
).replace(/\/+$/, "");

/** The five bots the runner plays by default (bots/identities.ts ROSTER). */
export const BOT_KEYS = ROSTER.slice(0, 5).map((r) => r.key);

export function adminKey(): string {
  const env = process.env.FRONTLINER_ADMIN_KEY?.trim();
  if (env) return env;
  const file = path.join(os.homedir(), ".frontliner", "admin_api_key");
  const key = fs.readFileSync(file, "utf8").trim();
  if (!key) throw new Error(`empty admin key file ${file}`);
  return key;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
    what: string,
  ) {
    super(`${what}: HTTP ${status} ${body.slice(0, 200)}`);
  }
}

export async function api<T>(
  method: string,
  p: string,
  token: string,
  body?: unknown,
): Promise<T> {
  const res = await fetch(ORIGIN + p, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  if (!res.ok) throw new ApiError(res.status, text, `${method} ${p}`);
  return (text ? JSON.parse(text) : {}) as T;
}

export interface BotAccount {
  key: string;
  username: string;
  publicId: string;
}

/** Creates (or finds, by name) the bot account of each roster key. */
export async function ensureBots(
  key: string,
  keys: readonly string[] = BOT_KEYS,
): Promise<BotAccount[]> {
  const out: BotAccount[] = [];
  for (const k of keys) {
    const r = ROSTER.find((x) => x.key === k);
    if (!r) throw new Error(`unknown bot key ${k}`);
    const bot = await api<{ publicId: string; created: boolean }>(
      "POST",
      "/papi/admin/bots",
      key,
      { name: r.username },
    );
    out.push({ key: k, username: r.username, publicId: bot.publicId });
  }
  return out;
}

export async function mintToken(key: string, publicId: string) {
  return api<{ token: string; expiresIn: number }>(
    "POST",
    `/papi/admin/bots/${encodeURIComponent(publicId)}/token`,
    key,
  );
}
