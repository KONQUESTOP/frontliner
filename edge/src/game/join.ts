// The edge deps of the reused pre-join flow (src/server/JoinFlow.ts, §4.5):
// tokens are checked in-process (verifyToken), the account comes from D1
// (buildUserMe), Turnstile is checked with siteverify and remembered as a 6 h
// join pass, and the PrivilegeChecker is the bundled catalog plus D1's clan
// tags. Everything else (version check, rejoin, the reject/skip/verify plan,
// cosmetics, clan-tag impersonation, the close codes) is the Node code.
//
// Guests (a bare UUID token): accepted as today in dev. In staging and prod
// only after Turnstile passes, never when the UUID is an account's id, and a
// guest is never credited (the room passes only JWT-authenticated clients to
// ingest). A guest who already holds a seat may reconnect with the same UUID.

import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { GameEnv } from "@openfront/shared/configuration/Env";
import { censorPlayer } from "src/server/Censor";
import type { Client } from "src/server/Client";
import type { JoinResult } from "src/server/GameServer";
import type {
  JoinFlowDeps,
  JoinFlowGames,
  TokenCheck,
} from "src/server/JoinFlow";
import type { JoinVerifyResponse } from "src/server/JoinVerify";
import type { UserMeError } from "src/server/jwt";
import { verifyToken } from "../auth/jwt";
import { EDGE_WORKER_PATH, type EdgePrivilegeChecker } from "../core/contracts";
import { buildUserMe } from "../core/userMe";
import type { Env } from "../env";
import { hashIp } from "../http";
import { edgeLog, gameEnvOf } from "./runtime";

export const TURNSTILE_SITEVERIFY_URL =
  "https://challenges.cloudflare.com/turnstile/v0/siteverify";
/** How long an account's passed Turnstile check covers its joins from one IP. */
export const JOIN_PASS_MS = 6 * 60 * 60 * 1000;
const SITEVERIFY_TIMEOUT_MS = 3000;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type SiteverifyResult = "ok" | "rejected" | "error";

/**
 * Bot accounts (users.is_bot) this isolate saw join with a valid JWT. A bot
 * is exempt from the per-IP seat cap (GameServer seatExempt) and the
 * Turnstile join pass: the bots run from one machine and cannot solve
 * Turnstile. Only an account JWT whose D1 row says is_bot = 1 adds an id.
 */
const botAccounts = new Set<string>();

/** True when `persistentId` is a bot account that joined with its JWT. */
export function isBotAccount(persistentId: string | undefined): boolean {
  return persistentId !== undefined && botAccounts.has(persistentId);
}

/** The room-side hooks the join flow needs. */
export interface EdgeJoinRoom {
  games: JoinFlowGames;
  /** True when this persistentID holds a guest seat in the room (reconnect). */
  hasGuestSeat(persistentId: string): boolean;
  onJoinResult(client: Client, result: JoinResult | "not_found"): void;
}

export interface EdgeJoinOptions {
  fetchFn?: typeof fetch;
  now?: () => number;
}

/**
 * Cloudflare's siteverify. A timeout or network failure is "error": the join
 * fails open, as join_verify does today when the API is unreachable.
 */
export async function siteverify(
  env: Pick<Env, "TURNSTILE_SECRET">,
  token: string,
  ip: string,
  fetchFn: typeof fetch = fetch,
): Promise<SiteverifyResult> {
  try {
    const body = new FormData();
    body.set("secret", env.TURNSTILE_SECRET);
    body.set("response", token);
    if (ip !== "unknown") body.set("remoteip", ip);
    const res = await fetchFn(TURNSTILE_SITEVERIFY_URL, {
      method: "POST",
      body,
      signal: AbortSignal.timeout(SITEVERIFY_TIMEOUT_MS),
    });
    if (!res.ok) return "error";
    const data = (await res.json()) as { success?: unknown };
    return data.success === true ? "ok" : "rejected";
  } catch {
    return "error";
  }
}

/**
 * The JoinFlowDeps for one socket. Per socket because a Turnstile token is
 * single-use: the guest check and the join plan may both need its verdict,
 * so it is verified once and remembered here.
 */
