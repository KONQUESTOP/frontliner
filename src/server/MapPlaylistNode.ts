// The Node server's MapPlaylist: land tiles from the map manifests on disk,
// logging through the server logger. Exactly what `new MapPlaylist()` did
// before the playlist took its deps (the Cloudflare edge builds its own).

import { logger } from "./Logger";
import { getMapLandTiles } from "./MapLandTiles";
import { MapPlaylist } from "./MapPlaylist";

export function createNodeMapPlaylist(): MapPlaylist {
  return new MapPlaylist({ getMapLandTiles, log: logger.child({}) });
}
