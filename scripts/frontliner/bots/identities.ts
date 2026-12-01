// The bots' persistent identities and the pluggable access-token provider.
//
// Each bot has one identity file, scripts/frontliner/bots/.state/<key>.json
// (gitignored), created on first run and reused forever so its stats
// accumulate under one persistent id / account:
//
//   { key, username, clanTag, flag, persistentId, skill }
//
// Tokens (what the join message carries) come from, in order:
//   1. env  BOT_TOKEN_<KEY>            (KEY upper-cased, e.g. BOT_TOKEN_KESTREL)
//   2. file .state/<key>.token         (re-read before every join, so an
//                                       external refresher can rotate it)
//   3. BOT_TOKEN_URL                   (POST {botKey} with
//                                       Authorization: Bearer $BOT_ADMIN_KEY,
//                                       answer {token}: the admin mint endpoint
//                                       the edge will expose; called per join
//                                       because account JWTs live ~15 min)
//   4. the identity's persistentId     (a bare UUID: what the Node dev server
//                                       and `wrangler dev` accept as a guest)
// Production refuses (4) without Turnstile, and never credits guests, so a
// live run needs (1), (2) or (3). Token values are never logged.

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { STATE_DIR } from "./common";

export interface BotIdentity {
  key: string;
  username: string;
  clanTag: string | null;
  /** A country flag, as ordinary players pick (PlayerCosmeticRefs.flag). */
  flag?: string;
  persistentId: string;
  skill: "medium";
}

/**
 * The roster: invented, ordinary-looking gamer handles (no real people, no
 * tournament teams, no clans). Edit freely; the key is the file name and must
 * stay stable once a bot has stats.
 */
export const ROSTER: ReadonlyArray<
  Omit<BotIdentity, "persistentId" | "skill">
> = [
  { key: "kestrel", username: "Kestrel_88", clanTag: null, flag: "country:pl" },
  {
    key: "mapletoast",
    username: "mapletoast",
    clanTag: null,
    flag: "country:ca",
  },
  { key: "vexmoor", username: "Vexmoor", clanTag: null, flag: "country:gb" },
  { key: "nordwind", username: "nordwind", clanTag: null, flag: "country:de" },
  {
    key: "quietstorm",
    username: "QuietStorm",
    clanTag: null,
    flag: "country:br",
  },
  // Spares for --bots > 5 (the live run plays all ten).
  { key: "lowtide", username: "lowtide", clanTag: null, flag: "country:nl" },
  {
    key: "pixelgeneral",
    username: "PixelGeneral",
    clanTag: null,
    flag: "country:us",
  },
  { key: "fjordkid", username: "fjordkid", clanTag: null, flag: "country:se" },
  {
    key: "dunecaller",
    username: "DuneCaller",
    clanTag: null,
    flag: "country:es",
  },
  { key: "ashgrove", username: "ashgrove", clanTag: null, flag: "country:au" },
  // The low-usage trio (run.ts --low-usage, .state/run-live3.sh): first-name
  // handles like most real players pick. New accounts; the ten above keep
  // theirs.
  { key: "tomekb", username: "tomek_b", clanTag: null, flag: "country:pl" },
  { key: "lenavk", username: "LenaVK", clanTag: null, flag: "country:nl" },
  { key: "marcosr", username: "marcos.r", clanTag: null, flag: "country:pt" },
];

/** Every roster username: what bots treat as "not a person" in a game. */
export const ROSTER_USERNAMES: ReadonlySet<string> = new Set(
  ROSTER.map((r) => r.username),
);

function identityPath(key: string): string {
  return path.join(STATE_DIR, `${key}.json`);
}

export function loadIdentity(key: string): BotIdentity {
  const base = ROSTER.find((r) => r.key === key);
  if (base === undefined) throw new Error(`unknown bot key ${key}`);
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const file = identityPath(key);
  if (fs.existsSync(file)) {
    const saved = JSON.parse(fs.readFileSync(file, "utf8")) as BotIdentity;
    return saved;
  }
  const id: BotIdentity = {
    ...base,
    persistentId: randomUUID(),
    skill: "medium",
  };
  fs.writeFileSync(file, JSON.stringify(id, null, 2) + "\n", { mode: 0o600 });
  return id;
}

export type TokenSource = "env" | "file" | "url" | "uuid";

export async function getToken(
  id: BotIdentity,
): Promise<{ token: string; source: TokenSource }> {
  const env = process.env[`BOT_TOKEN_${id.key.toUpperCase()}`];
  if (env) return { token: env.trim(), source: "env" };

  const file = path.join(STATE_DIR, `${id.key}.token`);
  if (fs.existsSync(file)) {
    const t = fs.readFileSync(file, "utf8").trim();
    if (t) return { token: t, source: "file" };
  }

  const url = process.env.BOT_TOKEN_URL;
  if (url) {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${process.env.BOT_ADMIN_KEY ?? ""}`,
      },
      body: JSON.stringify({ botKey: id.key, username: id.username }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`token mint failed: HTTP ${res.status}`);
    const body = (await res.json()) as { token?: unknown };
    if (typeof body.token !== "string") throw new Error("token mint: no token");
    return { token: body.token, source: "url" };
  }

  return { token: id.persistentId, source: "uuid" };
}
