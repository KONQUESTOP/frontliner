// Lobby sockets (docs/Frontliner-Cloudflare.md §5.5, §7.4, §7.5): the public
// lobby feed goes to the singleton LobbyDirectory, the ranked queue to the
// Matchmaking DO of its mode. Both are plain stub.fetch forwards of the
// upgrade; the DOs accept with the hibernation API.

import {
  lobbyDirectoryStub,
  MATCHMAKING_QUEUES,
  type MatchmakingQueue,
  matchmakingStub,
} from "../core/contracts";
import { json, type RequestContext, type Router } from "../http";

function isUpgrade(req: Request): boolean {
  return req.headers.get("upgrade")?.toLowerCase() === "websocket";
}

async function lobbies(c: RequestContext): Promise<Response> {
  if (!isUpgrade(c.req)) {
    return json({ error: "Expected a WebSocket upgrade" }, 426);
  }
  return lobbyDirectoryStub(c.env).fetch(c.req);
}

async function matchmakingJoin(c: RequestContext): Promise<Response> {
  if (!isUpgrade(c.req)) {
    return json({ error: "Expected a WebSocket upgrade" }, 426);
  }
  const mode = c.url.searchParams.get("mode");
  if (!MATCHMAKING_QUEUES.includes(mode as MatchmakingQueue)) {
    return json({ code: "invalid_mode" }, 400);
  }
  return matchmakingStub(c.env, mode as MatchmakingQueue).fetch(c.req);
}

export function register(r: Router): void {
  r.all("/w0/lobbies", lobbies);
  r.all("/lobbies", lobbies);
  r.get("/papi/matchmaking/join", matchmakingJoin);
}
