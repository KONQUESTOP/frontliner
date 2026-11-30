// WP5 (§7.1): the reused src/server game code bundles for Workers. esbuild
// bundles GameServer.ts, JoinFlow.ts and MapPlaylist.ts the way wrangler
// does (the ws/winston aliases, the workerd/worker/browser conditions) with
// every Node built-in marked external, and the only built-ins left are
// crypto (nodejs_compat's node:crypto) and buffer.
//
// Also checks, under plain Node, the pure pieces the edge shares with the
// Node server: the lobby-list frames and the prod skin rule.

import { build } from "esbuild";
import { builtinModules } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../../..");
const edge = join(root, "edge");

const NODE_BUILTINS = new Set([
  ...builtinModules,
  ...builtinModules.map((m) => `node:${m}`),
]);
const ALLOWED = new Set(["crypto", "node:crypto", "buffer", "node:buffer"]);

describe("src/server portability", () => {
  it("GameServer, JoinFlow and MapPlaylist need no Node built-in but crypto and buffer", async () => {
    const seen = new Map<string, string[]>();
    const result = await build({
      entryPoints: [
        join(root, "src/server/GameServer.ts"),
        join(root, "src/server/JoinFlow.ts"),
        join(root, "src/server/MapPlaylist.ts"),
      ],
      bundle: true,
      write: false,
      outdir: "/tmp/portability-probe",
      format: "esm",
      platform: "neutral",
      conditions: ["workerd", "worker", "browser", "import", "module"],
      mainFields: ["browser", "module", "main"],
      tsconfig: join(edge, "tsconfig.json"),
      alias: {
        ws: join(edge, "src/shim/ws.ts"),
        winston: join(edge, "src/shim/winston.ts"),
      },
      logLevel: "silent",
      plugins: [
        {
          name: "record-builtins",
          setup(b) {
            b.onResolve({ filter: /.*/ }, (args) => {
              if (NODE_BUILTINS.has(args.path)) {
                const list = seen.get(args.path) ?? [];
                list.push(args.importer.replace(root + "/", ""));
                seen.set(args.path, list);
                return { path: args.path, external: true };
              }
              return undefined;
            });
          },
        },
      ],
    });
    expect(result.errors).toEqual([]);
    const forbidden = [...seen.entries()].filter(([m]) => !ALLOWED.has(m));
    expect(forbidden).toEqual([]);
    // And the Node-only modules the split moved out are not in the graph.
    const inputs = await build({
      entryPoints: [join(root, "src/server/GameServer.ts")],
      bundle: true,
      write: false,
      metafile: true,
      outdir: "/tmp/portability-probe",
      format: "esm",
      platform: "neutral",
      conditions: ["workerd", "worker", "browser", "import", "module"],
      mainFields: ["browser", "module", "main"],
      tsconfig: join(edge, "tsconfig.json"),
      alias: {
        ws: join(edge, "src/shim/ws.ts"),
        winston: join(edge, "src/shim/winston.ts"),
      },
      external: [...NODE_BUILTINS],
      logLevel: "silent",
    });
    const files = Object.keys(inputs.metafile!.inputs);
    for (const nodeOnly of [
      "src/server/Archive.ts",
      "src/server/WinnerReplay.ts",
      "src/server/Gatekeeper.ts",
      "src/server/CustomTribes.ts",
      "src/server/ServerEnv.ts",
      "src/server/Logger.ts",
      "src/server/GameServerDefaults.ts",
    ]) {
      expect(files.some((f) => f.endsWith(nodeOnly))).toBe(false);
    }
  }, 60_000);
});

