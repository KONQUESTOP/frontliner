// The pre-join half of a game socket: the first frame ("join" or "rejoin")
// is decoded, the client's build and token are checked, the join is screened
// (Turnstile / name check via join_verify), the account is looked up and the
// cosmetics and clan tag are checked, and the client is handed to its game or
// the socket is closed with the matching code. Moved verbatim out of
// Worker.ts so the Cloudflare GameRoom runs the same flow with its own deps
// (in-process token check, D1 user lookup, Turnstile); Worker.ts passes the
// Node ones and behaves exactly as before.

import { MAX_USERNAME_LENGTH } from "@openfront/engine-api/Schemas";
import type { GameID } from "@openfront/engine-api/Schemas";
import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { CloseCode, CloseReason } from "@openfront/shared/CloseCodes";
import { GameEnv } from "@openfront/shared/configuration/Env";
import type { PlayerCardRefs } from "@openfront/shared/PlayerCardSchemas";
import { generateID, replacer } from "@openfront/shared/SharedUtil";
import type {
  ClientMessage,
  LevelBadge,
  ServerErrorMessage,
} from "@openfront/shared/WireSchemas";
import {
  decodeClientMessage,
  encodeServerMessage,
} from "@openfront/shared/ZbinWire";
import ipAnonymize from "ip-anonymize";
import type { Logger } from "winston";
import WebSocket from "ws";
import { censorPlayer } from "./Censor";
import { Client } from "./Client";
import type { JoinResult } from "./GameServer";
import {
  clientAuth,
  isSteamAuthenticated,
  type JoinVerifyMode,
  type JoinVerifyResponse,
  planJoinVerify,
} from "./JoinVerify";
import { userMeFailureClose, type UserMeError } from "./jwt";
import { levelBadgeForPlayer } from "./LevelBadge";
import type { PrivilegeChecker } from "./Privilege";
import { rejoinOrClose, type RejoinGames } from "./Rejoin";

export function clampApprovedUsername(username: string): string {
  return username.length > MAX_USERNAME_LENGTH
    ? username.slice(0, MAX_USERNAME_LENGTH).trim()
    : username;
}

export function isSocketClosed(
  ws: WebSocket | { readyState: number },
): boolean {
  return (
    ws.readyState === WebSocket.CLOSING || ws.readyState === WebSocket.CLOSED
  );
}

export type JoinOutcome =
  | { action: "admit"; username: string; clanTag: string | null }
  | { action: "reject"; reason: string; errorCodes?: string[] };

export function resolveJoinVerdict(
  verdict: JoinVerifyResponse,
  fallback: { username: string; clanTag: string | null },
): JoinOutcome {
  if (verdict.status === "approved") {
    return {
      action: "admit",
      username: clampApprovedUsername(verdict.username),
      clanTag: verdict.clanTag,
    };
  }
  if (verdict.status === "rejected") {
    return {
      action: "reject",
      reason: verdict.reason,
      ...(verdict.errorCodes !== undefined && {
        errorCodes: verdict.errorCodes,
      }),
    };
  }
  return {
    action: "admit",
    username: verdict.identity
      ? clampApprovedUsername(verdict.identity.username)
      : fallback.username,
    clanTag: verdict.identity ? verdict.identity.clanTag : fallback.clanTag,
  };
}

export interface AdmissionTarget {
  markAdmitted(persistentID: string, attemptID?: string): void;
  unmarkAdmitted(persistentID: string, attemptID?: string): void;
  wasAdmitted(persistentID: string): boolean;
  hasEverBeenSeated?(persistentID: string): boolean;
}

export function createAdmissionGuard(
  game: AdmissionTarget | null | undefined,
  persistentId: string,
  isReadmit: boolean,
  attemptId: string = generateID(),
) {
  let admittedThisAttempt = false;

  return {
    markAdmittedIfNeeded(): void {
      if (admittedThisAttempt) return;
      const shouldAdmit = !isReadmit
        ? !game?.wasAdmitted(persistentId)
        : !game?.hasEverBeenSeated?.(persistentId);
      if (shouldAdmit) {
        game?.markAdmitted(persistentId, attemptId);
        admittedThisAttempt = true;
      }
    },
    rollback(): void {
      if (admittedThisAttempt) {
        admittedThisAttempt = false;
        game?.unmarkAdmitted(persistentId, attemptId);
      }
    },
    wasAdmittedThisAttempt: () => admittedThisAttempt,
  };
}

/** The game a join targets, as the join flow sees it (GameServer). */
export interface JoinFlowGame extends AdmissionTarget {
  hasStarted(): boolean;
  hasEnded(): boolean;
  storedIdentity(
    persistentID: string,
  ): { username: string; clanTag: string | null } | null;
}

