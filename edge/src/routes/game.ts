// Game routes (docs/Frontliner-Cloudflare.md §5.5), the edge counterpart of
// the Node worker's /api routes in src/server/Worker.ts. Every game is a
// GameRoom Durable Object (idFromName(gameID)); public lobbies are virtual
// until their first join, so a socket or lookup for an id the room does not
// know asks the LobbyDirectory.
//
//   WS   /w0?gameID=<id>                     the game socket
//   POST /api/create_game[?previous=<id>]    private lobby (also under /w0)
//   GET  /api/game/:id, /api/game/:id/exists (also under /w0)
//   POST /api/singleplayer/:id/heartbeat     204, nothing stored
//
// /api/game/:id/{listing,queue,boost} are not routed (404): there are no
// subscriptions or payments on Frontliner.

import { isValidGameID } from "@openfront/engine-api/Schemas";
import { CloseCode, CloseReason } from "@openfront/shared/CloseCodes";
import {
  CreateGameInputSchema,
  isPrivateGameInput,
} from "@openfront/shared/WorkerSchemas";
import { z } from "zod";
import { verifyToken } from "../auth/jwt";
import {
  EDGE_WORKER_PATH,
  gameRoomStub,
  lobbyDirectoryStub,
} from "../core/contracts";
import type { Env } from "../env";
import { roomIp } from "../game/limits";
import { edgeLog, newGameId } from "../game/runtime";
import {
  bearerToken,
  clientIp,
  IsolateRateLimiter,
  json,
  limitByIp,
  type RequestContext,
  type Router,
} from "../http";

const log = edgeLog({ comp: "routes/game" });
const createLimiter = new IsolateRateLimiter(10, 60_000);

/** Accepts the upgrade only to close it with a code the client understands. */
function closedSocket(code: number, reason: string): Response {
  const pair = new WebSocketPair();
  const [client, server] = Object.values(pair);
  server.accept();
  server.close(code, reason);
  return new Response(null, { status: 101, webSocket: client });
}

/** Asks the directory, so an unknown id never wakes a GameRoom (audit #7). */
async function roomExists(env: Env, gameID: string): Promise<boolean> {
  return lobbyDirectoryStub(env).hasRoom(gameID);
}

async function gameSocket(c: RequestContext): Promise<Response> {
  if (c.req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
    return json({ error: "Expected a WebSocket upgrade" }, 426);
  }
  const gameID = c.url.searchParams.get("gameID");
  if (gameID === null || gameID === "") {
    return closedSocket(1008, "gameID required");
  }
  if (!isValidGameID(gameID)) {
    return closedSocket(CloseCode.GameNotFound, CloseReason.GameNotFound);
  }
  // A live room, or a virtual public lobby that gets its room now (first
  // join). Anything else is closed here without waking a GameRoom.
  const ip = roomIp(clientIp(c.req));
  if (!(await lobbyDirectoryStub(c.env).route(gameID, ip))) {
    return closedSocket(CloseCode.GameNotFound, CloseReason.GameNotFound);
  }
  // The room still answers an ended game with GameNotFound.
  return gameRoomStub(c.env, gameID).fetch(c.req);
}