export function edgeJoinDeps(
  env: Env,
  room: EdgeJoinRoom,
  privilege: EdgePrivilegeChecker,
  opts: EdgeJoinOptions = {},
): JoinFlowDeps {
  const fetchFn = opts.fetchFn ?? fetch;
  const now = opts.now ?? Date.now;
  const verdicts = new Map<string, Promise<SiteverifyResult>>();
  const turnstile = (token: string, ip: string) => {
    let v = verdicts.get(token);
    if (v === undefined) {
      v = siteverify(env, token, ip, fetchFn);
      verdicts.set(token, v);
    }
    return v;
  };
  // persistentIds this socket proved with an account JWT.
  const accounts = new Set<string>();
  const dev = gameEnvOf(env) === GameEnv.Dev;

  const checkToken = async (
    token: string,
    ctx: { ip: string; turnstileToken: string | null },
  ): Promise<TokenCheck> => {
    if (UUID_RE.test(token)) {
      if (dev) return verifyToken(env, token);
      const persistentId = token.toLowerCase();
      if (!room.hasGuestSeat(persistentId)) {
        if (ctx.turnstileToken === null || ctx.turnstileToken === "") {
          return { type: "error", message: "guest join requires Turnstile" };
        }
        if ((await turnstile(ctx.turnstileToken, ctx.ip)) === "rejected") {
          return { type: "error", message: "guest Turnstile rejected" };
        }
      }
      // A guest may never sit in an account's seat.
      const owner = await env.DB.prepare(
        `SELECT 1 AS x FROM users WHERE id = ?`,
      )
        .bind(persistentId)
        .first();
      if (owner !== null) {
        return {
          type: "error",
          message: "persistent ID belongs to an account",
        };
      }
      return verifyToken(env, token, { allowGuestUuid: true });
    }
    const res = await verifyToken(env, token);
    if (res.type !== "success" || res.claims === null) return res;
    // The JWT is up to 15 minutes old: the current role and deletion decide.
    const row = await env.DB.prepare(
      `SELECT role, deleted_at, is_bot FROM users WHERE id = ?`,
    )
      .bind(res.persistentId)
      .first<{ role: string; deleted_at: number | null; is_bot: number }>();
    if (row === null || row.deleted_at !== null) {
      return { type: "error", message: "unknown account" };
    }
    accounts.add(res.persistentId);
    if (row.is_bot === 1) botAccounts.add(res.persistentId);
    else botAccounts.delete(res.persistentId);
    if (row.role === "banned" && res.claims.role !== "banned") {
      return { ...res, claims: { ...res.claims, role: "banned" } };
    }
    return res;
  };

  const getUserMe = async (
    _token: string,
    persistentId: string,
  ): Promise<{ type: "success"; response: UserMeResponse } | UserMeError> => {
    try {
      const me = await buildUserMe(env.DB, persistentId, { now: now() });
      if (me === null) {
        return { type: "error", status: 401, message: "unknown account" };
      }
      return { type: "success", response: me };
    } catch (e) {
      return { type: "error", message: `user lookup failed: ${e}` };
    }
  };

  const verifyJoin = async (
    ip: string,
    turnstileToken: string | null,
    username: string,
    clanTag: string | null,
    persistentId?: string,
    mode?: "token" | "pass" | "readmit",
  ): Promise<JoinVerifyResponse> => {
    // The name check is the local screen (Censor.ts) on the edge.
    const identity = censorPlayer(username, clanTag);
    const approved: JoinVerifyResponse = {
      status: "approved",
      username: identity.username,
      clanTag: identity.clanTag,
    };
    if (mode === "readmit") return approved;
    const isAccount = persistentId !== undefined && accounts.has(persistentId);
    const ipHash = await hashIp(env, ip);
    if (mode === "pass") {
      if (!isAccount) return { status: "rejected", reason: "no_pass" };
      if (isBotAccount(persistentId)) return approved;
      const pass = await env.DB.prepare(
        `SELECT expires_at FROM join_passes WHERE user_id = ? AND ip_hash = ? AND expires_at > ?`,
      )
        .bind(persistentId, ipHash, now())
        .first();
      return pass !== null
        ? approved
        : { status: "rejected", reason: "no_pass" };
    }
    if (turnstileToken === null || turnstileToken === "") {
      return { status: "rejected", reason: "missing_token" };
    }
    const verdict = await turnstile(turnstileToken, ip);
    if (verdict === "rejected") {
      return { status: "rejected", reason: "turnstile_rejected" };
    }
    if (verdict === "error") {
      return {
        status: "error",
        reason: "siteverify unreachable",
        degraded: false,
        identity,
      };
    }
    if (isAccount) {
      await env.DB.prepare(
        `INSERT INTO join_passes (user_id, ip_hash, expires_at) VALUES (?, ?, ?)
         ON CONFLICT (user_id, ip_hash) DO UPDATE SET expires_at = excluded.expires_at`,
      )
        .bind(persistentId, ipHash, now() + JOIN_PASS_MS)
        .run();
    }
    return approved;
  };

  return {
    games: room.games,
    log: edgeLog({ comp: EDGE_WORKER_PATH }),
    workerId: 0,
    workerIndex: () => 0,
    gitCommit: () => env.GIT_COMMIT,
    env: () => gameEnvOf(env),
    allowedFlares: () => undefined,
    verifyToken: checkToken,
    getUserMe,
    verifyJoin,
    privilege: () => privilege,
    onJoinResult: (client, result) => room.onJoinResult(client, result),
  };
}
