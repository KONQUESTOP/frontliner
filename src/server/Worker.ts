import { GameMode } from "@openfront/engine-api/game/GameTypes";
import { ID, isValidGameID } from "@openfront/engine-api/Schemas";
import { adjustForTeams } from "@openfront/engine-lib/game/TeamAssignment";
import { CloseCode, CloseReason } from "@openfront/shared/CloseCodes";
import { GameEnv } from "@openfront/shared/configuration/Env";
import {
  ClientPlatformSchema,
  HOSTED_LOBBY_AUTO_START_MS,
  MAX_HOSTED_LOBBIES,
  MAX_HOSTED_LOBBY_PLAYERS,
  MIN_HOSTED_LOBBY_AUTO_START_MS,
  MIN_HOSTED_LOBBY_PLAYERS,
  ScheduledPublicGameTypeSchema,
} from "@openfront/shared/WireSchemas";
import {
  CreateGameInputSchema,
  isPrivateGameInput,
} from "@openfront/shared/WorkerSchemas";
import compression from "compression";
import express, { NextFunction, Request, Response } from "express";
import rateLimit from "express-rate-limit";
import http from "http";
import ipAnonymize from "ip-anonymize";
import path from "path";
import { fileURLToPath } from "url";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import { registerAdminBotRoutes } from "./AdminBotRoutes";
import { gameApiCors } from "./GameApiCors";
import { GameManager } from "./GameManager";
import { registerGamePreviewRoute } from "./GamePreviewRoute";
import { GamePhase, type GameServer } from "./GameServer";
import { handlePreJoinMessage, type JoinFlowDeps } from "./JoinFlow";
import { verifyJoin } from "./JoinVerify";
import { getUserMe, verifyClientToken } from "./jwt";
import { boostScheduledLobby } from "./LobbyBoost";
import {
  payForLobbyQueue,
  payForMapBoost,
  queueListedLobby,
} from "./LobbyQueuePayment";
import { logger } from "./Logger";
import { registerPlayerProfileRoute } from "./PlayerProfileRoute";

import { loadGatekeeper } from "./Gatekeeper";
import { createNodeMapPlaylist } from "./MapPlaylistNode";
import { setNoStoreHeaders } from "./NoStoreHeaders";
import { PrivilegeRefresher } from "./PrivilegeRefresher";
import { startRankedCheckinLoops } from "./RankedCheckin";
import { ServerEnv } from "./ServerEnv";
import { SingleplayerPresence } from "./SingleplayerPresence";
import { applyStaticAssetCacheControl } from "./StaticAssetCache";
import { WorkerLobbyService } from "./WorkerLobbyService";
import { initWorkerMetrics } from "./WorkerMetrics";
import { stripWorkerPrefix } from "./WorkerPathPrefix";

const workerId = ServerEnv.workerId() ?? 0;
const log = logger.child({ comp: `w_${workerId}` });

// The WebSocket server's max payload.
const MAX_WEBSOCKET_PAYLOAD_BYTES = 1024 * 1024;
const playlist = createNodeMapPlaylist();

export {
  clampApprovedUsername,
  createAdmissionGuard,
  isSocketClosed,
  resolveJoinVerdict,
  type AdmissionTarget,
  type JoinOutcome,
} from "./JoinFlow";

