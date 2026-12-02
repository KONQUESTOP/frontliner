// The Frontliner Worker (docs/Frontliner-Cloudflare.md §2). Static assets are
// served by Workers Static Assets without invoking this code; only the
// run_worker_first paths (/papi/*, /api/*, /w0, /w0/*, /lobbies) reach it.

import { ApiErrorCode } from "@openfront/shared/FrontlinerApiSchemas";
import { register as frameAuth } from "./auth/frameSession";
import { runCron } from "./cron";
import { withEmbedFraming } from "./embedFraming";
import { canonicalRedirect, type Env } from "./env";
import { clientIp, error, ipLimitKey, json, Router } from "./http";
import { register as admin } from "./routes/admin";
import { register as auth } from "./routes/auth";
import { register as clans } from "./routes/clans";
import { register as dev } from "./routes/dev";
import { register as economy } from "./routes/economy";
import { register as friends } from "./routes/friends";
import { register as game } from "./routes/game";
import { register as lobby } from "./routes/lobby";
import { register as party } from "./routes/party";
import { register as profile } from "./routes/profile";
import { register as stats } from "./routes/stats";
import { register as tournaments } from "./routes/tournaments";
import { register as verifier } from "./routes/verifier";

export { GameRoom } from "./game/GameRoom";
export { LobbyDirectory } from "./lobby/LobbyDirectory";
export { Matchmaking } from "./lobby/Matchmaking";
export { PartyRoom } from "./party/PartyRoom";
export { UserInbox } from "./party/UserInbox";

/** All routes, mounted once per isolate. Order: specific modules first. */
export const router = new Router();
for (const mount of [
  auth,
  // Sign-in for the game framed by another site (itch.io, GameMonetize).
  frameAuth,
  // Before profile: the /papi/friends* paths are new (round 2).
  friends,
  profile,
  economy,
  stats,
  admin,
  verifier,
  clans,
  tournaments,
  party,
  dev,
  lobby,
  game,
]) {
  mount(router);
}

/**
 * The per-IP edge limit (audit #12): false when this IP is over
 * EDGE_RATE_LIMIT. Fails open when the binding is missing or errors, so a
 * limiter outage never takes the site down.
 */
export async function withinEdgeLimit(
  req: Request,
  env: Env,
): Promise<boolean> {
  try {
    const { success } = await env.EDGE_RATE_LIMIT.limit({
      key: ipLimitKey(clientIp(req)),
    });
    return success;
  } catch {
    return true;
  }
}

function isWorkerPath(pathname: string): boolean {
  return (
    pathname.startsWith("/papi/") ||
    pathname === "/papi" ||
    pathname.startsWith("/api/") ||
    pathname === "/w0" ||
    pathname.startsWith("/w0/") ||
    pathname === "/lobbies"
  );
}

export default {
  async fetch(
    req: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    // First, before any D1 query or Durable Object call: a flood from one IP
    // costs one cheap 429 per request (wrangler.toml, audit #12).
    if (!(await withinEdgeLimit(req, env))) {
      return error(429, ApiErrorCode.RateLimited);
    }
    const canonical = canonicalRedirect(req, env);
    if (canonical !== null) return Response.redirect(canonical, 301);
    const url = new URL(req.url);
    if (url.pathname === "/api/health") {
      return json({ ok: true });
    }
    const res = await router.handle(req, env, ctx);
    if (res !== null) return res;
    if (isWorkerPath(url.pathname)) return error(404, "not_found");
    // Page paths reach the Worker for the canonical-host redirect and for
    // framing by GameMonetize's partner sites (run_worker_first "/",
    // "/index.html", "/game/*"; embedFraming.ts); serve them as assets.
    // Also reached for paths outside run_worker_first (e.g. wrangler dev
    // without an assets match): hand over to the static assets.
    return withEmbedFraming(req, await env.ASSETS.fetch(req));
  },

  async scheduled(
    controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    await runCron(controller, env, ctx);
  },
} satisfies ExportedHandler<Env>;