/** Where the join flow finds games (GameManager on Node, one room on the edge). */
export interface JoinFlowGames extends RejoinGames {
  game(id: GameID): JoinFlowGame | null;
  joinClient(client: Client, gameID: GameID): JoinResult | "not_found";
}

export type TokenCheck =
  | { type: "success"; persistentId: string; claims: Client["claims"] }
  | { type: "error"; message: string };

export interface JoinFlowDeps {
  games: JoinFlowGames;
  log: Logger;
  /** This worker's index, and the index a game id routes to. */
  workerId: number;
  workerIndex: (gameID: GameID) => number;
  /** The build this server runs; a client on another build is refused. */
  gitCommit: () => string;
  env: () => GameEnv;
  /** Flares a player must hold to join (undefined: anyone may join). */
  allowedFlares: () => string[] | undefined;
  /** The join's token (JWT, or a bare persistentID where allowed). */
  verifyToken: (
    token: string,
    ctx: { ip: string; turnstileToken: string | null },
  ) => Promise<TokenCheck>;
  /** The account behind a verified JWT (Node: GET /users/@me). */
  getUserMe: (
    token: string,
    persistentId: string,
  ) => Promise<{ type: "success"; response: UserMeResponse } | UserMeError>;
  /** Turnstile + name screen (Node: the API's join_verify). */
  verifyJoin: (
    ip: string,
    turnstileToken: string | null,
    username: string,
    clanTag: string | null,
    persistentId?: string,
    mode?: JoinVerifyMode,
  ) => Promise<JoinVerifyResponse>;
  privilege: () => PrivilegeChecker;
  /** Called once the game answered a first join (edge: who is an account). */
  onJoinResult?: (client: Client, result: JoinResult | "not_found") => void;
}

/**
 * Handles one frame on a game socket that has not joined yet. The caller
 * attaches it to the socket's "message" event; once the client is in a game,
 * GameServer's own listeners take the socket over.
 */