// Toggle whether a private lobby is visible in the public lobby browser.
// Creator-only; listing requires an active subscription (checked fresh
// against the API) and is limited to one listed lobby per creator.
export function registerListingRoute(opts: {
  app: express.Express;
  gm: GameManager;
  lobbyService: WorkerLobbyService;
  log: typeof log;
}) {
  const { app, gm, lobbyService, log } = opts;

  app.post(
    "/api/game/:id/listing",
    async (req: Request<{ id: string }>, res: Response) => {
      const authHeader = req.headers.authorization;
      if (!authHeader?.startsWith("Bearer ")) {
        return res.status(400).json({ error: "Authorization header required" });
      }
      const token = authHeader.substring("Bearer ".length);
      const auth = await verifyClientToken(token);
      if (auth.type !== "success") {
        return res.status(401).json({ error: "Invalid token" });
      }

      const parsed = z
        .object({
          listed: z.boolean(),
          autoStartMs: z
            .number()
            .int()
            .min(MIN_HOSTED_LOBBY_AUTO_START_MS)
            .max(HOSTED_LOBBY_AUTO_START_MS)
            .optional(),
          maxPlayers: z
            .number()
            .int()
            .min(MIN_HOSTED_LOBBY_PLAYERS)
            .max(MAX_HOSTED_LOBBY_PLAYERS)
            .optional(),
        })
        .safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: z.prettifyError(parsed.error) });
      }
      const { listed, autoStartMs, maxPlayers } = parsed.data;

      const game = gm.game(req.params.id);
      if (game === null) {
        return res.status(404).json({ error: "Game not found" });
      }
      if (!game.isCreator(auth.persistentId)) {
        return res
          .status(403)
          .json({ error: "Only the lobby creator can change its listing" });
      }
      if (game.isPublic() || game.hasStarted()) {
        return res.status(409).json({ error: "Game cannot be listed" });
      }
      // Listing is one-way for the host: players recruited from the lobby
      // browser must not lose the lobby they joined. Only the master delists
      // (duplicate creator / cap overflow).
      if (!listed && game.isListed()) {
        return res.status(409).json({ error: "listing_permanent" });
      }

      if (listed) {
        const preError = getListingEligibilityError(game, maxPlayers);
        if (preError !== null) {
          return res.status(409).json({ error: preError });
        }

        // Dev has no subscription backend; skip the check so the feature is
        // testable locally (same precedent as Turnstile).
        if (ServerEnv.env() !== GameEnv.Dev) {
          const userMe = await getUserMe(token);
          if (userMe.type === "error") {
            log.warn(
              `listing rejected, user me fetch failed: ${userMe.message}`,
              {
                gameID: req.params.id,
              },
            );
            return res.status(403).json({ error: "subscription_required" });
          }
          if (!userMe.response.player.canCreatePublicLobbies) {
            return res.status(403).json({ error: "subscription_required" });
          }
        }

        // Re-verify after the async entitlement check to close the race window
        // where the host could alter lobby settings (e.g. enable host cheats).
        const raceError = getListingEligibilityError(game, maxPlayers);
        if (raceError !== null) {
          return res.status(409).json({ error: raceError });
        }

        const creatorID = game.hashedCreatorID();
        if (
          creatorID !== undefined &&
          lobbyService.creatorHasListedLobby(creatorID, game.id)
        ) {
          return res.status(409).json({ error: "listing_limit_reached" });
        }

        // Cluster-wide cap to prevent listing spam. Approximate here (the
        // broadcast lags by ~1s); the master's cap is the backstop.
        if (lobbyService.hostedLobbyCount() >= MAX_HOSTED_LOBBIES) {
          return res.status(409).json({ error: "listing_full" });
        }
      }

      game.setListed(listed, { autoStartMs, maxPlayers });
      log.info(`lobby listing ${listed ? "enabled" : "disabled"}`, {
        gameID: game.id,
        autoStartMs,
        maxPlayers,
      });
      res.json({ listed });
    },
  );
}

