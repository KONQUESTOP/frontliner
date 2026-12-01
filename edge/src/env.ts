// The Worker's bindings, vars and secrets (edge/wrangler.toml, edge/.dev.vars).
// Frozen with the contracts: other packages read these names, never add their
// own bindings without updating wrangler.toml and this file together.

import type { GameRoom } from "./game/GameRoom";
import type { LobbyDirectory } from "./lobby/LobbyDirectory";
import type { Matchmaking } from "./lobby/Matchmaking";
import type { PartyRoom } from "./party/PartyRoom";
import type { UserInbox } from "./party/UserInbox";

/** GAME_ENV values. "staging" maps to the client's GameEnv.Preprod. */
export type GameEnvName = "dev" | "staging" | "prod";

export interface Env {
  // --- bindings ---
  ASSETS: Fetcher;
  DB: D1Database;
  /** One room per game: idFromName(gameID). */
  GAME_ROOM: DurableObjectNamespace<GameRoom>;
  /** Singleton: idFromName("directory"). */
  LOBBY_DIRECTORY: DurableObjectNamespace<LobbyDirectory>;
  /** One per queue: idFromName("1v1" | "2v2" | "clanwars"). */
  MATCHMAKING: DurableObjectNamespace<Matchmaking>;
  /** One per party: idFromName(partyId) (edge/src/party/PartyRoom.ts). */
  PARTY_ROOM: DurableObjectNamespace<PartyRoom>;
  /** One per account: idFromName(publicId) (edge/src/party/UserInbox.ts). */
  USER_INBOX: DurableObjectNamespace<UserInbox>;
  /**
   * Workers KV: the public archive of finished games, "game:<gameID>" ->
   * gzip JSON record, 30 days (core/gameArchive.ts). Optional so a config
   * without it still runs (games are then not archived).
   */
  GAME_ARCHIVE?: KVNamespace;
  /**
   * Workers Rate Limiting binding (wrangler.toml [[ratelimits]], audit #6):
   * /papi/auth/* 20/min per hashed IP, refresh also 20/min per session.
   * Shared across isolates, unlike IsolateRateLimiter. Optional so a config
   * without it still runs (the isolate limiter alone then applies).
   */
  AUTH_RATE_LIMITER?: RateLimit;
  /** Per-IP Workers Rate Limiting binding, checked before routing (audit #12). */
  EDGE_RATE_LIMIT: RateLimit;
  /**
   * Per-account /papi mutation limit (wrangler.toml [[ratelimits]], audit #6),
   * checked before the D1 bucket. Optional: without it the D1 bucket and the
   * daily caps still apply.
   */
  MUTATION_RATE_LIMITER?: RateLimit;

  // --- vars ---
  GAME_ENV: GameEnvName;
  /** Local dev only (edge/.dev.vars): public lobby countdown in ms. Ignored unless GAME_ENV=dev. */
  DEV_LOBBY_COUNTDOWN_MS?: string;
  /** The bare host, the JWT audience. */
  DOMAIN: string;
  /** e.g. https://frontliner.acct.workers.dev; JWT issuer = PUBLIC_ORIGIN + "/papi". */
  PUBLIC_ORIGIN: string;
  /**
   * Other origins this same Worker answers on, comma-separated (the old
   * workers.dev host). They pass the cookie-route origin check and may be OAuth
   * redirect targets; a top-level page visit there is sent to PUBLIC_ORIGIN.
   */
  EXTRA_ORIGINS?: string;
  GIT_COMMIT: string;
  TURNSTILE_SITE_KEY: string;
  DISCORD_CLIENT_ID: string;
  GOOGLE_CLIENT_ID: string;
  /**
   * The game id the CrazyGames Developer Portal shows for Frontliner. Empty:
   * CrazyGames sign-in answers 401, so players there stay guests.
   */
  CRAZYGAMES_GAME_ID?: string;
  /** Current public Ed25519 JWK, as JSON. */
  JWT_PUBLIC_JWK: string;
  /** The key being rotated out (JSON), or "". */
  JWT_PREVIOUS_PUBLIC_JWK?: string;