export async function handlePreJoinMessage(
  ws: WebSocket,
  ip: string,
  message: Uint8Array,
  deps: JoinFlowDeps,
): Promise<void> {
  const log = deps.log;

  try {
    // Every frame is zbin (see ZbinWire.ts). Nothing before join carries a
    // dictionary-mapped id, so this decodes without a context.
    let clientMsg: ClientMessage;
    try {
      clientMsg = decodeClientMessage(message, undefined);
    } catch (e) {
      const error = String(e);
      log.warn("Error decoding client message", error);
      ws.send(
        encodeServerMessage(
          {
            type: "error",
            error,
          } satisfies ServerErrorMessage,
          undefined,
        ),
      );
      ws.close(CloseCode.BadRequest, CloseReason.InvalidMessage);
      return;
    }

    if (clientMsg.type === "ping") {
      // Ignore ping
      return;
    } else if (clientMsg.type !== "join" && clientMsg.type !== "rejoin") {
      log.warn(
        `Invalid message before join: ${JSON.stringify(clientMsg, replacer)}`,
      );
      return;
    }

    // Verify this worker should handle this game. Close loudly: the bare
    // return this replaces left the socket open with no reply, so a
    // misrouted client (stale bundle computing a worker index from an old
    // numWorkers) hung forever instead of being told to reload.
    const expectedWorkerId = deps.workerIndex(clientMsg.gameID);
    if (expectedWorkerId !== deps.workerId) {
      log.warn(
        `Worker mismatch: Game ${clientMsg.gameID} should be on worker ${expectedWorkerId}, but this is worker ${deps.workerId}`,
      );
      ws.close(CloseCode.WrongWorker, CloseReason.WrongWorker);
      return;
    }

    // The sim is deterministic only when every client in a game runs
    // identical code, so a client built from a different commit (e.g. a
    // tab left open across a deploy) would desync the game. Reject it
    // with a typed error the client answers by refreshing. A missing
    // commit means a pre-feature bundle, which is stale by definition.
    // The "desktop" placeholder is exempt: an Electron shell predating
    // OPE-358 injects it no matter how fresh its self-updating bundle is
    // (GameVersion.ts documents the shape as live), so treating it as a
    // mismatch would lock those players out permanently — and the
    // desktop error path is a terminal alert with no retry. The grace
    // dies with the last pre-OPE-358 shell.
    if (
      clientMsg.gitCommit !== deps.gitCommit() &&
      clientMsg.gitCommit !== "desktop"
    ) {
      log.info("rejecting version-mismatched client", {
        gameID: clientMsg.gameID,
        clientCommit: clientMsg.gitCommit,
      });
      ws.send(
        encodeServerMessage(
          {
            type: "error",
            error: "version_mismatch",
            gitCommit: deps.gitCommit(),
          } satisfies ServerErrorMessage,
          undefined,
        ),
      );
      // Normal closure: the typed error above is the whole message. The
      // client latches Normal silently, so nothing stacks on the alert; a
      // 4xxx rejection would pop a generic "connection refused" dialog on
      // top of it, and a retryable code makes it reconnect and loop.
      ws.close(CloseCode.Normal, "Version mismatch");
      return;
    }

    // Verify token signature
    const result = await deps.verifyToken(clientMsg.token, {
      ip,
      turnstileToken:
        clientMsg.type === "join" ? (clientMsg.turnstileToken ?? null) : null,
    });
    if (result.type === "error") {
      log.warn(`Invalid token: ${result.message}`, {
        gameID: clientMsg.gameID,
      });
      ws.close(CloseCode.InternalError, CloseReason.InvalidToken);
      return;
    }
    if (isSocketClosed(ws)) {
      return;
    }
    const { persistentId, claims } = result;

    if (claims?.role === "banned") {
      ws.close(CloseCode.Banned, CloseReason.Banned);
      return;
    }

    if (clientMsg.type === "rejoin") {
      log.info("rejoining game", {
        gameID: clientMsg.gameID,
        persistentID: persistentId,
      });
      rejoinOrClose(
        deps.games,
        log,
        deps.workerId,
        ws,
        persistentId,
        clientMsg.gameID,
        clientMsg.lastTurn,
      );
      return;
    }

    // Basic local screen as the fallback identity for the paths
    // join_verify doesn't cover: Dev and API failure (fail-open joins).
    // An approved join_verify overwrites it with the API's display-ready
    // pair below.
    let { username, clanTag } = censorPlayer(
      clientMsg.username,
      clientMsg.clanTag ?? null,
    );

    // Gate the join and screen the display name in one API call: status
    // is the Turnstile verdict, and the response carries the
    // display-ready (username, clanTag) pair, so a banned name is never
    // visible — not even in the lobby. The API handles three modes:
    // - `token`: Turnstile siteverify + name check (first joins with a
    //   token; an approved account join also issues/refreshes a 6h pass).
    // - `pass`: checks for an active 6h Turnstile pass for
    //   `(persistentId, ip)` + name check (signed-in account first joins
    //   that omit a token).
    // - `readmit`: name check alone (Steam-authenticated first joins, and
    //   already-admitted reconnects whose single-use token was already
    //   redeemed).
    // Re-admits only call out when the verdict could matter (pre-start,
    // with a changed identity); otherwise the reconnect proceeds with
    // zero API calls, keeping mass reconnects at game start off the
    // API. Runs before the rejoin attempt so a pre-start identity
    // change on refresh is screened before it is applied.
    let verifySkipped = false;
    const game = deps.games.game(clientMsg.gameID);
    const isReadmit = game?.wasAdmitted(persistentId) ?? false;
    const admissionGuard = createAdmissionGuard(game, persistentId, isReadmit);
    if (deps.env() !== GameEnv.Dev) {
      const stored = game?.storedIdentity(persistentId) ?? null;
      const steamAuthed = isSteamAuthenticated(claims);
      const accountAuthed = clientAuth(claims) === "account";
      // SECURITY: the reject/skip/verify split (first joins must
      // present a token, Steam auth, or an eligible account pass; only
      // re-admits may skip) lives in planJoinVerify — see its doc comment.
      // Null-token first joins are sanctioned only for Steam-authenticated
      // joins (mode "readmit": signed provider="steam" claim stands in for
      // the bot check, name check still runs) and account-authenticated
      // joins (mode "pass": API verifies an active 6h pass for
      // persistentId + ip and runs the name check).
      const plan = planJoinVerify({
        isReadmit,
        gameStarted: game?.hasStarted() ?? false,
        turnstileToken: clientMsg.turnstileToken ?? null,
        identityUnchanged:
          stored !== null &&
          stored.username === clientMsg.username &&
          stored.clanTag === (clientMsg.clanTag ?? null),
        steamAuthed,
        accountAuthed,
      });
      if (steamAuthed && !isReadmit) {
        log.info(
          "Steam-authed join: skipping Turnstile siteverify (name check still runs)",
          { persistentID: persistentId, gameID: clientMsg.gameID },
        );
      }
      if (plan.action === "reject") {
        log.warn("Unauthorized: missing Turnstile token", {
          persistentID: persistentId,
          gameID: clientMsg.gameID,
        });
        ws.close(CloseCode.Unauthorized, CloseReason.TurnstileFailed);
        return;
      }
      if (plan.action === "verify") {
        if (plan.mode === "pass") {
          log.info("Account-authed join: verifying 6h Turnstile pass", {
            persistentID: persistentId,
            gameID: clientMsg.gameID,
          });
        }
        const verdict = await deps.verifyJoin(
          ip,
          plan.token,
          clientMsg.username,
          clientMsg.clanTag ?? null,
          persistentId,
          plan.mode,
        );
        if (verdict.status === "approved" || verdict.status === "error") {
          admissionGuard.markAdmittedIfNeeded();
        }
        if (isSocketClosed(ws)) {
          return;
        }
        const resolved = resolveJoinVerdict(verdict, {
          username,
          clanTag,
        });
        if (resolved.action === "reject") {
          log.warn("Unauthorized: Turnstile token rejected", {
            persistentID: persistentId,
            gameID: clientMsg.gameID,
            mode: plan.mode,
            reason: resolved.reason,
            ...(resolved.errorCodes !== undefined && {
              errorCodes: resolved.errorCodes,
            }),
          });
          ws.close(
            CloseCode.Unauthorized,
            plan.mode === "pass"
              ? CloseReason.TurnstilePassRequired
              : CloseReason.TurnstileFailed,
          );
          return;
        }
        username = resolved.username;
        clanTag = resolved.clanTag;

        if (verdict.status === "error") {
          const fields = {
            persistentID: persistentId,
            gameID: clientMsg.gameID,
            reason: verdict.reason,
          };
          if (verdict.degraded) {
            log.warn("join_verify degraded", fields);
          } else {
            log.error("join_verify error", fields);
          }
        }
      } else {
        verifySkipped = true;
      }
    }

    // Try to reconnect an existing client (e.g., page refresh) with the
    // screened identity — before the game starts, a refresh under a new
    // name updates the displayed identity like a fresh join would. When
    // the verify was skipped, no identity update is passed: the stored
    // identity was screened at admission and must not be clobbered by
    // the coarser local fallback.
    // If successful, skip the rest of the join authorization.
    let identityUpdate = verifySkipped ? undefined : { username, clanTag };
    // Clan membership is only resolved on the full join path below, so a
    // refresh may not switch to a registered clan's tag: it keeps the tag
    // it was admitted with (otherwise a rejoin could wear any clan's tag).
    if (
      identityUpdate !== undefined &&
      deps.privilege().resolveClanTag(identityUpdate.clanTag, []).dropped
    ) {
      identityUpdate = {
        username,
        clanTag: game?.storedIdentity(persistentId)?.clanTag ?? null,
      };
    }
    if (
      deps.games.rejoinClient(
        ws,
        persistentId,
        clientMsg.gameID,
        0,
        identityUpdate,
      )
    ) {
      return;
    }

    let flares: string[] | undefined;
    let publicId: string | undefined;
    let friends: string[] = [];
    let ownedClanTags: string[] = [];
    let trusted = false;
    let levelBadge: LevelBadge | undefined;
    let cardRefs: PlayerCardRefs | null | undefined;

    const allowedFlares = deps.allowedFlares();
    if (claims === null) {
      if (allowedFlares !== undefined) {
        log.warn("Unauthorized: Anonymous user attempted to join game");
        admissionGuard.rollback();
        ws.close(CloseCode.Unauthorized, CloseReason.LoginRequired);
        return;
      }
    } else {
      // Verify token and get player permissions
      const result = await deps.getUserMe(clientMsg.token, persistentId);
      if (result.type === "error") {
        log.warn(`Unauthorized: ${result.message}`, {
          persistentID: persistentId,
          gameID: clientMsg.gameID,
        });
        const { code, reason } = userMeFailureClose(result);
        admissionGuard.rollback();
        ws.close(code, reason);
        return;
      }
      if (isSocketClosed(ws)) {
        return;
      }
      flares = result.response.player.flares;
      publicId = result.response.player.publicId;
      friends = result.response.player.friends;
      ownedClanTags = result.response.player.clans?.map((c) => c.tag) ?? [];
      trusted = result.response.player.trustTier === "trusted";
      // Display-only: the roster badge comes from this lookup alone, never
      // from the join message. None when the player hides their level.
      levelBadge = levelBadgeForPlayer(result.response.player);
      cardRefs = result.response.player.card;

      if (allowedFlares !== undefined) {
        const allowed =
          allowedFlares.length === 0 ||
          allowedFlares.some((f) => flares?.includes(f));
        if (!allowed) {
          log.warn(
            "Forbidden: player without an allowed flare attempted to join game",
          );
          admissionGuard.rollback();
          ws.close(CloseCode.Forbidden, CloseReason.Forbidden);
          return;
        }
      }
    }

    // Enforce clan tag ownership: a player can wear a tag only if they're
    // a member; a real clan they're not in (or an unverifiable tag) is
    // dropped to prevent impersonation. Fictional tags pass through.
    const resolution = deps.privilege().resolveClanTag(clanTag, ownedClanTags);
    if (resolution.dropped) {
      log.warn("Dropped clan tag: player is not a member", {
        persistentID: persistentId,
        gameID: clientMsg.gameID,
        clanTag,
      });
    }
    const resolvedClanTag = resolution.tag;

    const cosmeticResult = deps
      .privilege()
      .isAllowed(flares ?? [], clientMsg.cosmetics ?? {});

    if (cosmeticResult.type === "forbidden") {
      log.warn(`Forbidden: ${cosmeticResult.reason}`, {
        persistentID: persistentId,
        gameID: clientMsg.gameID,
      });
      admissionGuard.rollback();
      ws.close(CloseCode.Forbidden, CloseReason.CosmeticsForbidden);
      return;
    }

    // Create client and add to game
    const client = new Client(
      generateID(),
      persistentId,
      claims,
      claims?.role ?? null,
      flares,
      ip,
      username,
      resolvedClanTag,
      ws,
      cosmeticResult.cosmetics,
      publicId,
      friends,
      clientMsg.spectator === true,
      trusted,
      clientMsg.platform,
      clientMsg.device,
      levelBadge,
      deps.privilege().resolveCard(flares ?? [], cardRefs, publicId),
    );

    const joinResult = deps.games.joinClient(client, clientMsg.gameID);
    deps.onJoinResult?.(client, joinResult);
    if (joinResult !== "joined" && joinResult !== "redirected") {
      admissionGuard.rollback();
    }

    if (joinResult === "not_found") {
      log.info(`game ${clientMsg.gameID} not found on worker ${deps.workerId}`);
      ws.close(CloseCode.GameNotFound, CloseReason.GameNotFound);
    } else if (joinResult === "kicked") {
      log.warn(`kicked client tried to join game ${clientMsg.gameID}`, {
        gameID: clientMsg.gameID,
        workerId: deps.workerId,
      });
      ws.close(CloseCode.GameClosed, CloseReason.CannotJoin);
    } else if (joinResult === "not_allowlisted") {
      log.info(`client not whitelisted for game ${clientMsg.gameID}`, {
        gameID: clientMsg.gameID,
        workerId: deps.workerId,
      });
      ws.close(CloseCode.Forbidden, CloseReason.NotAllowlisted);
    } else if (joinResult === "not_trusted") {
      log.info(`untrusted client tried to join game ${clientMsg.gameID}`, {
        gameID: clientMsg.gameID,
        workerId: deps.workerId,
      });
      ws.close(CloseCode.Forbidden, CloseReason.NotTrusted);
    } else if (joinResult === "redirected") {
      // Normal, not a rejection code: the game already sent this client
      // where to go, and Normal is the client's silent branch, so no
      // dialog appears while it navigates.
      log.info("client redirected to a pool sibling", {
        gameID: clientMsg.gameID,
        workerId: deps.workerId,
      });
      ws.close(CloseCode.Normal, CloseReason.PoolRedirect);
    } else if (joinResult === "ended") {
      log.info(`client tried to join ended game ${clientMsg.gameID}`, {
        gameID: clientMsg.gameID,
        workerId: deps.workerId,
      });
      ws.close(CloseCode.GameNotFound, CloseReason.GameEnded);
    } else if (joinResult === "rejected") {
      log.info(`client rejected from game ${clientMsg.gameID}`, {
        gameID: clientMsg.gameID,
        workerId: deps.workerId,
      });
      ws.close(CloseCode.LobbyFull, CloseReason.LobbyFull);
    } else if (joinResult === "started") {
      log.info(`client joined game ${clientMsg.gameID} after it started`, {
        gameID: clientMsg.gameID,
        workerId: deps.workerId,
      });
      ws.close(CloseCode.GameStarted, CloseReason.GameStarted);
    }

    // Handle other message types
  } catch (error) {
    ws.close(CloseCode.InternalError, CloseReason.InternalError);
    log.warn(
      `error handling websocket message for ${ipAnonymize(ip)}: ${error}`.substring(
        0,
        250,
      ),
    );
  }
}