async function createGame(c: RequestContext): Promise<Response> {
  limitByIp(createLimiter, c.req);
  const token = bearerToken(c.req);
  if (token === null) {
    return json(
      { error: "Authorization header required to create a game" },
      400,
    );
  }
  const auth = await verifyToken(c.env, token);
  if (auth.type !== "success") {
    log.warn(`Invalid creator token: ${auth.message}`);
    return json({ error: "Invalid creator token" }, 401);
  }
  if (auth.claims?.role === "banned") {
    return json({ error: "Banned" }, 403);
  }
  const creatorPersistentID = auth.persistentId;

  let body: unknown = {};
  const text = await c.req.text();
  if (text.trim() !== "") {
    try {
      body = JSON.parse(text);
    } catch {
      return json({ error: "Invalid JSON" }, 400);
    }
  }
  const parsed = CreateGameInputSchema.safeParse(body);
  if (!parsed.success) {
    return json({ error: z.prettifyError(parsed.error) }, 400);
  }
  if (!isPrivateGameInput(parsed.data)) {
    return json(
      { error: "Only private games can be created via this endpoint" },
      400,
    );
  }
  // Only the matchmaker makes ranked games: a private lobby that names a
  // rankedType would otherwise be credited and verified as ranked.
  const gc = parsed.data === undefined ? undefined : { ...parsed.data };
  if (gc !== undefined) delete gc.rankedType;

  // Reuse-lobby flow (Worker.ts): ?previous=<gameID> makes the new lobby the
  // successor of the creator's finished private game.
  const previous = c.url.searchParams.get("previous");
  let previousRoom: ReturnType<typeof gameRoomStub> | null = null;
  if (previous !== null) {
    if (!isValidGameID(previous)) {
      return json({ error: "Invalid previous game id" }, 400);
    }
    // Only a live room is asked: an arbitrary id must not wake (and create
    // storage for) a GameRoom the directory never made (audit #7).
    if (!(await roomExists(c.env, previous))) {
      return json({ error: "Previous game not found" }, 404);
    }
    previousRoom = gameRoomStub(c.env, previous);
    const s = await previousRoom.successorFor(creatorPersistentID);
    if (!s.ok) return json({ error: s.error }, s.status);
    if (s.existing !== null) {
      const existing = await gameRoomStub(c.env, s.existing).info();
      if (existing !== null) {
        await previousRoom.setSuccessorLobby(s.existing);
        return json({
          ...existing,
          workerIndex: 0,
          workerPath: EDGE_WORKER_PATH,
        });
      }
    }
  }

  const gameID = newGameId();
  const directory = lobbyDirectoryStub(c.env);
  const claim = await directory.claimPrivateLobby(creatorPersistentID, gameID);
  if (!claim.ok) {
    if (claim.reason === "budget") {
      return json({ error: "Server is at capacity, try again later" }, 503);
    }
    return claim.reason === "open_rooms"
      ? json({ error: "You already have games running" }, 409)
      : json({ error: "You already have an open lobby" }, 409);
  }
  const res = await gameRoomStub(c.env, gameID).init({
    gameID,
    origin: "private",
    gameConfig: gc ?? {},
    creatorPersistentID,
  });
  if (!res.ok) {
    await directory.releasePrivateLobby(gameID);
    log.warn(`cannot create game ${gameID}: ${res.reason}`);
    return res.reason === "exists"
      ? json({ error: "Game ID already exists" }, 409)
      : json({ error: res.message ?? "Invalid game" }, 400);
  }
  if (previousRoom !== null) await previousRoom.setSuccessorLobby(gameID);
  log.info(`creating private game ${gameID}`, {
    creator: creatorPersistentID.substring(0, 8),
  });
  return json({ ...res.info, workerIndex: 0, workerPath: EDGE_WORKER_PATH });
}

async function gameInfo(c: RequestContext): Promise<Response> {
  const gameID = c.params.id;
  if (isValidGameID(gameID)) {
    const info =
      ((await roomExists(c.env, gameID))
        ? await gameRoomStub(c.env, gameID).info()
        : null) ?? (await lobbyDirectoryStub(c.env).lobbyInfo(gameID));
    if (info !== null) return json(info);
  }
  return json({ error: "Game not found" }, 404);
}

async function gameExists(c: RequestContext): Promise<Response> {
  const gameID = c.params.id;
  let exists = false;
  if (isValidGameID(gameID)) {
    exists =
      (await roomExists(c.env, gameID)) ||
      (await lobbyDirectoryStub(c.env).lobbyInfo(gameID)) !== null;
  }
  return json({ exists });
}

function heartbeat(c: RequestContext): Response {
  if (!isValidGameID(c.params.id)) {
    return json({ error: "Invalid game ID" }, 400);
  }
  return new Response(null, { status: 204 });
}

export function register(r: Router): void {
  r.all("/w0", gameSocket);
  for (const prefix of ["", "/w0"]) {
    r.post(`${prefix}/api/create_game`, createGame);
    r.get(`${prefix}/api/game/:id`, gameInfo);
    r.get(`${prefix}/api/game/:id/exists`, gameExists);
    r.post(`${prefix}/api/singleplayer/:id/heartbeat`, heartbeat);
  }
}