  // --- secrets ---
  JWT_PRIVATE_JWK: string;
  DISCORD_CLIENT_SECRET: string;
  GOOGLE_CLIENT_SECRET: string;
  COOKIE_SECRET: string;
  TURNSTILE_SECRET: string;
  IP_HASH_SALT: string;
  VERIFIER_KEY: string;
  /** Long random key the admin routes accept in place of an admin JWT (deploy gate). */
  ADMIN_API_KEY: string;
  /**
   * Seeds the daily store rotation (core/economy/store.ts). Optional: without
   * it the public DEFAULT_STORE_ROTATION_SEED is used, which lets anyone
   * compute future rotations. Changing it reshuffles today's rotation.
   */
  STORE_ROTATION_SEED?: string;
  /**
   * The tournament host-panel password, "pbkdf2-sha256$<iterations>$<salt
   * b64>$<hash b64>" (core/hostSession.ts; set with
   * scripts/frontliner/setHostPassword.ts). Optional: without it the host
   * panel cannot be unlocked by any account (fail closed); the
   * ADMIN_API_KEY still works.
   */
  HOST_PANEL_PASSWORD_HASH?: string;
}

/** The dev origin cookie routes and redirects also accept when GAME_ENV=dev. */
export const DEV_ORIGIN = "http://localhost:9000";

export function isDev(env: Pick<Env, "GAME_ENV">): boolean {
  return env.GAME_ENV === "dev";
}

/** JWT `iss`, the client's getApiBase(): PUBLIC_ORIGIN + "/papi". */
export function jwtIssuer(env: Pick<Env, "PUBLIC_ORIGIN">): string {
  return env.PUBLIC_ORIGIN.replace(/\/+$/, "") + "/papi";
}

/** JWT `aud`: the bare host. */
export function jwtAudience(env: Pick<Env, "DOMAIN">): string {
  return env.DOMAIN;
}

/** Origins allowed on cookie routes and as OAuth redirect targets. */
export function allowedOrigins(
  env: Pick<Env, "PUBLIC_ORIGIN" | "GAME_ENV" | "EXTRA_ORIGINS">,
): string[] {
  const origins = [new URL(env.PUBLIC_ORIGIN).origin, ...extraOrigins(env)];
  if (isDev(env) && !origins.includes(DEV_ORIGIN)) origins.push(DEV_ORIGIN);
  return origins;
}

/** EXTRA_ORIGINS as origins ("https://host"), malformed entries dropped. */
export function extraOrigins(env: Pick<Env, "EXTRA_ORIGINS">): string[] {
  const out: string[] = [];
  for (const raw of (env.EXTRA_ORIGINS ?? "").split(",")) {
    const v = raw.trim();
    if (v === "") continue;
    try {
      out.push(new URL(v).origin);
    } catch {
      // ignored
    }
  }
  return out;
}

/**
 * Where a page visit on another host of this Worker should go: PUBLIC_ORIGIN
 * with the same path and query, for a top-level browser navigation (GET,
 * Sec-Fetch-Dest: document) to an EXTRA_ORIGINS or www. host. Frames (the
 * CrazyGames iframe sends Sec-Fetch-Dest: iframe), API calls and sockets stay
 * where they are. Null: serve the request as usual.
 */
export function canonicalRedirect(
  req: Request,
  env: Pick<Env, "PUBLIC_ORIGIN" | "EXTRA_ORIGINS">,
): string | null {
  if (req.method !== "GET") return null;
  if (req.headers.get("sec-fetch-dest") !== "document") return null;
  const url = new URL(req.url);
  const primary = new URL(env.PUBLIC_ORIGIN);
  if (url.host === primary.host) return null;
  const known =
    extraOrigins(env).includes(url.origin) ||
    url.host === `www.${primary.host}`;
  if (!known) return null;
  return primary.origin + url.pathname + url.search;
}