describe("LobbyListWire", () => {
  it("sends a full first, counts while only counts change, and a full on change", async () => {
    const { LobbyListFrames } = await import("src/server/LobbyListWire");
    const frames = new LobbyListFrames();
    const games = (n: number, extra: Record<string, unknown> = {}) => ({
      serverTime: 1,
      games: {
        ffa: [
          {
            gameID: "aAAAAAAAAA",
            numClients: n,
            publicGameType: "ffa" as const,
            createdAt: 5,
            ...extra,
          },
        ],
      },
    });
    const first = frames.nextMessage(games(0), "DEV", true);
    expect(first.type).toBe("full");
    if (first.type === "full") {
      // Internal fields never reach browsers.
      expect(first.games.ffa?.[0]).not.toHaveProperty("createdAt");
    }
    expect(frames.nextMessage(games(3), "DEV", true)).toEqual({
      type: "counts",
      serverTime: 1,
      counts: { aAAAAAAAAA: 3 },
    });
    expect(
      frames.nextMessage(games(3, { startsAt: 9 }), "DEV", true).type,
    ).toBe("full");
    frames.resetFull();
    expect(
      frames.nextMessage(games(3, { startsAt: 9 }), "DEV", true).type,
    ).toBe("full");
  });
});

describe("edge privilege outside dev", () => {
  it("allows only owned skins and drops impersonated clan tags", async () => {
    const before = process.env.GAME_ENV;
    process.env.GAME_ENV = "prod";
    try {
      const { PrivilegeCheckerImpl } = await import("src/server/Privilege");
      const { edgeCosmetics } = await import("../../src/game/privilege");
      const { base64url } = await import("jose");
      const checker = new PrivilegeCheckerImpl(
        edgeCosmetics(),
        base64url.decode,
        new Set(["WOLF"]),
      );
      const owned = checker.isAllowed(["skin:field_olive"], {
        skinName: "field_olive",
      });
      expect(owned.type).toBe("allowed");
      const unowned = checker.isAllowed(["skin:field_olive"], {
        skinName: "arctic_grid",
      });
      expect(unowned.type).toBe("forbidden");
      expect(checker.resolveClanTag("wolf", [])).toEqual({
        tag: null,
        dropped: true,
      });
      expect(checker.resolveClanTag("wolf", ["WOLF"]).tag).toBe("wolf");
      expect(checker.resolveClanTag("FAKE", []).tag).toBe("FAKE");
    } finally {
      process.env.GAME_ENV = before;
    }
  });

  it("allows bomb effects that are free or owned, in every bomb slot", async () => {
    const before = process.env.GAME_ENV;
    process.env.GAME_ENV = "prod";
    try {
      const { PrivilegeCheckerImpl } = await import("src/server/Privilege");
      const { edgeCosmetics } = await import("../../src/game/privilege");
      const { base64url } = await import("jose");
      const checker = new PrivilegeCheckerImpl(
        edgeCosmetics(),
        base64url.decode,
        new Set(),
      );
      const spark = checker.isAllowed([], {
        effects: {
          atom: "effect_spark",
          hydro: "effect_spark",
          mirvWarhead: "effect_spark",
        },
      });
      expect(spark.type).toBe("allowed");
      if (spark.type === "allowed") {
        expect(spark.cosmetics.effects).toEqual({
          atom: { name: "effect_spark", effectType: "nukeExplosion" },
          hydro: { name: "effect_spark", effectType: "nukeExplosion" },
          mirvWarhead: { name: "effect_spark", effectType: "nukeExplosion" },
        });
      }
      // Not owned, owned, unknown.
      expect(
        checker.isAllowed([], { effects: { atom: "effect_nova" } }).type,
      ).toBe("forbidden");
      const owned = checker.isAllowed(["effect:effect_nova"], {
        effects: { hydro: "effect_nova" },
      });
      expect(owned.type).toBe("allowed");
      if (owned.type === "allowed")
        expect(owned.cosmetics.effects?.hydro?.name).toBe("effect_nova");
      expect(
        checker.isAllowed(["effect:*"], { effects: { atom: "effect_nope" } })
          .type,
      ).toBe("forbidden");
    } finally {
      process.env.GAME_ENV = before;
    }
  });
});
