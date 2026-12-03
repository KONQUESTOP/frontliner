// The 3D World map: the World map's terrain, nations and layers on a 3D
// globe. It reuses World's files instead of having its own, and rotates in
// public FFA lobbies only.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  GameMapType,
  listedMaps,
  mapAssetAlias,
  mapAssetFolder,
  maps,
} from "../../../packages/engine-api/src/game/GameTypes";
import { PseudoRandom } from "../../../packages/engine-lib/src/PseudoRandom";
import { FetchGameMapLoader } from "../../../packages/shared/src/FetchGameMapLoader";
import { MapPlaylist } from "../../../src/server/MapPlaylist";
import landTiles from "../../src/generated/landTiles.json";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");

describe("3D World map", () => {
  const world = maps.find((m) => m.type === GameMapType.World)!;
  const world3d = maps.find((m) => m.type === GameMapType.World3D)!;

  it("is a listed map with World's terrain, layers and rules", () => {
    expect(world3d).toBeDefined();
    expect(listedMaps).toContain(world3d);
    expect(world3d.layers).toEqual(world.layers);
    expect(world3d.forcedModifiers).toEqual(world.forcedModifiers);
    expect(world3d.defaultNationCount).toBe(world.defaultNationCount);
  });

  it("reads World's files; every other map keeps its own folder", () => {
    expect(mapAssetFolder(GameMapType.World3D)).toBe("world");
    expect(mapAssetAlias(GameMapType.World3D)).toBe("world");
    expect(mapAssetFolder(GameMapType.World)).toBe("world");
    expect(mapAssetAlias(GameMapType.World)).toBeUndefined();
    expect(mapAssetFolder(GameMapType.Africa)).toBe("africa");
    expect(() => mapAssetFolder("Nowhere" as GameMapType)).toThrow();
    const loader = new FetchGameMapLoader("/maps");
    expect(loader.getMapData(GameMapType.World3D).webpPath).toBe(
      "/maps/world/thumbnail.webp",
    );
  });

  it("is appended last, so no other map's wire index moves", () => {
    const values = Object.values(GameMapType);
    expect(values[values.length - 1]).toBe(GameMapType.World3D);
  });

  it("has World's land tiles on the edge and a name in en.json", () => {
    const tiles = landTiles as Record<string, number>;
    expect(tiles[GameMapType.World3D]).toBe(tiles[GameMapType.World]);
    const en = JSON.parse(
      readFileSync(join(root, "resources/lang/en.json"), "utf8"),
    );
    expect(en.map.world3d).toBe("3D World");
    expect(typeof en.map_description.world3d).toBe("string");
  });

  it("rotates in public FFA lobbies, not team or special ones", () => {
    const playlist = new MapPlaylist({
      getMapLandTiles: async () => 620903,
      log: { info() {}, warn() {}, error() {}, debug() {} } as never,
    });
    const build = (type: string) =>
      (
        playlist as unknown as {
          buildMapsList(t: string, w: object, r: PseudoRandom): GameMapType[];
        }
      ).buildMapsList(type, {}, new PseudoRandom(7));
    expect(build("ffa")).toContain(GameMapType.World3D);
    expect(build("ffa")).toContain(GameMapType.World);
    for (const type of ["team", "special"]) {
      const list = build(type);
      expect(list.length).toBeGreaterThan(0);
      expect(list).not.toContain(GameMapType.World3D);
    }
  });
});
