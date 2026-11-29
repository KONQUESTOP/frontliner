// The per-second housekeeping of one game, and the config every new game
// starts from. Shared by the Node GameManager (one loop over every game on
// the worker) and the Cloudflare GameRoom (one game per Durable Object), so
// both start, cancel and end games the same way. No Node imports.

import {
  Difficulty,
  GameMapSize,
  GameMapType,
  GameMode,
  GameType,
} from "@openfront/engine-api/game/GameTypes";
import type { GameConfig } from "@openfront/engine-api/Schemas";
import type { Logger } from "winston";
import { GamePhase, type GameServer } from "./GameServer";

// Clients get this long between prestart (load the map) and start.
export const PRESTART_DELAY_MS = 2000;

/** The defaults a created game's config is merged over. */
export function createGameConfig(
  gameConfig: Partial<GameConfig> | undefined,
): GameConfig {
  return {
    donateGold: false,
    donateTroops: false,
    gameMap: GameMapType.World,
    gameType: GameType.Private,
    gameMapSize: GameMapSize.Normal,
    difficulty: Difficulty.Easy,
    nations: "default",
    infiniteGold: false,
    infiniteTroops: false,
    maxTimerValue: undefined,
    instantBuild: false,
    randomSpawn: false,
    gameMode: GameMode.FFA,
    bots: 400,
    disabledUnits: [],
    ...gameConfig,
  };
}

/**
 * One housekeeping pass over a game, run once a second. Returns "finished"
 * once the game is over (end() has been called; drop it), else "active".
 */
export function tickGame(
  game: GameServer,
  log: Pick<Logger, "debug" | "info" | "error">,
  schedule: (fn: () => void, ms: number) => unknown = setTimeout,
): "active" | "finished" {
  const id = game.id;
  game.pruneStaleClients();
  const phase = game.phase();
  if (phase === GamePhase.Lobby) {
    game.maybeAutoStartListed();
  }
  if (phase === GamePhase.Active) {
    // A matchmade game missing a player at the start deadline is
    // cancelled instead of started short-handed.
    if (!game.hasStarted() && !game.cancelShortHandedMatch()) {
      // Never start a game nobody is connected to. A lobby that filled up
      // and then emptied reports Active (reaching maxPlayers takes it out
      // of the Lobby phase), and the reap in phase() holds off until the
      // ping clock goes quiet — so without this it would prestart and
      // start with an empty roster, emitting a playerless match_started
      // and running turns for nobody until the reaper caught up.
      if (game.numClients() === 0) {
        // Debug, not info: this fires on every tick until the reaper
        // runs, which on idle staging previews was ~700k lines a day.
        log.debug("not starting game, no clients connected", {
          gameID: id,
        });
      } else {
        // Prestart tells clients to start loading the game.
        game.prestart();
        // Start game on delay to allow time for clients to connect.
        schedule(() => {
          try {
            // The roster can empty inside the delay, and start() does not
            // check: it would emit a playerless match_started and run
            // turns for nobody. Held rather than cancelled, because a
            // socket that just closed is often reconnecting.
            if (game.numClients() === 0) {
              game.deferStart();
              return;
            }
            game.start();
          } catch (error) {
            log.error(`error starting game ${id}: ${error}`);
          }
        }, PRESTART_DELAY_MS);
      }
    } else {
      // A start held because the roster was momentarily empty runs as
      // soon as anyone is back. No-op for every other running game.
      game.resumeDeferredStart();
    }
  }

  if (phase === GamePhase.Finished) {
    // The expected end of a game that hit the cap, not a fault.
    if (game.pastMaxDuration()) {
      log.info("game past max duration", { gameID: id });
    }
    game.end().catch((error) => {
      log.error(`error ending game ${id}: ${error}`);
    });
    return "finished";
  }
  return "active";
}
