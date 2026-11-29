// Small pieces the game Durable Objects share: the GameEnv mapping, the edge
// logger, the edge MapPlaylist (land tiles from the generated table), game
// ids, and the group token. Nothing here touches D1.

import type { GameMapType } from "@openfront/engine-api/game/GameTypes";
import { GameEnv } from "@openfront/shared/configuration/Env";
import { generateGameID } from "@openfront/shared/SharedUtil";
import { MapPlaylist } from "src/server/MapPlaylist";
import type { Logger } from "winston";
import { EDGE_INSTANCE_LETTER } from "../core/contracts";
import type { Env } from "../env";
import landTiles from "../generated/landTiles.json";
import { edgeLogger } from "../shim/winston";

/** GAME_ENV as the reused server code reads it ("staging" is Preprod). */
export function gameEnvOf(env: Pick<Env, "GAME_ENV">): GameEnv {
  switch (env.GAME_ENV) {
    case "dev":
      return GameEnv.Dev;
    case "staging":
      return GameEnv.Preprod;
    default:
      return GameEnv.Prod;
  }
}

/**
 * The edge's console logger, typed as the winston Logger the reused server
 * code takes (it uses only info/warn/error/debug/child).
 */
export function edgeLog(meta: Record<string, unknown> = {}): Logger {
  return edgeLogger.child(meta) as unknown as Logger;
}

const LAND_TILES = landTiles as Record<string, number>;

/** Unknown maps get the same fallback MapLandTiles.ts uses on a read error. */
export async function edgeMapLandTiles(map: GameMapType): Promise<number> {
  return LAND_TILES[map] ?? 1_000_000;
}

export function edgePlaylist(): MapPlaylist {
  return new MapPlaylist({
    getMapLandTiles: edgeMapLandTiles,
    log: edgeLogger.child({ comp: "playlist" }),
  });
}

/** A new game id under the edge's instance letter (routes to /w0). */
export function newGameId(): string {
  return generateGameID(EDGE_INSTANCE_LETTER);
}

/** 16 base64url characters of CSPRNG output (GameServerDefaults.mintGroupToken). */
export function mintGroupToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_");
}

/** Gameplay tick, and the F1 fallback the WP1 spike may force. */
export const TURN_INTERVAL_MS = 100;
