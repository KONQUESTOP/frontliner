import { GameConfig, GameID } from "@openfront/engine-api/Schemas";
import {
  ClientDeviceSchema,
  ClientPlatformSchema,
  PublicGameType,
} from "@openfront/shared/WireSchemas";
import { Logger } from "winston";
import WebSocket from "ws";
import { Client } from "./Client";
import { createGameConfig, tickGame } from "./GameLifecycle";
import { GamePhase, GameServer, JoinResult } from "./GameServer";
import { defaultGameServerDeps } from "./GameServerDefaults";
import { Gatekeeper, noopGatekeeper } from "./Gatekeeper";
import { ClientAuth, clientAuth } from "./JoinVerify";

export interface ClientSegmentCount {
  platform: Client["platform"];
  device: Client["device"];
  auth: ClientAuth;
  count: number;
}

export class GameManager {
  private games: Map<GameID, GameServer> = new Map();

  constructor(
    private log: Logger,
    private readonly gatekeeper: Gatekeeper = noopGatekeeper,
  ) {
    setInterval(() => this.tick(), 1000);
  }

  public game(id: GameID): GameServer | null {
    return this.games.get(id) ?? null;
  }

  public publicLobbies(): GameServer[] {
    return Array.from(this.games.values()).filter(
      (g) => g.phase() === GamePhase.Lobby && g.isPublic(),
    );
  }

  // Private lobbies a subscriber has listed in the public lobby browser.
  // Leaving the Lobby phase (start/fill/expiry) delists them automatically.
  public listedLobbies(): GameServer[] {
    return Array.from(this.games.values()).filter(
      (g) => g.phase() === GamePhase.Lobby && !g.isPublic() && g.isListed(),
    );
  }

  joinClient(client: Client, gameID: GameID): JoinResult | "not_found" {
    const game = this.games.get(gameID);
    if (!game) return "not_found";
    return game.joinClient(client);
  }

  rejoinClient(
    ws: WebSocket,
    persistentID: string,
    gameID: GameID,
    lastTurn: number = 0,
    identityUpdate?: { username: string; clanTag: string | null },
  ): boolean {
    const game = this.games.get(gameID);
    if (!game) return false;
    return game.rejoinClient(ws, persistentID, lastTurn, identityUpdate);
  }

  createGame(
    id: GameID,
    gameConfig: Partial<GameConfig> | undefined,
    creatorPersistentID?: string,
    startsAt?: number,
    publicGameType?: PublicGameType,
    matchmakingTeams?: string[][],
    matchmakingClanTags?: string[],
  ): GameServer | null {
    if (this.games.has(id)) {
      this.log.warn("cannot create game, id already exists", { gameID: id });
      return null;
    }

    const game = new GameServer(
      {
        id,
        log: this.log,
        createdAt: Date.now(),
        gameConfig: createGameConfig(gameConfig),
        creatorPersistentID,
        startsAt,
        publicGameType,
        matchmakingTeams,
        matchmakingClanTags,
      },
      defaultGameServerDeps({ gatekeeper: this.gatekeeper }),
    );
    this.games.set(id, game);
    return game;
  }

  activeGames(): number {
    return this.games.size;
  }

  activeClients(): number {
    let totalClients = 0;
    this.games.forEach((game: GameServer) => {
      totalClients += game.numClients();
    });
    return totalClients;
  }

  // Every segment is present, zeros included, so a segment whose last player
  // leaves reports 0 instead of its series going stale.
  activeClientsBySegment(): ClientSegmentCount[] {
    const platforms = [...ClientPlatformSchema.options, "unknown"] as const;
    const devices = [...ClientDeviceSchema.options, "unknown"] as const;
    const auths = ["account", "anonymous"] as const;
    const counts = new Map<string, ClientSegmentCount>();
    const key = (p: string, d: string, a: string) => `${p}/${d}/${a}`;
    for (const platform of platforms) {
      for (const device of devices) {
        for (const auth of auths) {
          counts.set(key(platform, device, auth), {
            platform,
            device,
            auth,
            count: 0,
          });
        }
      }
    }
    for (const game of this.games.values()) {
      for (const client of game.activeClients()) {
        const segment = counts.get(
          key(client.platform, client.device, clientAuth(client.claims)),
        );
        segment!.count++;
      }
    }
    return [...counts.values()];
  }

  desyncCount(): number {
    return [...this.games.values()].reduce(
      (acc, game) => acc + game.numDesyncedClients(),
      0,
    );
  }

  tick() {
    const active = new Map<GameID, GameServer>();
    for (const [id, game] of this.games) {
      if (tickGame(game, this.log) === "active") {
        active.set(id, game);
      }
    }
    this.games = active;
  }
}