// Worker setup
export async function startWorker() {
  log.info(`Worker starting...`);

  const __filename = fileURLToPath(import.meta.url);
  const __dirname = path.dirname(__filename);

  const app = express();
  app.use(express.json({ limit: "5mb" }));
  const server = http.createServer(app);
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WEBSOCKET_PAYLOAD_BYTES,
  });

  const gatekeeper = await loadGatekeeper(log);
  const gm = new GameManager(log, gatekeeper);

  // Initialize lobby service (handles WebSocket upgrade routing)
  const lobbyService = new WorkerLobbyService(server, wss, gm, log);
  const singleplayerPresence = new SingleplayerPresence();

  setTimeout(
    () => {
      // The ranked loop follows the deployment-active flag the master pushes
      // to this worker (OPE-469): a draining, standby or fenced server keeps
      // the games it has but stops offering new matches.
      startRankedCheckinLoops({
        gm,
        playlist,
        workerId,
        log,
        isActive: () => lobbyService.isDeploymentActive(),
      });
    },
    1000 + Math.random() * 2000,
  );

  if (ServerEnv.otelEnabled()) {
    initWorkerMetrics(gm, lobbyService, singleplayerPresence);
  }

  const privilegeRefresher = new PrivilegeRefresher(
    ServerEnv.jwtIssuer() + "/cosmetics.json",
    ServerEnv.apiKey(),
    ServerEnv.jwtIssuer() + "/reserved_clan_tags",
    log,
  );
  void privilegeRefresher.start();

  // The Node deps of the pre-join flow (JoinFlow.ts): tokens and accounts
  // from the API, this worker's GameManager.
  const joinFlowDeps: JoinFlowDeps = {
    games: gm,
    log,
    workerId,
    workerIndex: (gameID) => ServerEnv.workerIndex(gameID),
    gitCommit: () => ServerEnv.gitCommit(),
    env: () => ServerEnv.env(),
    allowedFlares: () => ServerEnv.allowedFlares(),
    verifyToken: (token) => verifyClientToken(token),
    getUserMe: (token) => getUserMe(token),
    verifyJoin,
    privilege: () => privilegeRefresher.get(),
  };

  // Ahead of everything that can reject a request — the worker-prefix check
  // below and the rate limiter further down — so that a 404 or a 429 still
  // carries the CORS headers. Without them the desktop client sees an opaque
  // CORS failure instead of the real status, which hides the actual fault.
  // Matches both URL shapes because it runs before the prefix is stripped,
  // including a prefix naming a different worker.
  app.use(["/api", /^\/w\d+\/api/], gameApiCors);

  app.use(stripWorkerPrefix(workerId));

  app.set("trust proxy", 3);
  app.use(compression());

  app.use(
    express.static(path.join(__dirname, "../../out"), {
      setHeaders: (res) => {
        applyStaticAssetCacheControl(
          res.setHeader.bind(res),
          res.req.originalUrl,
        );
      },
    }),
  );
  app.use(
    "/maps",
    express.static(path.join(__dirname, "../../static/maps"), {
      maxAge: "1y",
      setHeaders: (res, filePath) => {
        if (filePath.endsWith(".webp")) {
          res.setHeader("Content-Type", "image/webp");
        }
      },
    }),
  );
  app.use(
    rateLimit({
      windowMs: 1000, // 1 second
      max: 20, // 20 requests per IP per second
    }),
  );

  app.use("/api", (_req, res, next) => {
    setNoStoreHeaders(res);
    next();
  });

  // Create a new private game. The worker mints an id that belongs to itself
  // and returns it, so callers don't need to know the sharding. nginx (and the
  // vite dev proxy) randomly route here to spread new games across workers.
  app.post("/api/create_game", async (req, res) => {
    // Identify the creator from their token. Never accept persistentID directly.
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith("Bearer ")) {
      return res
        .status(400)
        .json({ error: "Authorization header required to create a game" });
    }
    const auth = await verifyClientToken(
      authHeader.substring("Bearer ".length),
    );
    if (auth.type !== "success") {
      log.warn(`Invalid creator token: ${auth.message}`);
      return res.status(401).json({ error: "Invalid creator token" });
    }
    const creatorPersistentID = auth.persistentId;

    const parsed = CreateGameInputSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: z.prettifyError(parsed.error) });
    }
    const gc = parsed.data;
    // Only private games are created here. Public games are scheduled by the
    // master over IPC, and singleplayer games run in the browser, never on a
    // game server. An empty body ({}) parses to undefined and gets
    // createGame's private default.
    if (!isPrivateGameInput(gc)) {
      return res
        .status(400)
        .json({ error: "Only private games can be created via this endpoint" });
    }

    // Reuse-lobby flow: ?previous=<gameID> marks this creation as the successor
    // of a finished private game, so its remaining players get told the new id
    // and can hop over without re-sharing a link. The previous game lives on
    // this same worker (callers hit /wX/api/create_game for it), which is also
    // where the successor is minted. Going through this endpoint (instead of a
    // websocket message) keeps game creation behind its rate limits.
    let previousGame: GameServer | null = null;
    if (req.query.previous !== undefined) {
      const prevId = ID.safeParse(req.query.previous);
      if (!prevId.success) {
        return res.status(400).json({ error: "Invalid previous game id" });
      }
      previousGame = gm.game(prevId.data);
      if (previousGame === null) {
        return res.status(404).json({ error: "Previous game not found" });
      }
      if (!previousGame.isCreator(creatorPersistentID)) {
        return res.status(403).json({
          error: "Only the lobby creator can create a successor lobby",
        });
      }
      // Reusing a lobby is a private-lobby feature: a public game's players
      // never opted into following a host to another game.
      if (previousGame.isPublic()) {
        return res
          .status(403)
          .json({ error: "Public games cannot spawn a successor lobby" });
      }
      // Idempotent: a repeat request (e.g. a double click) reuses the already
      // minted successor instead of creating another one.
      const existingId = previousGame.successorLobby();
      const existing = existingId !== null ? gm.game(existingId) : null;
      if (existingId !== null && existing !== null) {
        previousGame.setSuccessorLobby(existingId); // re-broadcast for late joiners
        return res.json({
          ...existing.gameInfo(),
          workerIndex: workerId,
          workerPath: ServerEnv.workerPath(existingId),
        });
      }
      // A recorded successor that no longer exists (already cleaned up) falls
      // through and gets replaced by a fresh lobby.
    }

    const id = ServerEnv.generateGameIdForWorker(workerId);
    if (id === null) {
      log.warn(`Failed to mint game id on worker ${workerId}`);
      return res.status(500).json({ error: "Could not allocate game id" });
    }

    const game = gm.createGame(id, gc, creatorPersistentID);
    if (game === null) {
      log.warn(`cannot create game, id ${id} already exists`);
      return res.status(409).json({ error: "Game ID already exists" });
    }

    // Tell the previous game about its successor: it remembers the id (for
    // idempotency) and broadcasts it to everyone still connected. Done after
    // creation so a failed creation never broadcasts a dead id.
    previousGame?.setSuccessorLobby(id);

    // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
    const clientIP = req.ip || req.socket.remoteAddress || "unknown";
    log.info(
      `Worker ${workerId}: IP ${ipAnonymize(clientIP)} creating private${gc?.gameMode ? ` ${gc.gameMode}` : ""} game with id ${id}, creator: ${creatorPersistentID.substring(0, 8)}...`,
    );
    res.json({
      ...game.gameInfo(),
      workerIndex: workerId,
      workerPath: ServerEnv.workerPath(id),
    });
  });

  registerListingRoute({ app, gm, lobbyService, log });

  // The host of a listed lobby pays (plutonium, charged by the API with the
  // host's token) to put it in the public Special queue, right behind the
  // lobby that's counting down.
  app.post("/api/game/:id/queue", async (req, res) => {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith("Bearer ")) {
      return res.status(400).json({ error: "Authorization header required" });
    }
    const token = authHeader.substring("Bearer ".length);
    const auth = await verifyClientToken(token);
    if (auth.type !== "success") {
      return res.status(401).json({ error: "Invalid token" });
    }

    const game = gm.game(req.params.id);
    if (game === null) {
      return res.status(404).json({ error: "Game not found" });
    }
    const outcome = await queueListedLobby(
      {
        isCreator: (id) => game.isCreator(id),
        isPublic: () => game.isPublic(),
        isListed: () => game.isListed(),
        isQueued: () => game.isQueued(),
        inLobby: () => game.phase() === GamePhase.Lobby && !game.hasStarted(),
        startsAt: () => game.gameInfo().startsAt,
        autoStartAt: () => game.autoStartAt(),
        queueForPublic: () => game.queueForPublic(),
      },
      auth.persistentId,
      // Dev has no payment backend; skip the charge so the feature is
      // testable locally (same precedent as the listing subscription check).
      ServerEnv.env() === GameEnv.Dev
        ? async () => ({ type: "success" })
        : () => payForLobbyQueue(token, game.id),
    );
    if (outcome.status === 502) {
      log.warn("lobby queue payment failed", { gameID: game.id });
    } else if (outcome.status === 200) {
      log.info("lobby queued for public play", { gameID: game.id });
    }
    res.status(outcome.status).json(outcome.body);
  });

  // A player in a scheduled public lobby pays (plutonium, charged by the API
  // with their token) to move it to the front of its queue, right behind the
  // lobby that's counting down.
  app.post("/api/game/:id/boost", async (req, res) => {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith("Bearer ")) {
      return res.status(400).json({ error: "Authorization header required" });
    }
    const token = authHeader.substring("Bearer ".length);
    const auth = await verifyClientToken(token);
    if (auth.type !== "success") {
      return res.status(401).json({ error: "Invalid token" });
    }

    const game = gm.game(req.params.id);
    if (game === null) {
      return res.status(404).json({ error: "Game not found" });
    }
    const queue = ScheduledPublicGameTypeSchema.safeParse(
      game.gameInfo().publicGameType,
    );
    const outcome = await boostScheduledLobby(
      {
        hasConnectedClient: (id) => game.hasConnectedClient(id),
        isScheduledLobby: () =>
          queue.success &&
          game.isPublic() &&
          game.phase() === GamePhase.Lobby &&
          !game.hasStarted(),
        boostBlockedFor: (id) => game.boostBlockedFor(id),
        boostHeldFor: (id) => game.boostHeldFor(id),
        startsAt: () => game.gameInfo().startsAt,
        wouldMoveUp: () =>
          queue.success && lobbyService.boostWouldMove(game.id, queue.data),
        reserveBoost: (id) => game.reserveBoost(id),
        releaseBoost: () => game.releaseBoost(),
        holdBoostForPayer: () => game.holdBoostForPayer(),
        boost: () => game.boost(),
      },
      auth.persistentId,
      // Dev has no payment backend; skip the charge, like the queue route.
      ServerEnv.env() === GameEnv.Dev
        ? async () => ({ type: "success" })
        : () => payForMapBoost(token, game.id),
    );
    if (outcome.status === 502) {
      log.warn("map boost payment failed", { gameID: game.id });
    } else if (outcome.status === 200) {
      log.info("public lobby boosted", { gameID: game.id });
    }
    res.status(outcome.status).json(outcome.body);
  });

  // Singleplayer games run in the browser; the client beats here once a
  // minute so the worker can export how many are in progress (see
  // SingleplayerPresence). The id is client-minted and routes here by hash,
  // exactly like the game socket would.
  app.post("/api/singleplayer/:id/heartbeat", (req, res) => {
    const gameID = req.params.id;
    if (!isValidGameID(gameID)) {
      res.status(400).json({ error: "Invalid game ID" });
      return;
    }
    const platform = ClientPlatformSchema.safeParse(req.body?.platform);
    singleplayerPresence.heartbeat(
      gameID,
      platform.success ? platform.data : "unknown",
    );
    res.status(204).end();
  });

  app.get("/api/game/:id/exists", async (req, res) => {
    const lobbyId = req.params.id;
    res.json({
      exists: gm.game(lobbyId) !== null,
    });
  });

  app.get("/api/game/:id", async (req, res) => {
    const game = gm.game(req.params.id);
    if (game === null) {
      log.info(`lobby ${req.params.id} not found`);
      return res.status(404).json({ error: "Game not found" });
    }
    res.json(game.gameInfo());
  });

  registerGamePreviewRoute({
    app,
    gm,
    workerId,
    log,
    baseDir: __dirname,
  });

  registerPlayerProfileRoute({ app, log, baseDir: __dirname });

  registerAdminBotRoutes({ app, gm, workerId, log });

  // WebSocket handling
  wss.on("connection", (ws: WebSocket, req) => {
    ws.on("message", async (message: Buffer) => {
      await handlePreJoinMessage(ws, getClientIp(req), message, joinFlowDeps);
    });

    ws.on("error", (error: Error) => {
      if ((error as any).code === "WS_ERR_UNEXPECTED_RSV_1") {
        ws.close(CloseCode.ProtocolError, CloseReason.ProtocolError);
      }
    });
    ws.on("close", () => {
      ws.removeAllListeners();
    });
  });

  // The load balancer will handle routing to this server based on path
  const PORT = ServerEnv.workerPortByIndex(workerId);
  server.listen(PORT, () => {
    log.info(`running on http://localhost:${PORT}`);
    log.info(`Handling requests with path prefix /w${workerId}/`);
    // Signal to the master process that this worker is ready
    lobbyService.sendReady(workerId);
    log.info(`signaled ready state to master`);
  });

  // Global error handler
  app.use((err: Error, req: Request, res: Response, next: NextFunction) => {
    log.error(`Error in ${req.method} ${req.path}:`, err);
    res.status(500).json({ error: "An unexpected error occurred" });
  });

  // Process-level error handlers
  process.on("uncaughtException", (err) => {
    log.error(`uncaught exception:`, err);
  });

  process.on("unhandledRejection", (reason, promise) => {
    log.error(`unhandled rejection at:`, promise, "reason:", reason);
  });
}

