// Skill calibration: compares this bot with the game's nations (the engine's
// own AI players) from the bot's local, read-only copy of the game. At fixed
// ticks — and when the bot dies — it logs one "calib" line: our tiles,
// structures and attacks next to the nations' spread (median / quartiles,
// alive share, average structures and attacks). Read-only: queries only.
//
// Sampling is cheap: attacks are collected every SAMPLE_TICKS from each
// player's outgoing attack list (ids, so a long attack counts once).

import { PlayerType, UnitType } from "@openfront/engine-api/game/GameTypes";
import type { Game, Player } from "@openfront/engine/game/Game";
import type { Logger } from "./common";

const CHECKPOINTS = (process.env.BOT_CALIB_TICKS ?? "2000,5000,8000,10000")
  .split(",")
  .map(Number);
const SAMPLE_TICKS = 20;

interface Tally {
  attacks: Set<string>;
  playerAttacks: Set<string>;
  diedAt: number | null;
}

const STRUCTURES: [string, UnitType][] = [
  ["city", UnitType.City],
  ["port", UnitType.Port],
  ["fact", UnitType.Factory],
  ["defp", UnitType.DefensePost],
  ["sam", UnitType.SAMLauncher],
  ["silo", UnitType.MissileSilo],
  ["wshp", UnitType.Warship],
];

export class Calibration {
  private lastSample = -SAMPLE_TICKS;
  private next = 0;
  private tallies = new Map<string, Tally>();
  private loggedDeath = false;

  constructor(
    private readonly game: Game,
    private readonly me: () => Player | null,
    private readonly log: Logger,
  ) {}

  private tracked(): Player[] {
    return this.game
      .allPlayers()
      .filter(
        (p) => p.type() === PlayerType.Nation || p.type() === PlayerType.Human,
      );
  }

  private tally(p: Player): Tally {
    let t = this.tallies.get(p.id());
    if (t === undefined) {
      t = { attacks: new Set(), playerAttacks: new Set(), diedAt: null };
      this.tallies.set(p.id(), t);
    }
    return t;
  }

  /** Call after the local engine caught up. */
  tick(): void {
    const g = this.game;
    if (g.inSpawnPhase()) return;
    const tick = g.ticks();
    if (tick - this.lastSample >= SAMPLE_TICKS) {
      this.lastSample = tick;
      for (const p of this.tracked()) {
        const t = this.tally(p);
        if (!p.hasSpawned()) continue;
        if (!p.isAlive()) {
          t.diedAt ??= tick;
          continue;
        }
        for (const a of p.outgoingAttacks()) {
          t.attacks.add(a.id());
          const target = a.target();
          if (target.isPlayer() && target.type() !== PlayerType.Bot) {
            t.playerAttacks.add(a.id());
          }
        }
      }
    }
    const me = this.me();
    if (me !== null && !me.isAlive() && me.hasSpawned() && !this.loggedDeath) {
      this.loggedDeath = true;
      this.emit("death");
    }
    while (this.next < CHECKPOINTS.length && tick >= CHECKPOINTS[this.next]) {
      this.emit(`t${CHECKPOINTS[this.next]}`);
      this.next++;
    }
  }

  private row(p: Player): Record<string, number | boolean> {
    const stats = this.game.stats().getPlayerStats(p);
    const t = this.tally(p);
    const r: Record<string, number | boolean> = {
      tiles: p.numTilesOwned(),
      alive: p.isAlive(),
      attacks: t.attacks.size,
      pAttacks: t.playerAttacks.size,
      boats: Number(stats?.boats?.trans?.[0] ?? 0),
      nukes:
        Number(stats?.bombs?.abomb?.[0] ?? 0) +
        Number(stats?.bombs?.hbomb?.[0] ?? 0) +
        Number(stats?.bombs?.mirv?.[0] ?? 0),
    };
    for (const [k, type] of STRUCTURES) r[k] = p.unitsOwned(type);
    return r;
  }

  emit(at: string): void {
    const g = this.game;
    const me = this.me();
    if (me === null) return;
    const nations = g
      .allPlayers()
      .filter((p) => p.type() === PlayerType.Nation && p.hasSpawned());
    if (nations.length === 0) {
      this.log("info", "calib", { at, tick: g.ticks(), nations: 0 });
      return;
    }
    const rows = nations.map((p) => this.row(p));
    const tiles = rows.map((r) => r.tiles as number).sort((a, b) => a - b);
    const q = (f: number) =>
      tiles[Math.min(tiles.length - 1, Math.floor(f * tiles.length))];
    const mean = (k: string) =>
      Math.round(
        (rows.reduce((s, r) => s + Number(r[k]), 0) / rows.length) * 100,
      ) / 100;
    const mine = this.row(me);
    const myTiles = mine.tiles as number;
    // Share of nations we out-hold: 0.5 = right at their median.
    const pct =
      Math.round(
        (tiles.filter((t) => t < myTiles).length / tiles.length) * 100,
      ) / 100;
    const alive = g.players().filter((p) => p.isAlive());
    alive.sort((a, b) => b.numTilesOwned() - a.numTilesOwned());
    const nAlive = alive.filter((p) => p.type() === PlayerType.Nation).length;
    const rankAll = me.isAlive() ? alive.indexOf(me) + 1 : -1;
    const nonBots = alive.filter((p) => p.type() !== PlayerType.Bot);
    const rankVsNations = me.isAlive() ? nonBots.indexOf(me) + 1 : -1;
    const avg: Record<string, number> = {};
    for (const k of [
      "attacks",
      "pAttacks",
      "boats",
      "nukes",
      ...STRUCTURES.map(([k]) => k),
    ]) {
      avg[k] = mean(k);
    }
    const deaths = [...this.tallies.entries()]
      .filter(([pid]) => nations.some((n) => n.id() === pid))
      .map(([, t]) => t.diedAt)
      .filter((d): d is number => d !== null);
    this.log("info", "calib", {
      at,
      tick: g.ticks(),
      me: mine,
      myTroops: Math.round(me.troops()),
      myMaxTroops: Math.round(g.config().maxTroops(me)),
      pctVsNations: pct,
      rankAll: `${rankAll}/${alive.length}`,
      rankNonBots: `${rankVsNations}/${nonBots.length}`,
      nations: {
        n: nations.length,
        alive: nAlive,
        tilesP25: q(0.25),
        tilesMed: q(0.5),
        tilesP75: q(0.75),
        tilesMax: tiles[tiles.length - 1],
        firstDeath: deaths.length > 0 ? Math.min(...deaths) : null,
        avg,
      },
    });
  }
}
