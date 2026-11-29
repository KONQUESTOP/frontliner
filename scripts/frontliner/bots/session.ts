// One bot playing one game over the real game WebSocket, exactly as a browser
// tab does (src/client/Transport.ts + ClientGameRunner.ts): join -> lobby_info
// -> prestart -> start(turns) -> turn... It runs the unmodified engine
// (packages/engine GameRunner, imported read-only) on every turn so it stays
// in lockstep, sends the engine's hash every 10 ticks, votes the winner, and
// lets the Brain turn game state into intents for its own player.

import {
  type GameMapType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import {
  GameUpdateType,
  type GameUpdateViewData,
  type HashUpdate,
  type WinUpdate,
} from "@openfront/engine-api/game/GameUpdates";
import type {
  MapFiles,
  MapManifest,
} from "@openfront/engine-api/game/MapFiles";
import type {
  ClientID,
  GameStartInfo,
  Intent,
  Turn,
} from "@openfront/engine-api/Schemas";
import { simpleHash } from "@openfront/engine-lib/Util";
import {
  createGameRunner,
  type GameRunner,
} from "@openfront/engine/GameRunner";
import { CloseCode, isTerminalClose } from "@openfront/shared/CloseCodes";
import {
  type GameMapLoader,
  loadMapFiles,
  type MapData,
} from "@openfront/shared/GameMapLoader";
import type {
  ClientMessage,
  ServerMessage,
} from "@openfront/shared/WireSchemas";
import {
  createGameWireContext,
  decodeServerMessage,
  encodeClientMessage,
} from "@openfront/shared/ZbinWire";
import type { ZbContext } from "@openfront/zbin";
import WebSocket from "ws";
import { readMapFile } from "../../../src/server/MapFiles";
import { Brain } from "./brain";
import { Calibration } from "./calib";
import { type Logger, rand } from "./common";
import { type BotIdentity, getToken, ROSTER } from "./identities";
import type { TargetInfo } from "./lobbies";

class NodeMapLoader implements GameMapLoader {
  getMapData(map: GameMapType): MapData {
    const bin = (name: string) => async () =>
      new Uint8Array(await readMapFile(map, name));
    return {
      mapBin: bin("map.bin"),
      map4xBin: bin("map4x.bin"),
      map16xBin: bin("map16x.bin"),
      manifest: async () =>
        JSON.parse(
          (await readMapFile(map, "manifest.json")).toString("utf8"),
        ) as MapManifest,
      webpPath: "",
      layerImage: async () => {
        throw new Error("bots never render");
      },
    };
  }
}
const mapLoader = new NodeMapLoader();

export interface SessionResult {
  outcome:
    | "won"
    | "game_over"
    | "eliminated"
    | "left_timeout"
    | "never_started"
    | "rejected"
    | "error"
    | "stopped";
  gameID: string;
  ticks: number;
  maxTiles: number;
  detail?: string;
}

/** Ticks run before yielding to the socket (catch-up after a (re)join). */
const TICKS_PER_SLICE = 20;
/** A real tab gives up a lobby that never starts. */
const LOBBY_GIVE_UP_MS = 6 * 60_000;
/** How often a bot logs its tick / territory / troops. */
const PROGRESS_LOG_MS = Number(process.env.BOT_PROGRESS_S ?? 60) * 1000;
/** Longest a bot stays in one game (people get bored too). */
const MAX_GAME_MS = 120 * 60_000;
/**
 * Ranked: an eliminated bot stays (watching) this long at most, so it is
 * still there to vote the winner when the game ends. Ranked games end by
 * their max timer (10-15 min) at the latest; without a second agreeing vote
 * the result waits for the offline verifier.
 */
const RANKED_STAY_MS = 25 * 60_000;
/**
 * Public games: an eliminated bot also stays watching until the game ends
 * (at most this long) so its vote helps the result count for stats.
 */
const PUBLIC_STAY_MS = 90 * 60_000;

export interface SessionOptions {
  /** A matchmade ranked game (stay until the end to vote, see above). */
  ranked?: boolean;
}

export class GameSession {
  private ws: WebSocket | null = null;
  private ctx: ZbContext | undefined;
  private clientID: ClientID | null = null;
  private runner: GameRunner | null = null;
  private runnerLoading: Promise<void> | null = null;
  private pending: Turn[] = [];
  private turnsSeen = 0;
  private started = false;
  private startedAt = 0;
  private brain: Brain | null = null;
  private calib: Calibration | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private draining = false;
  private awaitingRunner = false;
  private done = false;
  private resolveDone!: (r: SessionResult) => void;
  private reconnects = 0;
  private maxTiles = 0;
  private winVoted = false;
  private lastProgressLog = 0;
  private leaveTimer: NodeJS.Timeout | null = null;
  private leaveAt = Infinity;
  private desyncs = 0;

  constructor(
    private readonly id: BotIdentity,
    private readonly target: TargetInfo,
    private readonly gameID: string,
    private readonly log: Logger,
    private readonly shouldStop: () => boolean,
    private readonly opts: SessionOptions = {},
  ) {}

  run(): Promise<SessionResult> {
    const p = new Promise<SessionResult>((r) => (this.resolveDone = r));
    void this.connect(false);
    const giveUp = setTimeout(() => {
      if (!this.started) this.finish("never_started", "lobby did not start");
    }, LOBBY_GIVE_UP_MS);
    const maxGame = setTimeout(
      () => this.leaveSoon("left_timeout", 0),
      MAX_GAME_MS,
    );
    const stopPoll = setInterval(() => {
      if (this.shouldStop()) this.finish("stopped");
    }, 1000);
    return p.finally(() => {
      clearTimeout(giveUp);
      clearTimeout(maxGame);
      clearInterval(stopPoll);
    });
  }

  // --- socket ----------------------------------------------------------------

  private workerPath(): string {
    return `w${simpleHash(this.gameID) % this.target.numWorkers}`;
  }

  private async connect(rejoin: boolean): Promise<void> {
    if (this.done) return;
    let token: string;
    try {
      ({ token } = await getToken(this.id));
    } catch (e) {
      this.finish("error", `token: ${String(e)}`);
      return;
    }
    const url = `${this.target.wsOrigin}/${this.workerPath()}?gameID=${encodeURIComponent(this.gameID)}`;
    const ws = new WebSocket(url, {
      headers: {
        Origin: this.target.httpOrigin,
        "User-Agent":
          "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36",
      },
    });
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    ws.on("open", () => {
      if (rejoin) {
        this.send({
          type: "rejoin",
          gameID: this.gameID,
          lastTurn: this.turnsSeen,
          token,
          gitCommit: this.target.gitCommit,
        });
      } else {
        this.send({
          type: "join",
          gameID: this.gameID,
          username: this.id.username,
          clanTag: this.id.clanTag,
          cosmetics: this.id.flag ? { flag: this.id.flag } : undefined,
          turnstileToken: null,
          token,
          gitCommit: this.target.gitCommit,
          platform: "web",
          device: "desktop",
        });
      }
      this.startPing();
    });
    ws.on("message", (data: ArrayBuffer) => {
      if (ws !== this.ws) return;
      let msg: ServerMessage;
      try {
        msg = decodeServerMessage(new Uint8Array(data), this.ctx);
      } catch (e) {
        this.log("warn", "undecodable frame", {
          bytes: data.byteLength,
          err: String(e),
        });
        return;
      }
      this.reconnects = 0;
      this.onMessage(msg);
    });
    ws.on("error", (e) => {
      this.log("warn", "socket error", { err: e.message });
    });
    ws.on("close", (code, reasonBuf) => {
      if (ws !== this.ws) return;
      this.stopPing();
      const reason = reasonBuf.toString();
      if (this.done) return;
      if (code === CloseCode.Normal) {
        this.finish(
          this.started ? "game_over" : "rejected",
          `closed ${code} ${reason}`,
        );
        return;
      }
      if (isTerminalClose(code)) {
        this.finish("rejected", `closed ${code} ${reason}`);
        return;
      }
      this.reconnects++;
      if (this.reconnects > 8) {
        this.finish("error", `gave up reconnecting (${code} ${reason})`);
        return;
      }
      const delay =
        Math.min(30_000, 1000 * 2 ** (this.reconnects - 1)) * rand(0.75, 1.25);
      this.log("warn", "socket dropped; reconnecting", {
        code,
        reason,
        delayMs: Math.round(delay),
      });
      setTimeout(
        () => void this.connect(this.started || this.clientID !== null),
        delay,
      );
    });
  }

  private send(msg: ClientMessage): void {
    const ws = this.ws;
    if (ws === null || ws.readyState !== WebSocket.OPEN) return;
    ws.send(encodeClientMessage(msg, this.ctx));
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      this.send({ type: "ping", sentAt: Math.floor(performance.now()) });
    }, 5000);
  }

  private stopPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  sendIntent(intent: Intent): void {
    this.send({ type: "intent", intent });
  }

  // --- messages ----------------------------------------------------------------

  private onMessage(msg: ServerMessage): void {
    switch (msg.type) {
      case "lobby_info":
        if (this.clientID === null) {
          this.log("info", "in lobby", {
            gameID: this.gameID,
            players: msg.lobby.clients?.length ?? 0,
            map: msg.lobby.gameConfig?.gameMap,
          });
        }
        this.clientID = msg.myClientID;
        return;
      case "prestart":
        this.log("info", "prestart", {
          map: msg.gameMap,
          size: msg.gameMapSize,
        });
        void loadMapFiles(mapLoader, msg.gameMap, msg.gameMapSize).catch(
          () => {},
        );
        return;
      case "start":
        this.onStart(msg);
        return;
      case "turn":
        if (msg.turn.turnNumber !== this.turnsSeen) {
          // Normal while a (re)start message is still on its way.
          return;
        }
        this.pending.push(msg.turn);
        this.turnsSeen++;
        this.scheduleDrain();
        return;
      case "desync":
        this.desyncs++;
        this.log("error", "DESYNC reported by server", {
          turn: msg.turn,
          ours: msg.yourHash,
          correct: msg.correctHash,
        });
        return;
      case "error":
        this.log("warn", "server error", {
          error: msg.error,
          message: msg.message,
        });
        if (msg.error === "full-lobby" || msg.error === "game-started") {
          this.finish("rejected", msg.error);
        }
        return;
      case "redirect":
        this.log("info", "redirected", { to: msg.gameID });
        this.finish("rejected", `redirect ${msg.gameID}`);
        return;
      default:
        return;
    }
  }

  private onStart(msg: Extract<ServerMessage, { type: "start" }>): void {
    if (msg.myClientID !== undefined) this.clientID = msg.myClientID;
    this.ctx = createGameWireContext(msg.gameStartInfo.players);
    for (const turn of msg.turns) {
      if (turn.turnNumber < this.turnsSeen) continue;
      while (turn.turnNumber > this.turnsSeen) {
        this.pending.push({ turnNumber: this.turnsSeen, intents: [] });
        this.turnsSeen++;
      }
      this.pending.push(turn);
      this.turnsSeen++;
    }
    if (!this.started) {
      this.started = true;
      this.startedAt = Date.now();
      const info = msg.gameStartInfo as GameStartInfo;
      this.log("info", "game started", {
        gameID: this.gameID,
        map: info.config.gameMap,
        mode: info.config.gameMode,
        humans: info.players.length,
        catchUpTurns: msg.turns.length,
      });
      this.runnerLoading = this.createRunner(info);
    }
    this.scheduleDrain();
  }

  private async createRunner(info: GameStartInfo): Promise<void> {
    try {
      const map: MapFiles = await loadMapFiles(
        mapLoader,
        info.config.gameMap,
        info.config.gameMapSize,
      );
      this.runner = await createGameRunner(
        info,
        this.clientID ?? undefined,
        map,
        (gu) => {
          if ("errMsg" in gu) {
            // The real client stops here too: the tick is half-applied, so
            // simulating on would desync and act on a broken state.
            this.log("error", "engine error", { err: gu.errMsg });
            this.finish("error", `engine: ${gu.errMsg}`);
            return;
          }
          this.onTickUpdate(gu);
        },
      );
      this.brain = new Brain(
        this.runner.game,
        this.clientID!,
        this.log,
        (i) => this.sendIntent(i),
        new Set(ROSTER.map((r) => r.username)),
      );
      this.calib = new Calibration(
        this.runner.game,
        () => this.myPlayer(),
        this.log,
      );
    } catch (e) {
      this.finish("error", `engine init: ${String(e)}`);
    }
  }

  // --- simulation ---------------------------------------------------------------

  private scheduleDrain(): void {
    if (this.done) return;
    if (this.runner === null) {
      // Wait for the engine once; if loading failed, createRunner already
      // finished the session, so don't re-chain (that would spin forever).
      if (this.runnerLoading && !this.awaitingRunner) {
        this.awaitingRunner = true;
        void this.runnerLoading.then(() => {
          this.awaitingRunner = false;
          if (this.runner !== null) this.scheduleDrain();
        });
      }
      return;
    }
    if (this.draining) return;
    this.draining = true;
    setImmediate(() => this.drain());
  }

  private drain(): void {
    this.draining = false;
    const gr = this.runner;
    if (gr === null || this.done) return;
    let ran = 0;
    while (ran < TICKS_PER_SLICE && this.pending.length > 0) {
      gr.addTurn(this.pending.shift()!);
      if (!gr.executeNextTick(this.pending.length) || this.done) break;
      ran++;
    }
    if (this.done) return;
    if (this.pending.length > 0) {
      this.scheduleDrain();
      return;
    }
    // Caught up: this is when a person looks at the screen and acts.
    this.afterTicks();
  }

  private onTickUpdate(gu: GameUpdateViewData): void {
    for (const hu of (gu.updates[GameUpdateType.Hash] ?? []) as HashUpdate[]) {
      this.send({ type: "hash", turnNumber: hu.tick, hash: hu.hash });
    }
    const wins = (gu.updates[GameUpdateType.Win] ?? []) as WinUpdate[];
    for (const wu of wins) {
      if (this.winVoted) continue;
      this.winVoted = true;
      this.send({
        type: "winner",
        winner: wu.winner,
        allPlayersStats: wu.allPlayersStats,
      });
      const me = this.myPlayer();
      const won =
        wu.winner !== undefined &&
        me !== null &&
        ((wu.winner[0] === "player" && wu.winner[1] === this.clientID) ||
          (wu.winner[0] === "team" &&
            wu.winner.slice(2).includes(this.clientID!)));
      this.log("info", "game over", {
        winner: wu.winner?.slice(0, 2),
        won,
        tick: gu.tick,
      });
      // Look at the end screen for a bit, then leave.
      this.leaveSoon(won ? "won" : "game_over", rand(8_000, 25_000));
    }
  }

  private myPlayer() {
    if (this.runner === null || this.clientID === null) return null;
    return this.runner.game.playerByClientID(this.clientID);
  }

  private afterTicks(): void {
    const gr = this.runner!;
    const game = gr.game;
    const me = this.myPlayer();
    if (me !== null) {
      this.maxTiles = Math.max(this.maxTiles, me.numTilesOwned());
      if (
        !game.inSpawnPhase() &&
        me.hasSpawned() &&
        !me.isAlive() &&
        this.leaveTimer === null
      ) {
        this.log("info", "eliminated", {
          tick: game.ticks(),
          maxTiles: this.maxTiles,
        });
        this.leaveSoon(
          "eliminated",
          this.opts.ranked ? RANKED_STAY_MS : PUBLIC_STAY_MS,
        );
      }
      if (
        !game.inSpawnPhase() &&
        !me.hasSpawned() &&
        game.ticks() > game.config().numSpawnPhaseTurns() + 50 &&
        this.leaveTimer === null
      ) {
        this.log("warn", "never spawned; leaving");
        this.leaveSoon("eliminated", rand(3_000, 8_000));
      }
    }
    try {
      this.calib?.tick();
    } catch (e) {
      this.log("warn", "calib error", { err: String(e) });
    }
    const now = Date.now();
    if (now - this.lastProgressLog > PROGRESS_LOG_MS && me !== null) {
      this.lastProgressLog = now;
      this.log("info", "progress", {
        tick: game.ticks(),
        tiles: me.numTilesOwned(),
        troops: Math.round(me.troops()),
        gold: Number(me.gold()),
        alive: me.isAlive(),
        cities: me.unitCount(UnitType.City),
        rank: this.rank(),
        desyncs: this.desyncs,
      });
    }
    if (
      this.leaveTimer === null &&
      me !== null &&
      (me.isAlive() || game.inSpawnPhase())
    ) {
      try {
        this.brain?.maybeAct(now);
      } catch (e) {
        this.log("warn", "brain error", { err: String(e) });
      }
    }
  }

  private rank(): string {
    const game = this.runner!.game;
    const me = this.myPlayer();
    if (me === null) return "-";
    const alive = game.players().filter((p) => p.isAlive());
    alive.sort((a, b) => b.numTilesOwned() - a.numTilesOwned());
    return `${alive.indexOf(me) + 1}/${alive.length}`;
  }

  private leaveSoon(outcome: SessionResult["outcome"], delayMs: number): void {
    if (this.done) return;
    if (this.leaveTimer !== null) {
      // An eliminated bot waiting to vote leaves soon after the end.
      if (Date.now() + delayMs >= this.leaveAt) return;
      clearTimeout(this.leaveTimer);
    }
    this.leaveAt = Date.now() + delayMs;
    this.leaveTimer = setTimeout(() => this.finish(outcome), delayMs);
  }

  private finish(outcome: SessionResult["outcome"], detail?: string): void {
    if (this.done) return;
    this.done = true;
    if (this.leaveTimer) clearTimeout(this.leaveTimer);
    this.stopPing();
    const ws = this.ws;
    this.ws = null;
    try {
      ws?.close(1000);
    } catch {
      // already closed
    }
    this.resolveDone({
      outcome,
      gameID: this.gameID,
      ticks: this.runner?.game.ticks() ?? 0,
      maxTiles: this.maxTiles,
      detail,
    });
  }
}
