import { TileRef } from "@openfront/engine-api/game/GameMap";
import {
  MessageType,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { GameUpdateType } from "@openfront/engine-api/game/GameUpdates";
import { EventBus } from "@openfront/shared/EventBus";
import { Controller } from "../Controller";
import {
  ticksToImpact,
  ticksToPlanEnd,
  whistleDecision,
  whistleLeadTicks,
} from "../sound/BombWhistle";
import { PlaySoundEffectEvent, SoundEffect } from "../sound/Sounds";
import { SendSpawnIntentEvent } from "../Transport";
import { GameView, UnitView } from "../view";

// A MIRV rains hundreds of warheads over a few seconds; playing a boom per
// warhead churns the audio pipeline. Play at most one warhead boom per interval.
const MIRV_HIT_SOUND_INTERVAL_TICKS = 5;

// Several nukes can be announced inbound on the same tick (multiple silos,
// multiple attackers); don't stack the alarm and evict other cues.
const NUKE_WARNING_SOUND_INTERVAL_TICKS = 10;

// A new factory stations every owned City/Port/Factory within range on the
// same tick (FactoryExecution.createStation); play the cue once, not N times.
const TRAIN_STATION_SOUND_INTERVAL_TICKS = 10;

// hadTrainStation is keyed by unit id and normally cleared when the unit goes
// inactive, but one that leaves view without ever delivering that update would
// sit there for the rest of the session. Sweep it occasionally instead. 100
// ticks is ten seconds or so: far more often than the leak could matter, and
// rare enough that the scan costs nothing.
const TRAIN_STATION_SWEEP_INTERVAL_TICKS = 100;

// Structures a train station can be attached to (see TrainStationExecution).
const STATION_CAPABLE_TYPES = new Set<UnitType>([
  UnitType.City,
  UnitType.Factory,
  UnitType.Port,
]);

// A MIRV splits into hundreds of warheads that land within a few seconds:
// one whistle for the whole volley, not one per warhead.
const MIRV_WHISTLE_INTERVAL_TICKS = 50;

// Stacked purchases launch several bombs a tick or two apart at one target;
// their whistles would phase into one smeared tone.
const BOMB_WHISTLE_INTERVAL_TICKS = 3;

// SAM batteries fire salvoes (several missiles at a MIRV volley), and a salvo
// is one sound, not a machine gun. Same for the interceptions.
const SAM_SHOT_SOUND_INTERVAL_TICKS = 5;
const SAM_HIT_SOUND_INTERVAL_TICKS = 5;

// A fleet fires every few ticks per ship; one shot per half second reads as
// a naval battle without drowning everything else on the effects channel.
const WARSHIP_SHOT_SOUND_INTERVAL_TICKS = 5;

// A nuke over a harbour sinks a whole fleet on one tick.
const WARSHIP_LOST_SOUND_INTERVAL_TICKS = 10;

// A shell is built on the tile of whatever fired it and moves up to 3 tiles
// on that tick (ShellExecution), so the firing warship is the owner's warship
// within a few tiles of the shell's first position.
const SHELL_SOURCE_RADIUS_SQUARED = 6 * 6;

// Bombs that whistle on the way down. MIRV warheads whistle once per volley.
const WHISTLING_TYPES = new Set<UnitType>([
  UnitType.AtomBomb,
  UnitType.HydrogenBomb,
  UnitType.MIRVWarhead,
]);

interface FallingBomb {
  /** Position at the last sample where the bomb had moved. */
  tile: TileRef;
  tick: number;
  /** Tiles per tick between the last two samples; null until measured. */
  speed: number | null;
}

const NUKE_INBOUND_MESSAGES = new Set<MessageType>([
  MessageType.NUKE_INBOUND,
  MessageType.HYDROGEN_BOMB_INBOUND,
  MessageType.MIRV_INBOUND,
]);

export class SoundEffectController implements Controller {
  private lastMirvHitSoundTick = -Infinity;
  private lastNukeWarningSoundTick = -Infinity;
  private lastTrainStationSoundTick = -Infinity;
  // A train station is a flag on an existing structure, not a unit — play the
  // build sound on the false→true edge only, so structures that already have
  // one when first seen (e.g. joining mid-game) stay silent.
  private hadTrainStation = new Map<number, boolean>();
  private lastTrainStationSweepTick = -Infinity;
  private lastMirvWhistleTick = -Infinity;
  private lastBombWhistleTick = -Infinity;
  // Wall-clock length of a tick, smoothed. Singleplayer runs at 0.5x-2x+
  // speed, and the whistle's lead has to be in real time, not ticks.
  private msPerTick = 100;
  private lastTickWallMs: number | null = null;
  private lastTickNumber = 0;
  private lastSamShotSoundTick = -Infinity;
  private lastSamHitSoundTick = -Infinity;
  private lastWarshipShotSoundTick = -Infinity;
  private lastWarshipLostSoundTick = -Infinity;
  // Bombs in flight that have not whistled yet, keyed by unit id. Entries go
  // when the bomb whistles, is skipped, or is no longer an active unit, which
  // updateWhistles checks every tick, so nothing outlives its unit.
  private fallingBombs = new Map<number, FallingBomb>();

  constructor(
    private readonly game: GameView,
    private readonly eventBus: EventBus,
  ) {}

  init(): void {
    // On the intent, not the sim confirmation: the cue answers the player's
    // click, and re-placing the spawn should sound every time.
    this.eventBus.on(SendSpawnIntentEvent, this.onSpawnIntent);
  }

  private onSpawnIntent = (): void => {
    // Spectators can click unowned land too, but their intent is dropped
    // server-side — no false confirmation cue.
    if (this.game.myPlayer() === null) return;
    this.emit("spawn");
  };

  tick(): void {
    const updates = this.game.updatesSinceLastTick();
    if (!updates) return;

    this.pruneTrainStations();
    this.measureTickRate();

    for (const u of updates[GameUpdateType.Unit] ?? []) {
      const unit = this.game.unit(u.id);
      if (unit === undefined) continue;
      this.handleUnit(unit);
    }

    // After the unit updates, so a bomb that detonated this tick has already
    // been dropped and cannot whistle over its own explosion.
    this.updateWhistles();

    if ((updates[GameUpdateType.SpawnPhaseEnd] ?? []).length > 0) {
      this.emit("game-start");
    }

    const myPlayer = this.game.myPlayer();
    if (myPlayer === null) return;
    for (const c of updates[GameUpdateType.ConquestEvent] ?? []) {
      if (c.conquerorId === myPlayer.id()) {
        // Battle cue for conquering a real player; the ka-ching payout
        // stays for bots and nations.
        const conquered = this.game.player(c.conqueredId);
        this.emit(
          conquered.type() === PlayerType.Human ? "conquered" : "ka-ching",
        );
      }
    }

    for (const u of updates[GameUpdateType.UnitIncoming] ?? []) {
      if (u.playerID !== myPlayer.smallID()) continue;
      if (!NUKE_INBOUND_MESSAGES.has(u.messageType)) continue;
      const tick = this.game.ticks();
      if (
        tick - this.lastNukeWarningSoundTick <
        NUKE_WARNING_SOUND_INTERVAL_TICKS
      ) {
        continue;
      }
      this.lastNukeWarningSoundTick = tick;
      this.emit("nuke-warning");
    }
  }

  private handleUnit(unit: UnitView): void {
    if (unit.isActive() && unit.createdAt() === this.game.ticks()) {
      this.onCreated(unit);
    }
    if (STATION_CAPABLE_TYPES.has(unit.type())) {
      this.handleTrainStation(unit);
    }
    if (WHISTLING_TYPES.has(unit.type())) {
      this.trackFallingBomb(unit);
    }
    switch (unit.type()) {
      case UnitType.AtomBomb:
        this.onNukeDetonation(unit, "atom-hit");
        break;
      case UnitType.MIRVWarhead:
        this.onMirvWarheadDetonation(unit);
        break;
      case UnitType.HydrogenBomb:
        this.onNukeDetonation(unit, "hydrogen-hit");
        break;
      case UnitType.SAMMissile:
        this.onSamMissileGone(unit);
        break;
      case UnitType.Warship:
        this.onWarshipGone(unit);
        break;
    }
  }

  /**
   * Starts (or ends) the whistle watch for a bomb. Bombs first seen mid-flight
   * (joining a running game) are tracked too; they whistle if there is still
   * time.
   */
  private trackFallingBomb(unit: UnitView): void {
    if (!unit.isActive()) {
      this.fallingBombs.delete(unit.id());
      return;
    }
    if (this.fallingBombs.has(unit.id())) return;
    this.fallingBombs.set(unit.id(), {
      tile: unit.tile(),
      tick: this.game.ticks(),
      speed: null,
    });
  }

  /**
   * Plays the falling-bomb whistle ~1.6 s before each bomb lands. Runs over
   * the tracked bombs every tick rather than over this tick's unit updates:
   * nukes fly on motion plans, so their position advances without a unit
   * update on every tick.
   *
   * The landing tick comes from the bomb's flight plan (its exact
   * trajectory). Without a plan, the speed comes from the bomb's own movement
   * and the remaining distance is the straight line to its target tile, a
   * slight underestimate of the time left on a curved path: the whistle lands
   * on or just before the boom, never after it. The lead is converted from
   * the cue's length with the measured tick rate, so game speed changes in
   * singleplayer keep it on the boom.
   *
   * No audibility rule beyond the hit's: every detonation is heard
   * (onNukeDetonation), so every bomb whistles.
   */
  private measureTickRate(): void {
    const wall = performance.now();
    const tick = this.game.ticks();
    if (this.lastTickWallMs !== null && tick > this.lastTickNumber) {
      const per = (wall - this.lastTickWallMs) / (tick - this.lastTickNumber);
      // Clamp so a pause or a backgrounded tab does not skew the estimate.
      const clamped = Math.min(400, Math.max(1, per));
      this.msPerTick = this.msPerTick * 0.8 + clamped * 0.2;
    }
    this.lastTickWallMs = wall;
    this.lastTickNumber = tick;
  }

  private updateWhistles(): void {
    if (this.fallingBombs.size === 0) return;
    const now = this.game.ticks();
    const lead = whistleLeadTicks(this.msPerTick);
    if (lead === null) {
      // Too fast to place the cue; retire the bombs so none whistles late
      // once the speed drops again mid-flight.
      this.fallingBombs.clear();
      return;
    }
    const plans = this.game.motionPlans();
    for (const [id, bomb] of this.fallingBombs) {
      const unit = this.game.unit(id);
      const target = unit?.targetTile();
      if (unit === undefined || !unit.isActive() || target === undefined) {
        this.fallingBombs.delete(id);
        continue;
      }
      const pos = unit.tile();
      if (now > bomb.tick && pos !== bomb.tile) {
        const moved = Math.sqrt(this.game.euclideanDistSquared(bomb.tile, pos));
        bomb.speed = moved / (now - bomb.tick);
        bomb.tile = pos;
        bomb.tick = now;
      }
      // The flight plan gives the exact landing tick; the measured speed is
      // the fallback for a bomb whose plan has already been dropped.
      const plan = plans.get(id);
      let eta: number;
      if (plan !== undefined) {
        eta = ticksToPlanEnd(plan, now);
      } else {
        if (bomb.speed === null) continue;
        const remaining = Math.sqrt(
          this.game.euclideanDistSquared(pos, target),
        );
        eta = ticksToImpact(remaining, bomb.speed);
      }
      const decision = whistleDecision(eta, lead.lead, lead.minLead);
      if (decision === "wait") continue;
      this.fallingBombs.delete(id);
      if (decision === "skip") continue;
      if (unit.type() === UnitType.MIRVWarhead) {
        if (now - this.lastMirvWhistleTick < MIRV_WHISTLE_INTERVAL_TICKS) {
          continue;
        }
        this.lastMirvWhistleTick = now;
      } else {
        if (now - this.lastBombWhistleTick < BOMB_WHISTLE_INTERVAL_TICKS) {
          continue;
        }
        this.lastBombWhistleTick = now;
      }
      this.emit("bomb-whistle");
    }
  }

  /**
   * A SAM missile is deleted on the tick it reaches its target, together with
   * the bomb it hit (SAMMissileExecution), and never sets reachedTarget
   * itself. So an interception is: the missile is gone, and so is its target,
   * without that target having reached its own target (which would mean it
   * detonated and the missile was called off).
   */
  private onSamMissileGone(unit: UnitView): void {
    if (unit.isActive()) return;
    const targetId = unit.targetUnitId();
    if (targetId === undefined) return;
    const target = this.game.unit(targetId);
    if (target === undefined || target.isActive() || target.reachedTarget()) {
      return;
    }
    const tick = this.game.ticks();
    if (tick - this.lastSamHitSoundTick < SAM_HIT_SOUND_INTERVAL_TICKS) return;
    this.lastSamHitSoundTick = tick;
    this.emit("sam-hit");
  }

  /**
   * A warship lost that the player cares about: their own, or one their
   * warships were engaging. Every other sinking on the map stays silent.
   */
  private onWarshipGone(unit: UnitView): void {
    if (unit.isActive()) return;
    const myPlayer = this.game.myPlayer();
    if (myPlayer === null) return;
    const relevant =
      unit.owner() === myPlayer ||
      this.game
        .unitsOwnedBy(myPlayer.smallID())
        .some(
          (u) =>
            u.type() === UnitType.Warship && u.targetUnitId() === unit.id(),
        );
    if (!relevant) return;
    const tick = this.game.ticks();
    if (
      tick - this.lastWarshipLostSoundTick <
      WARSHIP_LOST_SOUND_INTERVAL_TICKS
    ) {
      return;
    }
    this.lastWarshipLostSoundTick = tick;
    this.emit("warship-lost");
  }

  /**
   * Gunfire from a warship (not a defense post) that involves the player:
   * fired by them, or at one of their units. A shell carries no link to its
   * gun, so the gun is the owner's warship next to where the shell appeared.
   */
  private onShellCreated(unit: UnitView): void {
    const myPlayer = this.game.myPlayer();
    if (myPlayer === null) return;
    const tick = this.game.ticks();
    if (
      tick - this.lastWarshipShotSoundTick <
      WARSHIP_SHOT_SOUND_INTERVAL_TICKS
    ) {
      return;
    }
    const owner = unit.owner();
    const origin = unit.lastTile();
    const ship = this.game
      .unitsOwnedBy(owner.smallID())
      .find(
        (u) =>
          u.type() === UnitType.Warship &&
          this.game.euclideanDistSquared(u.tile(), origin) <=
            SHELL_SOURCE_RADIUS_SQUARED,
      );
    if (ship === undefined) return;
    if (owner !== myPlayer) {
      const targetId = ship.targetUnitId();
      const target =
        targetId === undefined ? undefined : this.game.unit(targetId);
      if (target === undefined || target.owner() !== myPlayer) return;
    }
    this.lastWarshipShotSoundTick = tick;
    this.emit("warship-shot");
  }

  private onMirvWarheadDetonation(unit: UnitView): void {
    if (unit.isActive()) return;
    if (!unit.reachedTarget()) return;
    const tick = this.game.ticks();
    if (tick - this.lastMirvHitSoundTick < MIRV_HIT_SOUND_INTERVAL_TICKS) {
      return;
    }
    this.lastMirvHitSoundTick = tick;
    this.emit("atom-hit");
  }

  private onCreated(unit: UnitView): void {
    const myPlayer = this.game.myPlayer();
    switch (unit.type()) {
      case UnitType.AtomBomb:
        this.emit("atom-launch");
        break;
      case UnitType.HydrogenBomb:
        this.emit("hydrogen-launch");
        break;
      case UnitType.MIRV:
        this.emit("mirv-launch");
        break;
      case UnitType.SAMMissile: {
        const tick = this.game.ticks();
        if (tick - this.lastSamShotSoundTick >= SAM_SHOT_SOUND_INTERVAL_TICKS) {
          this.lastSamShotSoundTick = tick;
          this.emit("sam-shoot");
        }
        break;
      }
      case UnitType.Shell:
        this.onShellCreated(unit);
        break;
      case UnitType.Warship:
        if (unit.owner() === myPlayer) this.emit("build-warship");
        break;
      case UnitType.City:
        if (unit.owner() === myPlayer) this.emit("build-city");
        break;
      case UnitType.Port:
        if (unit.owner() === myPlayer) this.emit("build-port");
        break;
      case UnitType.DefensePost:
        if (unit.owner() === myPlayer) this.emit("build-defense-post");
        break;
      case UnitType.SAMLauncher:
        if (unit.owner() === myPlayer) this.emit("sam-built");
        break;
      case UnitType.MissileSilo:
        if (unit.owner() === myPlayer) this.emit("silo-built");
        break;
      case UnitType.Factory:
        if (unit.owner() === myPlayer) this.emit("build-factory");
        break;
      case UnitType.TransportShip:
        if (unit.owner() === myPlayer) this.emit("transport-ship");
        break;
    }
  }

  /**
   * Drops entries for structures that are gone.
   *
   * No cue can be lost to this. GameView only removes a unit once it is
   * inactive (it queues the id on the tick isActive() goes false), so both
   * arms of the test below mean destroyed, and a destroyed structure never
   * comes back to gain a station. The sweep is the same condition
   * handleTrainStation already applies, catching the units whose final update
   * never reached it.
   *
   * Nor can one be replayed, which is what the `prev === false` check in
   * handleTrainStation is for rather than a plain falsy test: a structure
   * whose entry has gone reads as undefined, not false, so it is treated like
   * one first seen with a station already and stays silent.
   */
  private pruneTrainStations(): void {
    const tick = this.game.ticks();
    if (
      tick - this.lastTrainStationSweepTick <
      TRAIN_STATION_SWEEP_INTERVAL_TICKS
    ) {
      return;
    }
    this.lastTrainStationSweepTick = tick;
    for (const id of this.hadTrainStation.keys()) {
      const unit = this.game.unit(id);
      if (unit === undefined || !unit.isActive()) {
        this.hadTrainStation.delete(id);
      }
    }
  }

  private handleTrainStation(unit: UnitView): void {
    if (!unit.isActive()) {
      this.hadTrainStation.delete(unit.id());
      return;
    }
    const hasStation = unit.hasTrainStation();
    const prev = this.hadTrainStation.get(unit.id());
    if (prev === false && hasStation && unit.owner() === this.game.myPlayer()) {
      const tick = this.game.ticks();
      if (
        tick - this.lastTrainStationSoundTick >=
        TRAIN_STATION_SOUND_INTERVAL_TICKS
      ) {
        this.lastTrainStationSoundTick = tick;
        this.emit("build-train-station");
      }
    }
    this.hadTrainStation.set(unit.id(), hasStation);
  }

  private onNukeDetonation(unit: UnitView, sound: SoundEffect): void {
    if (unit.isActive()) return;
    if (!unit.reachedTarget()) return;
    this.emit(sound);
  }

  private emit(sound: SoundEffect): void {
    this.eventBus.emit(new PlaySoundEffectEvent(sound));
  }
}