function getClientIp(req: http.IncomingMessage): string {
  const cfIp = req.headers["cf-connecting-ip"];
  if (typeof cfIp === "string" && cfIp) return cfIp;
  return req.socket.remoteAddress ?? "unknown";
}

// Checks mutable lobby settings that make a lobby ineligible for public listing.
// Evaluated before and after the async subscription check to prevent TOCTOU races.
export function getListingEligibilityError(
  game: GameServer,
  maxPlayers?: number,
): string | null {
  if (game.isPublic() || game.hasStarted()) {
    return "Game cannot be listed";
  }
  if (game.hasJoinWhitelist()) {
    return "listing_whitelist_enabled";
  }
  if (game.hasHostCheats()) {
    return "listing_host_cheats_enabled";
  }
  const cap =
    maxPlayers ?? (game.isListed() ? undefined : game.gameConfig.maxPlayers);
  if (cap !== undefined) {
    const effectiveCap =
      game.gameConfig.gameMode === GameMode.Team
        ? adjustForTeams(cap, game.gameConfig.playerTeams)
        : cap;
    if (effectiveCap <= game.numPlayers()) {
      return "listing_max_players_too_low";
    }
    if (effectiveCap > MAX_HOSTED_LOBBY_PLAYERS) {
      return "listing_max_players_too_high";
    }
  }
  return null;
}
