// Writes edge/src/generated/landTiles.json: each map's land-tile count, read
// from resources/maps/<map>/manifest.json (map.num_land_tiles). The edge's
// MapPlaylist reads it instead of the map files, which a Worker cannot open
// (docs/Frontliner-Cloudflare.md §7.1). Rerun after adding or regenerating a
// map.
//
//   npx tsx scripts/frontliner/genLandTiles.ts          # write the file
//   npx tsx scripts/frontliner/genLandTiles.ts --check  # exit 1 if stale

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  GameMapType,
  mapAssetFolder,
} from "../../packages/engine-api/src/game/GameTypes";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const OUT = join(ROOT, "edge/src/generated/landTiles.json");

export function landTiles(): Record<string, number> {
  const out: Record<string, number> = {};
  const keys = Object.keys(GameMapType) as (keyof typeof GameMapType)[];
  for (const key of keys.sort()) {
    const map = GameMapType[key];
    const file = join(
      ROOT,
      "resources/maps",
      mapAssetFolder(map),
      "manifest.json",
    );
    if (!existsSync(file)) {
      console.warn(`no manifest for ${map} (${file}), skipped`);
      continue;
    }
    const manifest = JSON.parse(readFileSync(file, "utf8")) as {
      map?: { num_land_tiles?: unknown };
    };
    const tiles = manifest.map?.num_land_tiles;
    if (typeof tiles !== "number" || !Number.isFinite(tiles) || tiles < 0) {
      throw new Error(`invalid num_land_tiles for ${map}: ${String(tiles)}`);
    }
    out[map] = tiles;
  }
  return out;
}

const text = JSON.stringify(landTiles(), null, 2) + "\n";
if (process.argv.includes("--check")) {
  const current = existsSync(OUT) ? readFileSync(OUT, "utf8") : "";
  if (current !== text) {
    console.error(
      `${OUT} is stale: run npx tsx scripts/frontliner/genLandTiles.ts`,
    );
    process.exit(1);
  }
  console.log("landTiles.json is up to date");
} else {
  writeFileSync(OUT, text);
  console.log(`wrote ${OUT}`);
}
