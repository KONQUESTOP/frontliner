import {
  Cell,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { Intent } from "@openfront/engine-api/Schemas";
import { renderNumber, renderTroops } from "@openfront/engine-lib/Format";
import { EventBus } from "@openfront/shared/EventBus";
import { html, LitElement, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { setBootcampOffered } from "../../../BootCampFlags";
import { gamePortal } from "../../../GamePortal";
import {
  AttackRatioEvent,
  InputHandler,
  ReplaySpeedChangeEvent,
} from "../../../InputHandler";
import { Platform } from "../../../Platform";
import { PlaySoundEffectEvent, SoundEffect } from "../../../sound/Sounds";
import {
  GoToPlayerEvent,
  GoToPositionEvent,
  TransformHandler,
} from "../../../TransformHandler";
import { PauseGameIntentEvent, SetIntentGateEvent } from "../../../Transport";
import { UIState } from "../../../UIState";
import { ReplaySpeedMultiplier } from "../../../utilities/ReplaySpeedMultiplier";
import { exitGame, homeHref, translateText } from "../../../Utils";
import { GameView } from "../../../view";
import { PlayerView } from "../../../view/PlayerView";
import {
  BootCampAction,
  BootCampFacts,
  BootCampTarget,
  BootCampVerdict,
  cardText,
  clampCenter,
  drifted,
  hudFor,
  inCircle,
  inSafeRect,
  initialPacer,
  judge,
  MapBounds,
  MIN_HIT_PX,
  nudgeKey,
  PacerEffect,
  PacerEvent,
  PacerState,
  pacer,
  pickSafeTarget,
  PINNED_COLORS,
  Point,
  Position,
  progressIndex,
  Rect,
  REGROUP_COUNTDOWN_S,
  INCOMING_MS,
  rivalBySpawnX,
  RUSTWALL_NAME,
  TIDEBREAKER_NAME,
  SafeRect,
  showIdleHand,
  SPAWN_ZONE,
  Step,
  stepFor,
  StepId,
  STRAIT,
  STRAIT_X,
  SUGGESTED_RATIO,
  armyRatioDone,
  Beat,
  LOW_TROOP_SHARE,
} from "../../BootCamp";
import { BootCampHud, BootCampHudEvent } from "../../BootCampEvents";
import { OnboardingLowTroopsEvent } from "../../Onboarding";
import { TutorialHighlight, TutorialHighlightEvent } from "../../Tutorial";
import "./BootCampCard";
import type { CardView } from "./BootCampCard";
import "./BootCampEnd";
import type { BootCampNext, BootCampStats } from "./BootCampEnd";
import "./BootCampSpotlight";
import type { BootCampSpotlight, ScreenCircle } from "./BootCampSpotlight";

/** How often (in ticks) the whole map is re-read for targets. */
const SCAN_TICKS = 5;
/** How long a nudge (refused action) and the low-troops chip stay up. */
const NUDGE_MS = 1500;
const LOW_TROOPS_MS = 2500;
/** How long the ring pulses harder after an idle re-pause. */
const PULSE_MS = 1500;
/** Troops just sent count as gone this long (clicks within a tick). */
const IN_FLIGHT_MS = 400;
/** Map marker radius in tiles, for targets without a size of their own. */
const TARGET_RADIUS_TILES = 4;
/** How far past our border the grow target sits at most, in tiles. */
const EXPAND_REACH_TILES = 10;
/** Directions tried for the grow target, in degrees off the goal's. */
const EXPAND_TURNS = [0, 30, -30, 60, -60, 90, -90];
/** Target candidates kept per step, and their minimum spacing in tiles. */
const MAX_CANDIDATES = 8;
const CANDIDATE_SPACING = 5;
/** The silo's marker sits this many tiles beside it, toward the player. */
const BESIDE_TILES = 5;
/** Least time between two automatic pans while nothing changed, in ms. */
const PAN_COOLDOWN_MS = 2500;
/** Margin around the ring that counts as a comfortable place for it. */
const COMFY_PAD_PX = 28;
/** How far the amber pill reaches right of the ring. */
const PILL_REACH_PX = 130;
/** Zoom after spawn, as a multiple of the scale that fits the whole map. */
const SPAWN_ZOOM = 2;
/** Where the port sits across the screen on the aim beat. */
const AIM_SCREEN_X = 0.6;
/** On the aim beat, the tap point's clearance from the HUD, in px. */
const AIM_TAP_PX = 40;
/** A second aim point, still inside the small nuke's inner blast. */
const AIM_OFFSET_TILES = 7;
/** The nations' spawn points (resources/maps/tutorial/manifest.json). */
const RUSTWALL_HOME: Point = { x: 38, y: 49 };
const TIDEBREAKER_HOME: Point = { x: 175, y: 84 };
/** Below this viewport height the card is one docked line. */
const COMPACT_HEIGHT = 520;

/** The facts scan() reads off the game; the overlay adds the rest. */
interface ScannedFacts {
  hasSpawned: boolean;
  rustwallAlive: boolean;
  tidebreakerAlive: boolean;
  ownsSilo: boolean;
  siloReloading: boolean;
  bombFired: boolean;
  bombLanded: boolean;
  boatToTidebreaker: boolean;
  ashore: boolean;
}

/**
 * Leaves Boot Camp for a Quick Skirmish: home with ?quick_skirmish, which
 * Main turns into start-quick-skirmish (Main ignores that event while a game
 * is running, the same reason Replay goes through ?bootcamp).
 */
function startQuickSkirmishFromGame(): void {
  window.location.href = `${homeHref()}?quick_skirmish`;
}

/**
 * Boot Camp (BootCamp.ts, spec "Frontliner tutorial"): the in-game side.
 * OnboardingOverlay hands it the game on a tutorial game. Each tick it
 * reads the facts off the game; stepFor() names the step and beat, and the
 * pacer says when to pause, unpause (always before an intent it lets
 * through), fast-forward, flash a result, re-pause when idle or restart.
 * It gates every intent through the Transport, draws Rook's card, the
 * spotlight and the end card, and hides the HUD the player doesn't need yet.
 */
@customElement("boot-camp-overlay")
export class BootCampOverlay extends LitElement {
  public game!: GameView;
  public eventBus!: EventBus;
  public transformHandler!: TransformHandler;
  public uiState!: UIState;
  public inputHandler: InputHandler | undefined;

  @state() private card: CardView | null = null;
  @state() private endStats: BootCampStats | null = null;
  @state() private dim: "none" | "hole" | "full" = "none";
  @state() private pill: string | null = null;
  @state() private idleHand = false;
  @state() private pulsing = false;
  @state() private banner: string | null = null;
  @state() private lowTroopsText: string | null = null;
  @state() private rivalNames: { text: string; color: string }[] = [];
  @state() private boxCount = 0;

  private started = false;
  private ps: PacerState = initialPacer();
  /** The step and beat last sent to the pacer. */
  private pos: Position | null = null;
  private maxIndex = 0;

  // What only the overlay knows.
  private deployed = false;
  private deployAt = 0;
  private armyOk = false;
  private armyStartRatio: number | null = null;
  private peakTiles = 0;
  private expansionsDone = 0;
  private pendingExpansions = 0;
  private rivalsSeen = false;

  // What scan() read last.
  private facts: ScannedFacts = {
    hasSpawned: false,
    rustwallAlive: true,
    tidebreakerAlive: true,
    ownsSilo: false,
    siloReloading: false,
    bombFired: false,
    bombLanded: false,
    boatToTidebreaker: false,
    ashore: false,
  };
  private tiles = 0;
  private busy = false;
  private outgoing = 0;
  /** Attacks ended; "settled" waits until the next click would be accepted. */
  private settlePending = false;
  private steerPhase: string | null = null;
  private siloReadiness = 0;
  private rustwall: PlayerView | null = null;
  private tidebreaker: PlayerView | null = null;
  private rustwallNukeSeen = false;
  private incomingShown = false;
  /** Target candidates in tiles, best first, for the current step. */
  private candidates: Point[] = [];
  private siloTile: Point | null = null;
  /** The target is free land on the way (Rustwall or the coast is not reached yet). */
  private approach: "silo" | "coast" | null = null;
  private portTile: Point | null = null;
  private warshipTile: Point | null = null;

  // Feedback.
  private resultStep: StepId | null = null;
  private resultText: string | null = null;
  private resultHint: string | null = null;
  private again = false;
  private nudgeText: string | null = null;
  private nudgeUntil = 0;
  private lowUntil = 0;
  private lowShown = false;
  private incomingUntil = 0;
  private pulseUntil = 0;
  private regroupLeft = 0;
  private regroupTimer: ReturnType<typeof setInterval> | null = null;

  // Numbers for the done lines.
  private stepStartedAt = 0;
  private lastShownStep: Step | null = null;
  private rejects = 0;
  private growBefore = 0;
  private maxTroopsAtSpawn = 0;
  private siloGoldBefore = 0n;

  // Camera and marker.
  private frameId: number | null = null;
  private lastFrameAt = 0;
  private panKey = "";
  private anchor: Point | null = null;
  private lastPanAt = -Infinity;
  private targetScreen: Point | null = null;
  private targetTile: Point | null = null;

  // HUD.
  private hudKey = "";
  private highlight: TutorialHighlight | null = null;
  private markedId: number | null = null;
  private cardKey = "";

  private emittingPause = false;
  private inFlight: { troops: number; at: number }[] = [];
  private disposed = false;

  createRenderRoot() {
    return this;
  }

  /** Starts Boot Camp: gates intents, hides the HUD extras, runs the loop. */
  start() {
    this.eventBus.emit(new SetIntentGateEvent(this.gate));
    document.body.classList.add("fl-bootcamp");
    document.addEventListener("keydown", this.onKeyDown);
    this.lastFrameAt = performance.now();
    this.frameId = requestAnimationFrame(this.loop);
  }

  /** Tears everything down (game left or element removed). */
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.frameId !== null) cancelAnimationFrame(this.frameId);
    this.frameId = null;
    if (this.regroupTimer !== null) clearInterval(this.regroupTimer);
    document.removeEventListener("keydown", this.onKeyDown);
    this.releaseHud();
    if (this.ps.fast) this.setSpeed(false);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.dispose();
  }

  /** For the test bot: where Boot Camp is, and where to click. */
  get debug() {
    return {
      step: this.ps.step,
      beat: this.ps.beat,
      phase: this.ps.phase,
      index: this.maxIndex,
      paused: this.ps.paused,
      fast: this.ps.fast,
      ended: this.ps.ended,
      target:
        this.targetScreen === null
          ? null
          : { x: this.targetScreen.x, y: this.targetScreen.y },
      tile: this.targetTile,
    };
  }

  // ------------------------------------------------------------------ ticks

  tick() {
    if (this.disposed) return;
    const me = this.game.myPlayer();
    if (me === null) return;
    const step = this.ps.step;
    this.scanUnits(me);
    if (
      this.game.ticks() % SCAN_TICKS === 0 ||
      !this.started ||
      step === "drop" ||
      step === "land" ||
      this.candidates.length === 0
    ) {
      this.scanMap(me);
    }
    this.started = true;
    this.evaluate();
  }

  /** The facts stepFor() needs, from scan() and the overlay's own. */
  private factsNow(): BootCampFacts {
    return {
      ...this.facts,
      deployed: this.deployed,
      peakTiles: this.peakTiles,
      expansionsDone: this.expansionsDone,
      armyDone: this.armyOk,
      bombPicked: this.uiState.ghostStructure === UnitType.AtomBomb,
    };
  }

  /**
   * Works out the step and beat and tells the pacer when they change. Runs
   * every game tick and every frame: while paused, the slider and the build
   * bar still move the player on.
   */
  private evaluate() {
    if (!this.started || this.ps.ended !== null) return;
    if (
      this.ps.step === "army" &&
      this.ps.phase !== "RESULT" &&
      this.armyStartRatio !== null &&
      this.uiState.attackRatio !== this.armyStartRatio &&
      armyRatioDone(this.uiState.attackRatio)
    ) {
      this.armyOk = true;
    }
    const next = stepFor(this.factsNow());
    if (
      this.pos !== null &&
      this.pos.step === next.step &&
      this.pos.beat === next.beat
    ) {
      return;
    }
    this.pos = next;
    this.maxIndex = progressIndex(this.maxIndex, next.step);
    this.send({ type: "enter", step: next.step, beat: next.beat });
    this.updateHud();
  }

  private loop = () => {
    this.frameId = requestAnimationFrame(this.loop);
    const now = performance.now();
    const dt = Math.min(250, now - this.lastFrameAt);
    this.lastFrameAt = now;
    if (!this.started || this.disposed) return;
    this.evaluate();
    if (this.ps.ended === null) {
      this.send({
        type: "tick",
        dtMs: dt,
        tiles: this.facts.hasSpawned ? this.tiles : 1,
        busy: this.busy,
      });
    }
    if (this.lowShown && now >= this.lowUntil) {
      this.lowShown = false;
      this.lowTroopsText = null;
      this.eventBus.emit(new OnboardingLowTroopsEvent(false));
    }
    if (this.banner !== null && now >= this.incomingUntil) this.banner = null;
    const pulsing = now < this.pulseUntil;
    if (pulsing !== this.pulsing) this.pulsing = pulsing;
    this.placeFrame(now);
    this.refreshCard(now);
  };

  // ------------------------------------------------------------------ scan

  /** Reads units, attacks and rivals (cheap; every tick). */
  private scanUnits(me: PlayerView) {
    const g = this.game;
    this.facts.hasSpawned = me.hasSpawned();
    this.tiles = me.numTilesOwned();
    if (this.facts.hasSpawned) {
      this.peakTiles = Math.max(this.peakTiles, this.tiles);
    }

    let rustwall: PlayerView | null = null;
    let tidebreaker: PlayerView | null = null;
    for (const p of g.playerViews()) {
      if (p.type() !== PlayerType.Nation) continue;
      const spawn = p.state.spawnTile;
      if (spawn === undefined) continue;
      if (rivalBySpawnX(g.x(spawn)) === "rustwall") rustwall ??= p;
      else tidebreaker ??= p;
    }
    if (rustwall !== null && tidebreaker !== null) this.rivalsSeen = true;
    this.rustwall = rustwall;
    this.tidebreaker = tidebreaker;
    this.facts.rustwallAlive = rustwall?.isAlive() ?? !this.rivalsSeen;
    this.facts.tidebreakerAlive = tidebreaker?.isAlive() ?? !this.rivalsSeen;

    const tileOf = (u: { tile(): number } | undefined): Point | null =>
      u === undefined ? null : { x: g.x(u.tile()), y: g.y(u.tile()) };
    this.siloTile = rustwall?.isAlive()
      ? tileOf(rustwall.units(UnitType.MissileSilo)[0])
      : null;
    this.portTile = tidebreaker?.isAlive()
      ? tileOf(tidebreaker.units(UnitType.Port)[0])
      : null;
    this.warshipTile = tidebreaker?.isAlive()
      ? tileOf(tidebreaker.units(UnitType.Warship)[0])
      : null;

    const mySilo = me.units(UnitType.MissileSilo)[0];
    this.facts.ownsSilo = mySilo !== undefined;
    this.facts.siloReloading = mySilo?.isInCooldown() === true;
    this.siloReadiness = mySilo?.missileReadinesss() ?? 0;

    const bombs = me.units(UnitType.AtomBomb);
    if (bombs.length > 0 && !this.facts.bombFired) {
      this.facts.bombFired = true;
      // The bomb stays picked once fired; the next clicks should attack.
      this.inputHandler?.setGhostStructure(null);
    }
    this.facts.bombLanded = this.facts.bombFired && bombs.length === 0;

    const boats = me.units(UnitType.TransportShip);
    this.facts.boatToTidebreaker = boats.some((b) => {
      const dst = b.targetTile();
      return dst !== undefined && g.x(dst) > STRAIT_X;
    });

    const outgoing = me.outgoingAttacks().length;
    this.busy = outgoing > 0 || boats.length > 0 || bombs.length > 0;
    if (this.outgoing > 0 && outgoing === 0) {
      this.expansionsDone += this.pendingExpansions;
      this.pendingExpansions = 0;
      this.settlePending = true;
    }
    if (outgoing > 0) this.settlePending = false;
    this.outgoing = outgoing;
    // Pausing on "Again!" while the army is spent would only reject the
    // player's next click: let troops regrow first.
    if (this.settlePending && this.shareAfterRatio(me) >= LOW_TROOP_SHARE * 2) {
      this.settlePending = false;
      this.send({ type: "settled" });
    }

    if (
      !this.rustwallNukeSeen &&
      rustwall !== null &&
      rustwall.units(UnitType.AtomBomb).length > 0
    ) {
      this.rustwallNukeSeen = true;
      if (this.deployed) this.showIncoming();
    }
  }

  /**
   * Reads the map for the step's target candidates (best first), and
   * whether we're ashore on Tidebreaker's island.
   */
  private scanMap(me: PlayerView) {
    const g = this.game;
    const mine = me.smallID();
    const rw = this.rustwall?.isAlive() ? this.rustwall : null;
    const tb = this.tidebreaker?.isAlive() ? this.tidebreaker : null;
    const rwID = rw?.smallID() ?? -1;
    const tbID = tb?.smallID() ?? -1;
    const myLoc = me.nameLocation() ?? SPAWN_ZONE;
    const goal = rw?.nameLocation() ?? STRAIT;
    const tbLoc = tb?.nameLocation() ?? STRAIT;
    const d2 = (a: Point, x: number, y: number) =>
      (x - a.x) * (x - a.x) + (y - a.y) * (y - a.y);

    const frontier: { x: number; y: number; d: number }[] = [];
    const rwEdge: { x: number; y: number; d: number }[] = [];
    const tbEdge: { x: number; y: number; d: number }[] = [];
    const tbCoast: { x: number; y: number; d: number }[] = [];
    const rwAny: { x: number; y: number; d: number }[] = [];
    const tbAny: { x: number; y: number; d: number }[] = [];
    let ashore = false;
    let hasCoast = false;

    const w = g.width();
    const h = g.height();
    const offsets = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const t = g.ref(x, y);
        const owner = g.ownerID(t);
        if (owner === tbID) {
          if (g.isShore(t)) tbCoast.push({ x, y, d: d2(STRAIT, x, y) });
          if (tbAny.length < 4000) tbAny.push({ x, y, d: d2(myLoc, x, y) });
          continue;
        }
        if (owner === rwID) {
          if (rwAny.length < 4000) rwAny.push({ x, y, d: d2(myLoc, x, y) });
          continue;
        }
        if (owner !== mine) continue;
        if (x > STRAIT_X) ashore = true;
        if (g.isShore(t)) hasCoast = true;
        for (const [dx, dy] of offsets) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const n = g.ref(nx, ny);
          const no = g.ownerID(n);
          if (no === rwID) {
            rwEdge.push({ x: nx, y: ny, d: d2(goal, nx, ny) });
          } else if (no === tbID) {
            ashore = true;
            tbEdge.push({ x: nx, y: ny, d: d2(tbLoc, nx, ny) });
          } else if (no === 0 && g.isLand(n)) {
            frontier.push({ x: nx, y: ny, d: d2(goal, nx, ny) });
          }
        }
      }
    }
    this.facts.ashore = ashore;

    const step = this.pos?.step ?? "briefing";
    const beat = this.pos?.beat ?? null;
    let list: Point[] = [];
    switch (step) {
      case "drop":
        list = [{ x: SPAWN_ZONE.x, y: SPAWN_ZONE.y }];
        break;
      case "grow":
        list = spaced(frontier).map((c) => this.intoFreeLand(c, goal) ?? c);
        break;
      case "silo": {
        this.approach = rwEdge.length === 0 ? "silo" : null;
        if (rwEdge.length === 0) {
          // Not touching Rustwall yet: a click on its land would do
          // nothing, so grow toward it through the free land between.
          list = spaced(frontier).map((c) => this.intoFreeLand(c, goal) ?? c);
          if (list.length === 0) list = spaced(rwAny);
          break;
        }
        const edge = spaced(rwEdge);
        const s = this.siloTile;
        list = s !== null ? [this.beside(s, myLoc, rwID) ?? s, ...edge] : edge;
        break;
      }
      case "launch":
        // Beside the port (inside the blast), so the sprite stays visible
        // and the ring clears a phone's side buttons; the port itself next.
        list =
          beat === "aim" && this.portTile !== null
            ? [
                this.beside(this.portTile, myLoc, tbID),
                this.toward(this.portTile, myLoc, AIM_OFFSET_TILES),
                // Due west: the port sits on the map's east edge, which the
                // camera cannot pan past on a narrow screen.
                this.toward(
                  this.portTile,
                  { x: this.portTile.x - 1, y: this.portTile.y },
                  AIM_OFFSET_TILES,
                ),
                this.portTile,
              ].filter((p): p is Point => p !== null)
            : [];
        break;
      case "land":
        if (beat === "push") {
          list = spaced(tbEdge.length > 0 ? tbEdge : tbAny);
        } else if (beat === "boat") {
          // Boats leave from our coast: without one, grow to the water first.
          this.approach = hasCoast ? null : "coast";
          list = hasCoast
            ? spaced(tbCoast)
            : spaced(frontier).map((c) => this.intoFreeLand(c, goal) ?? c);
        }
        break;
      default:
        list = [];
    }
    if (step !== "silo" && !(step === "land" && beat === "boat")) {
      this.approach = null;
    }
    this.candidates = list;
  }

  /**
   * A point BESIDE_TILES from a sprite, toward `from`, still on `owner`'s
   * land, so the marker doesn't cover what it points at.
   */
  /** A point `tiles` from `s` toward `from`, on the map. */
  private toward(s: Point, from: Point, tiles: number): Point | null {
    const dx = from.x - s.x;
    const dy = from.y - s.y;
    const len = Math.hypot(dx, dy);
    if (len === 0) return null;
    const x = Math.round(s.x + (dx / len) * tiles);
    const y = Math.round(s.y + (dy / len) * tiles);
    return this.game.isValidCoord(x, y) ? { x, y } : null;
  }

  private beside(s: Point, from: Point, owner: number): Point | null {
    const g = this.game;
    const dx = from.x - s.x;
    const dy = from.y - s.y;
    const len = Math.hypot(dx, dy) || 1;
    for (let k = BESIDE_TILES; k >= 2; k--) {
      const x = Math.round(s.x + (dx / len) * k);
      const y = Math.round(s.y + (dy / len) * k);
      if (g.isValidCoord(x, y) && g.ownerID(g.ref(x, y)) === owner) {
        return { x, y };
      }
    }
    return null;
  }

  /**
   * Walks from a free tile at our border up to EXPAND_REACH_TILES toward
   * `goal` on free land, and returns the farthest tile reached with no one's
   * land under the marker; tries directions further off if there's none.
   */
  private intoFreeLand(from: Point, goal: Point): Point | null {
    const g = this.game;
    const toward = Math.atan2(goal.y - from.y, goal.x - from.x);
    for (const turn of EXPAND_TURNS) {
      const a = toward + (turn * Math.PI) / 180;
      let best: Point | null = null;
      for (let i = 1; i <= EXPAND_REACH_TILES; i++) {
        const x = Math.round(from.x + Math.cos(a) * i);
        const y = Math.round(from.y + Math.sin(a) * i);
        if (!g.isValidCoord(x, y)) break;
        const t = g.ref(x, y);
        if (!g.isLand(t) || g.hasOwner(t)) break;
        if (this.noOwnerNear(x, y)) best = { x, y };
      }
      if (best !== null) return best;
    }
    return null;
  }

  private noOwnerNear(x: number, y: number): boolean {
    const g = this.game;
    const r = TARGET_RADIUS_TILES;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > r * r) continue;
        if (!g.isValidCoord(x + dx, y + dy)) continue;
        if (g.hasOwner(g.ref(x + dx, y + dy))) return false;
      }
    }
    return true;
  }

  // ------------------------------------------------------------------ pacer

  /** Feeds the pacer and carries out its effects in order; true = allow. */
  private send(event: PacerEvent): boolean {
    const r = pacer(this.ps, event);
    this.ps = r.state;
    let allow = false;
    for (const fx of r.effects) {
      if (fx.kind === "allow") allow = true;
      else this.apply(fx);
    }
    return allow;
  }

  private apply(fx: Exclude<PacerEffect, { kind: "allow" }>) {
    switch (fx.kind) {
      case "pause":
        this.setPaused(true);
        break;
      case "unpause":
        this.setPaused(false);
        break;
      case "speed":
        this.setSpeed(fx.fast);
        break;
      case "show":
        this.onShow(fx.step, fx.beat);
        break;
      case "result":
        this.onResult(fx.step);
        break;
      case "pulse":
        this.pulseUntil = performance.now() + PULSE_MS;
        // The target may have scrolled away while idle: bring it back.
        this.lastPanAt = -Infinity;
        this.anchor = null;
        break;
      case "again":
        this.again = true;
        break;
      case "regroup":
        this.startRegroup();
        break;
      case "skip":
        this.finishSkip();
        break;
      case "won":
        this.finishWon();
        break;
    }
  }

  /** Pauses or unpauses through the one toggle_pause the gate lets by. */
  private setPaused(paused: boolean) {
    this.emittingPause = true;
    try {
      this.eventBus.emit(new PauseGameIntentEvent(paused));
    } finally {
      this.emittingPause = false;
    }
    // The map holds still while paused: read the targets off it now, or a
    // marker up to SCAN_TICKS old could sit on land just taken.
    const me = this.game.myPlayer();
    if (paused && me !== null && this.started) this.scanMap(me);
  }

  private setSpeed(fast: boolean) {
    this.eventBus.emit(
      new ReplaySpeedChangeEvent(
        fast ? ReplaySpeedMultiplier.fastest : ReplaySpeedMultiplier.normal,
      ),
    );
  }

  private onShow(step: Step, beat: Beat | null) {
    const now = performance.now();
    const me = this.game.myPlayer();
    this.again = false;
    this.resultStep = null;
    this.resultText = null;
    this.resultHint = null;
    if (step !== this.lastShownStep) {
      this.stepStartedAt = now;
      this.rejects = 0;
    }
    this.lastShownStep = step;
    switch (step) {
      case "briefing":
        this.eventBus.emit(
          new GoToPositionEvent(this.game.width() / 2, this.game.height() / 2),
        );
        break;
      case "grow":
        this.growBefore = this.tiles;
        break;
      case "army":
        this.armyStartRatio = this.uiState.attackRatio;
        break;
      case "silo":
        this.siloGoldBefore = me?.gold() ?? 0n;
        if (this.rustwallNukeSeen) this.showIncoming();
        break;
      case "land":
        if (beat === "en_route") this.sound("transport-ship");
        break;
      default:
        break;
    }
    // Scan for the new step's targets now, not up to SCAN_TICKS later.
    if (me !== null) this.scanMap(me);
    this.panKey = "";
    this.updateHud();
  }

  private onResult(step: StepId) {
    const me = this.game.myPlayer();
    const now = performance.now();
    this.resultStep = step;
    this.resultHint = null;
    switch (step) {
      case "drop":
        this.resultText = translateText("ftut.done.drop");
        this.sound("spawn");
        if (me !== null) {
          this.maxTroopsAtSpawn = this.game.config().maxTroops(me);
          this.zoomToPlayer(me);
        }
        break;
      case "grow":
        this.resultText = translateText("ftut.done.grow", {
          before: renderNumber(this.growBefore),
          after: renderNumber(this.tiles),
        });
        this.sound("ka-ching");
        break;
      case "army":
        this.resultText = this.armyChip();
        this.sound("ka-ching");
        break;
      case "silo": {
        const gained = (me?.gold() ?? 0n) - this.siloGoldBefore;
        this.resultText = translateText("ftut.done.silo", {
          gold: renderNumber(gained > 0n ? gained : 0n),
        });
        this.resultHint = translateText("ftut.gold_hint");
        this.sound("conquered");
        break;
      }
      case "launch":
        this.resultText = translateText("ftut.done.launch");
        this.sound("atom-hit");
        break;
      default:
        this.resultText = null;
    }
    this.track("bootcamp_step_done", {
      step,
      ms: Math.round(now - this.stepStartedAt),
      rejects: this.rejects,
    });
    this.updateHud();
  }

  private armyChip(): string {
    const me = this.game.myPlayer();
    const now = me === null ? 0 : this.game.config().maxTroops(me);
    return translateText("ftut.army.max", {
      before: renderTroops(this.maxTroopsAtSpawn || now),
      after: renderTroops(now),
    });
  }

  /** Eases the camera onto the player at about twice the fit-the-map zoom. */
  private zoomToPlayer(me: PlayerView) {
    const rect = this.transformHandler.boundingRect();
    const fit = Math.min(
      rect.width / this.game.width(),
      rect.height / this.game.height(),
    );
    // Never so far out that the map's edge shows.
    const cover = Math.max(
      rect.width / this.game.width(),
      rect.height / this.game.height(),
    );
    this.eventBus.emit(
      new GoToPlayerEvent(me, Math.max(cover, fit * SPAWN_ZOOM)),
    );
  }

  private showIncoming() {
    if (this.incomingShown) return;
    this.incomingShown = true;
    this.incomingUntil = performance.now() + INCOMING_MS;
    this.banner = translateText("ftut.incoming");
    this.sound("nuke-warning");
  }

  // ------------------------------------------------------------------ gate

  /** Transport's intent gate: true lets the intent through. */
  private gate = (intent: Intent): boolean => {
    // Only Boot Camp pauses: the pause hotkey or settings would desync it.
    if (intent.type === "toggle_pause") return this.emittingPause;
    if (this.ps.ended === "won") return true;
    if (this.ps.ended !== null) return false;
    const pos: Position =
      this.ps.phase === "RESULT" && this.ps.pending !== null
        ? this.ps.pending
        : { step: this.ps.step ?? "briefing", beat: this.ps.beat };
    const action = this.actionOf(intent);
    const share = this.shareAfter(intent);
    const verdict: BootCampVerdict = judge(pos.step, pos.beat, action, share);
    const now = performance.now();
    if (verdict === "ok") {
      if (intent.type === "attack" || intent.type === "boat") {
        this.inFlight.push({ troops: intent.troops ?? 0, at: now });
        if (
          pos.step === "grow" &&
          action.kind === "attack" &&
          action.target === "free"
        ) {
          this.pendingExpansions++;
        }
      }
      if (action.kind === "build" && action.atomBomb) {
        this.sound("atom-launch");
      } else if (action.kind !== "other") {
        this.sound("click");
      }
      if (action.kind === "other") return true;
      return this.send({ type: "accepted" });
    }
    this.rejects++;
    const key = nudgeKey(pos.step, verdict);
    if (verdict === "low_troops") {
      this.lowUntil = now + LOW_TROOPS_MS;
      this.lowTroopsText = translateText("ftut.low_troops");
      if (!this.lowShown) {
        this.lowShown = true;
        this.eventBus.emit(new OnboardingLowTroopsEvent(true));
      }
      // Troops only grow while the game runs: paused, the player could
      // only wait forever. Run it (as for an accepted action, without
      // letting this one through); the idle rule pauses again later.
      if (this.ps.paused) this.send({ type: "accepted" });
    } else {
      this.nudgeText = key === null ? null : translateText(key);
      this.nudgeUntil = now + NUDGE_MS;
    }
    return false;
  };

  private actionOf(intent: Intent): BootCampAction {
    const g = this.game;
    switch (intent.type) {
      case "spawn":
        return {
          kind: "spawn",
          inZone: inCircle(SPAWN_ZONE, g.x(intent.tile), g.y(intent.tile)),
        };
      case "attack":
        return {
          kind: "attack",
          target:
            intent.targetID === null
              ? "free"
              : this.targetOf(g.player(intent.targetID)),
        };
      case "boat":
        return { kind: "boat", target: this.targetOfTile(intent.dst) };
      case "build_unit":
        return {
          kind: "build",
          atomBomb: intent.unit === UnitType.AtomBomb,
          onTarget: this.inBlast(intent.tile),
        };
      case "delete_unit":
        return { kind: "delete_unit" };
      default:
        return { kind: "other" };
    }
  }

  private targetOf(p: PlayerView): BootCampTarget {
    if (p.type() !== PlayerType.Nation) return "other";
    const spawn = p.state.spawnTile;
    if (spawn === undefined) return "other";
    return rivalBySpawnX(this.game.x(spawn));
  }

  private targetOfTile(tile: number): BootCampTarget {
    const owner = this.game.playerBySmallID(this.game.ownerID(tile));
    if (owner.isPlayer()) return this.targetOf(owner as PlayerView);
    return "free";
  }

  /** Whether an atom bomb on `tile` would hit Tidebreaker's port. */
  private inBlast(tile: number): boolean {
    const t = this.portTile ?? this.tidebreaker?.nameLocation() ?? null;
    if (t === null) return false;
    const r = this.game.config().nukeMagnitudes(UnitType.AtomBomb).outer;
    const dx = this.game.x(tile) - t.x;
    const dy = this.game.y(tile) - t.y;
    return dx * dx + dy * dy <= r * r;
  }

  /** The troop share left after one click at the current slider. */
  private shareAfterRatio(me: PlayerView): number {
    return (
      (me.troops() * (1 - this.uiState.attackRatio)) /
      Math.max(this.game.config().maxTroops(me), 1)
    );
  }

  /** Our troops after this intent, less those just sent, over our max. */
  private shareAfter(intent: Intent): number {
    const me = this.game.myPlayer();
    if (me === null) return 0;
    const sending =
      intent.type === "attack" || intent.type === "boat"
        ? (intent.troops ?? 0)
        : 0;
    const now = performance.now();
    this.inFlight = this.inFlight.filter((s) => now - s.at < IN_FLIGHT_MS);
    const sent = this.inFlight.reduce((sum, s) => sum + s.troops, 0);
    return (
      Math.max(0, me.troops() - sent - sending) /
      Math.max(this.game.config().maxTroops(me), 1)
    );
  }

  // ------------------------------------------------------------- HUD state

  /** Locks the HUD by progress, and points at the step's HUD element. */
  private updateHud() {
    if (this.ps.ended !== null) return;
    const pos = this.pos ?? { step: "briefing" as Step, beat: null };
    const unlocks = hudFor(this.maxIndex);
    const hud: BootCampHud = {
      gold: unlocks.gold || this.resultStep === "silo",
      slider: unlocks.slider,
      buildBar: unlocks.buildBar,
      dimBuild: pos.step === "launch" && pos.beat !== "charging",
      suggestRatio:
        pos.step === "army" && this.ps.phase !== "RESULT"
          ? SUGGESTED_RATIO
          : null,
    };
    const key = JSON.stringify(hud);
    if (key !== this.hudKey) {
      this.hudKey = key;
      this.eventBus.emit(new BootCampHudEvent(hud));
    }
    const highlight: TutorialHighlight | null =
      this.ps.step === "launch" &&
      this.ps.beat === "pick" &&
      this.ps.phase !== "RESULT"
        ? "atom"
        : null;
    if (highlight !== this.highlight) {
      this.highlight = highlight;
      this.eventBus.emit(new TutorialHighlightEvent(highlight));
    }
    const rival =
      pos.step === "silo"
        ? this.rustwall
        : pos.step === "launch" || pos.step === "land"
          ? this.tidebreaker
          : null;
    const id = rival?.isAlive() ? rival.smallID() : null;
    if (id !== this.markedId) {
      this.markedId = id;
      this.game.setMarkedPlayers(id === null ? null : new Set([id]));
    }
  }

  /** Clears everything Boot Camp put on the HUD. */
  private releaseHud() {
    document.body.classList.remove("fl-bootcamp");
    this.eventBus.emit(new SetIntentGateEvent(null));
    this.eventBus.emit(new BootCampHudEvent(null));
    this.hudKey = "";
    if (this.highlight !== null) {
      this.highlight = null;
      this.eventBus.emit(new TutorialHighlightEvent(null));
    }
    if (this.lowShown) {
      this.lowShown = false;
      this.eventBus.emit(new OnboardingLowTroopsEvent(false));
    }
    this.game.setMarkedPlayers(null);
    this.markedId = null;
  }

  // ---------------------------------------------------------------- endings

  private startRegroup() {
    this.track("bootcamp_restart", { step: this.ps.step });
    this.regroupLeft = REGROUP_COUNTDOWN_S;
    this.regroupTimer = setInterval(() => {
      this.regroupLeft--;
      if (this.regroupLeft <= 0) {
        if (this.regroupTimer !== null) clearInterval(this.regroupTimer);
        this.regroupTimer = null;
        this.restart();
      }
    }, 1000);
  }

  /**
   * Starts Boot Camp afresh: back to the menu, which (on ?bootcamp) fires
   * the same start-tutorial event as the home page's entry points.
   */
  private restart() {
    this.dispose();
    window.location.href = `${homeHref()}?bootcamp`;
  }

  /**
   * Skip (button or Esc): never offered again. On the web it's back to the
   * menu; on a game portal, where players expect to be playing within
   * seconds, straight into a Quick Skirmish instead.
   */
  private finishSkip() {
    this.track("bootcamp_skip", { step: this.ps.step });
    setBootcampOffered();
    this.dispose();
    if (gamePortal.isOnGamePortal()) {
      startQuickSkirmishFromGame();
    } else {
      exitGame();
    }
  }

  private finishWon() {
    const me = this.game.myPlayer();
    const now = performance.now();
    this.releaseHud();
    this.track("bootcamp_won", { ms: Math.round(now - this.deployAt) });
    this.sound("victory");
    this.card = null;
    this.dim = "none";
    this.pill = null;
    this.targetScreen = null;
    this.targetTile = null;
    this.endStats = {
      timeMs: now - this.deployAt,
      tiles: me?.numTilesOwned() ?? this.peakTiles,
      rivals: 2,
    };
  }

  private onNext = (choice: BootCampNext) => {
    this.track("bootcamp_next", { choice });
    this.dispose();
    switch (choice) {
      case "play":
        startQuickSkirmishFromGame();
        break;
      case "menu":
        exitGame();
        break;
      case "replay":
        window.location.href = `${homeHref()}?bootcamp`;
        break;
    }
  };

  // ------------------------------------------------------------ user input

  private onDeploy = () => {
    if (this.deployed) return;
    this.deployed = true;
    this.deployAt = performance.now();
    this.sound("game-start");
    this.track("bootcamp_start", {});
    this.evaluate();
  };

  private onSkip = () => {
    if (this.ps.ended !== null) return;
    this.send({ type: "skip" });
  };

  private onArmyOk = () => {
    const delta = Math.round(
      (SUGGESTED_RATIO - this.uiState.attackRatio) * 100,
    );
    // AttackRatioEvent is relative, in percent points.
    this.eventBus.emit(new AttackRatioEvent(delta));
    this.armyOk = true;
    this.evaluate();
  };

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || this.ps.ended !== null || !this.started) return;
    // An Esc that closed something else (a dialog, a menu) is not a skip.
    if (e.defaultPrevented || e.repeat) return;
    // Esc first drops a picked bomb; only a second one skips.
    if (this.uiState.ghostStructure !== null) return;
    this.onSkip();
  };

  // ----------------------------------------------------------- per frame

  private toScreen = (p: Point): Point => {
    const s = this.transformHandler.worldToScreenCoordinates(
      new Cell(p.x + 0.5, p.y + 0.5),
    );
    return { x: s.x, y: s.y };
  };

  private rectOf(el: Element | null): Rect | null {
    if (el === null) return null;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return null;
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  }

  private safeRect(radiusPx: number): SafeRect {
    const blocked: Rect[] = [];
    for (const sel of [
      "[data-bc-card]",
      "control-panel [data-control-panel]",
      "unit-display .unit-display-root",
      "#game-right-hud",
      "attacks-display",
    ]) {
      const r = this.rectOf(document.querySelector(sel));
      if (r !== null) blocked.push(r);
    }
    return {
      view: {
        left: 0,
        top: 0,
        right: window.innerWidth,
        bottom: window.innerHeight,
      },
      blocked,
      radiusPx,
    };
  }

  private bounds(): MapBounds {
    const rect = this.transformHandler.boundingRect();
    const scale = this.transformHandler.scale;
    return {
      width: this.game.width(),
      height: this.game.height(),
      viewTilesW: rect.width / scale,
      viewTilesH: rect.height / scale,
    };
  }

  private pan(center: Point) {
    const c = clampCenter(center, this.bounds());
    this.lastPanAt = performance.now();
    this.eventBus.emit(new GoToPositionEvent(c.x, c.y));
  }

  /** The HUD element the step points at, on its own rect. */
  private hudTarget(): Rect | null {
    const s = this.ps;
    if (s.phase === "RESULT") return null;
    if (s.step === "army") {
      return (
        this.rectOf(
          document.querySelector('control-panel input[type="range"]'),
        ) ??
        this.rectOf(
          document.querySelector("control-panel [data-ratio-popup-button]"),
        )
      );
    }
    if (s.step === "launch" && s.beat === "pick") {
      // The tile can stretch across a phone's bar: outline its icon, padded.
      const icon = this.rectOf(
        document.querySelector('unit-display [data-unit="atom_bomb"] of-icon'),
      );
      if (icon === null) return null;
      const pad = 12;
      return {
        left: icon.left - pad,
        top: icon.top - pad,
        right: icon.right + pad,
        bottom: icon.bottom + pad,
      };
    }
    return null;
  }

  /** The marker radius in px for the current step. */
  private ringRadiusPx(): number {
    const scale = this.transformHandler.scale;
    let tiles = TARGET_RADIUS_TILES;
    if (this.ps.step === "drop") tiles = SPAWN_ZONE.radius;
    if (this.ps.step === "launch" && this.ps.beat === "aim") {
      tiles = this.game.config().nukeMagnitudes(UnitType.AtomBomb).outer;
    }
    return Math.max(MIN_HIT_PX / 2, tiles * scale);
  }

  /** Places the spotlight, ring, pills and chip; pans when it has to. */
  private placeFrame(now: number) {
    const spot = this.querySelector<BootCampSpotlight>("boot-camp-spotlight");
    const s = this.ps;
    const ended = s.ended !== null;
    const step = s.step;
    const showMarker =
      !ended &&
      step !== null &&
      step !== "briefing" &&
      s.phase !== "RESULT" &&
      !(step === "launch" && s.beat === "charging") &&
      !(step === "land" && s.beat === "en_route");

    // HUD target, or map target.
    const outline = showMarker ? this.hudTarget() : null;
    let ring: ScreenCircle | null = null;
    this.targetTile = null;
    if (showMarker && outline === null && this.candidates.length > 0) {
      const r = this.ringRadiusPx();
      // The blast ring may brush the HUD; the point the player taps may not.
      const aimBeat = step === "launch" && s.beat === "aim";
      // The amber pill sits right of the ring: keep it clear too.
      const base = this.safeRect(aimBeat ? Math.min(r, AIM_TAP_PX) : r);
      const safe: SafeRect = {
        ...base,
        view: { ...base.view, right: base.view.right - PILL_REACH_PX },
        blocked: base.blocked.map((b) => ({
          ...b,
          left: b.left - PILL_REACH_PX,
        })),
      };
      let pick = pickSafeTarget(
        this.candidates,
        safe,
        this.toScreen,
        this.bounds(),
      );
      if (pick?.kind === "pan") {
        // No room for the pill on the right: it flips left, so a spot that
        // only clears the ring beats a pan the map edge may not allow.
        const plain = pickSafeTarget(
          this.candidates,
          base,
          this.toScreen,
          this.bounds(),
        );
        if (plain?.kind === "marker") pick = plain;
      }
      if (pick !== null) {
        const screen = this.toScreen(pick.target);
        ring = { x: screen.x, y: screen.y, r };
        this.targetTile = { x: pick.target.x, y: pick.target.y };
        // Comfortable: the ring with a margin, and its pill on the right,
        // clear of the card, the HUD and the screen edges.
        const comfy =
          inSafeRect(screen, this.safeRect(r + COMFY_PAD_PX)) &&
          inSafeRect(
            { x: screen.x + r + PILL_REACH_PX / 2, y: screen.y },
            this.safeRect(PILL_REACH_PX / 2),
          );
        this.steerCamera(pick, now, comfy);
        // Off screen until the pan lands: no marker pointing nowhere.
        const off =
          screen.x < 0 ||
          screen.y < 0 ||
          screen.x > window.innerWidth ||
          screen.y > window.innerHeight;
        // While the game runs, a marker that would sit under the card or
        // the HUD waits for the pan instead.
        const hidden =
          off ||
          (s.phase === "RUNNING" && !inSafeRect(screen, this.safeRect(r)));
        if (pick.kind === "pan" && hidden) {
          ring = null;
          this.targetTile = null;
        }
      }
    }
    this.targetScreen =
      ring !== null
        ? { x: ring.x, y: ring.y }
        : outline !== null
          ? {
              x: (outline.left + outline.right) / 2,
              y: (outline.top + outline.bottom) / 2,
            }
          : null;

    // Dim: everything on the briefing and Regroup, around the target while
    // a card waits on the player, nothing while the game runs.
    const dim: "none" | "hole" | "full" =
      s.ended === "regroup" || (step === "briefing" && !ended)
        ? "full"
        : !ended && s.phase === "WAITING" && this.targetScreen !== null
          ? "hole"
          : "none";
    if (dim !== this.dim) this.dim = dim;

    const pillKey =
      step === null || ended || this.targetScreen === null
        ? null
        : this.approach !== null
          ? "ftut.pill.grow"
          : cardText(step, s.beat, Platform.isTouch).pill;
    const pill = pillKey === null ? null : translateText(pillKey);
    if (pill !== this.pill) this.pill = pill;
    const hand = showIdleHand(s) && this.targetScreen !== null;
    if (hand !== this.idleHand) this.idleHand = hand;

    // Rival name pills: both on the briefing, the step's rival after.
    // Before the nations spawn (the briefing is paused at the start) they
    // sit on the manifest's spawn points.
    type Pill = {
      p: PlayerView | null;
      name: string;
      home: Point;
      color: string;
    };
    const rw: Pill = {
      p: this.rustwall,
      name: RUSTWALL_NAME,
      home: RUSTWALL_HOME,
      color: PINNED_COLORS.rustwall,
    };
    const tb: Pill = {
      p: this.tidebreaker,
      name: TIDEBREAKER_NAME,
      home: TIDEBREAKER_HOME,
      color: PINNED_COLORS.tidebreaker,
    };
    const names: Pill[] = ended
      ? []
      : step === "briefing"
        ? [rw, tb]
        : step === "silo"
          ? [rw]
          : step === "launch" || step === "land"
            ? [tb]
            : [];
    const shown = names.filter(
      (n) => n.p === null || n.p.isAlive() || !n.p.hasSpawned(),
    );
    const namesKey = shown.map((n) => n.name).join("|");
    if (namesKey !== this.rivalNames.map((r) => r.text).join("|")) {
      this.rivalNames = shown.map((n) => ({ text: n.name, color: n.color }));
    }
    const rivals = shown.map((n) => {
      const loc = n.p?.nameLocation();
      if (loc === undefined) {
        return this.toScreen(n.home);
      }
      // On the map's own (smaller) name label: one clear name, not two.
      return this.toScreen({ x: loc.x, y: loc.y });
    });

    // Amber boxes on the port and warship while aiming.
    const boxes: Point[] = [];
    if (!ended && step === "launch" && s.beat === "aim") {
      if (this.portTile !== null) boxes.push(this.toScreen(this.portTile));
      if (this.warshipTile !== null)
        boxes.push(this.toScreen(this.warshipTile));
    }
    if (boxes.length !== this.boxCount) this.boxCount = boxes.length;

    const bar = this.rectOf(
      document.querySelector("control-panel [data-troop-bar]"),
    );
    spot?.frame({
      ring,
      outline,
      rivals,
      boxes,
      boxPx: Math.max(16, 3 * this.transformHandler.scale),
      lowTroopsAt:
        this.lowShown && bar !== null
          ? { x: (bar.left + bar.right) / 2, y: bar.top }
          : null,
    });
  }

  /**
   * Pans when the step's target is off the safe area (on a new card, or
   * when idle), or has moved more than a third of the screen since.
   */
  private steerCamera(
    pick: { kind: "marker" | "pan"; target: Point },
    now: number,
    comfy: boolean,
  ) {
    const s = this.ps;
    const key = `${s.step}:${s.beat}`;
    const enteredWaiting =
      s.phase === "WAITING" && this.steerPhase !== "WAITING";
    this.steerPhase = s.phase;
    const aim = s.step === "launch" && s.beat === "aim";
    const centerFor = (t: Point): Point => {
      if (!aim) return t;
      // The port at about 60% across the screen.
      const b = this.bounds();
      return { x: t.x - b.viewTilesW * (AIM_SCREEN_X - 0.5), y: t.y };
    };
    if (key !== this.panKey) {
      this.panKey = key;
      this.anchor = { x: pick.target.x, y: pick.target.y };
      if (pick.kind === "pan" || aim || !comfy)
        this.pan(centerFor(pick.target));
      return;
    }
    // A card that waits on the player (a new one, "Again!", an idle
    // re-pause) brings an awkwardly placed target to the middle.
    if (enteredWaiting && !comfy) {
      this.anchor = { x: pick.target.x, y: pick.target.y };
      this.pan(centerFor(pick.target));
      return;
    }
    const view = {
      left: 0,
      top: 0,
      right: window.innerWidth,
      bottom: window.innerHeight,
    };
    if (
      this.anchor !== null &&
      drifted(this.toScreen(this.anchor), this.toScreen(pick.target), view)
    ) {
      this.anchor = { x: pick.target.x, y: pick.target.y };
      this.pan(centerFor(pick.target));
      return;
    }
    this.anchor ??= { x: pick.target.x, y: pick.target.y };
    // No candidate fits on screen: follow it (also while running, or the
    // marker would sit under the card or the HUD).
    if (
      pick.kind === "pan" &&
      s.phase !== "RESULT" &&
      now - this.lastPanAt > PAN_COOLDOWN_MS
    ) {
      this.pan(centerFor(pick.target));
    }
  }

  /** Rebuilds the card's view, re-rendering only when it changed. */
  private refreshCard(now: number) {
    const v = this.cardView(now);
    const key = v === null ? "" : JSON.stringify(v);
    if (key === this.cardKey) return;
    this.cardKey = key;
    this.card = v;
  }

  private cardView(now: number): CardView | null {
    const s = this.ps;
    const compact = window.innerHeight < COMPACT_HEIGHT;
    const t = this.targetScreen;
    const side: "left" | "right" =
      compact && t !== null && t.x < 380 && t.y < 150 ? "right" : "left";
    // The full card is centred at the top; on narrow screens the top-right
    // HUD (timer, Exit) would be under it, so it starts below that.
    const cardW = Math.min(window.innerWidth * 0.94, 540);
    const hud = this.rectOf(document.querySelector("#game-right-hud"));
    const top =
      hud !== null && hud.left < (window.innerWidth + cardW) / 2
        ? Math.round(hud.bottom + 6)
        : 12;
    const base = {
      top,
      paused: s.paused,
      index: this.maxIndex,
      nudge: false,
      result: null,
      resultHint: null,
      armyChip: null,
      armyButton: false,
      charge: null,
      fast: null,
      compact,
      side,
    };
    if (s.ended === "regroup") {
      return {
        ...base,
        mode: "regroup",
        title: "",
        body: translateText("ftut.regroup", {
          seconds: Math.max(1, this.regroupLeft),
        }),
      };
    }
    if (s.ended !== null || s.step === null || s.step === "won") return null;
    const touch = Platform.isTouch;
    if (s.phase === "RESULT" && this.resultStep !== null) {
      const t = cardText(this.resultStep, null, touch);
      return {
        ...base,
        mode: "result",
        title: translateText(t.title),
        body: "",
        result: this.resultText,
        resultHint: this.resultHint,
      };
    }
    const text = cardText(s.step, s.beat, touch);
    if (s.step === "briefing") {
      return {
        ...base,
        mode: "briefing",
        title: translateText(text.title),
        body: translateText(text.body),
      };
    }
    const nudging = now < this.nudgeUntil;
    let body = translateText(text.body);
    if (this.approach === "silo" && s.step === "silo") {
      body = translateText("ftut.silo.approach");
    } else if (this.again && s.step === "silo") {
      body = translateText("ftut.silo.again");
    }
    if (this.approach === "coast" && s.step === "land") {
      body = translateText("ftut.land.to_coast");
    }
    if (nudging && this.nudgeText !== null) body = this.nudgeText;
    return {
      ...base,
      mode: "step",
      paused: s.paused && s.phase === "WAITING",
      title: translateText(text.title),
      body,
      nudge: nudging,
      armyChip: s.step === "army" ? this.armyChip() : null,
      armyButton: s.step === "army",
      charge:
        s.step === "launch" && s.beat === "charging"
          ? Math.round(this.siloReadiness * 50) / 50
          : null,
      fast: s.fast ? translateText("ftut.chip.fast") : null,
    };
  }

  // ------------------------------------------------------------------ misc

  private sound(effect: SoundEffect) {
    this.eventBus.emit(new PlaySoundEffectEvent(effect));
  }

  /** Phase 1 analytics: gtag when the page has it, and the console. */
  private track(name: string, params: Record<string, unknown>) {
    console.debug(`[bootcamp] ${name}`, params);
    try {
      (window as unknown as { gtag?: (...args: unknown[]) => void }).gtag?.(
        "event",
        name,
        params,
      );
    } catch {
      // Analytics never breaks the tutorial.
    }
  }

  render() {
    return html`
      <style>
        /* Boot Camp hides what it doesn't teach yet; Exit and Skip stay. */
        body.fl-bootcamp events-display,
        body.fl-bootcamp game-left-sidebar,
        body.fl-bootcamp replay-panel,
        body.fl-bootcamp heads-up-message,
        body.fl-bootcamp tutorial-panel,
        body.fl-bootcamp chat-display,
        body.fl-bootcamp
          game-right-sidebar
          aside
          > div:has(> img[alt="settings"]),
        body.fl-bootcamp
          game-right-sidebar
          aside
          > div:has(> img[alt="replay"]),
        body.fl-bootcamp
          game-right-sidebar
          aside
          > div:has(> img[alt="play/pause"]),
        body.fl-bootcamp game-right-sidebar aside > button {
          display: none !important;
        }
      </style>
      <boot-camp-spotlight
        .dim=${this.dim}
        .pill=${this.pill}
        .idleHand=${this.idleHand}
        .pulse=${this.pulsing}
        .rivalNames=${this.rivalNames}
        .boxCount=${this.boxCount}
        .banner=${this.banner}
        .lowTroops=${this.lowShown ? this.lowTroopsText : null}
      ></boot-camp-spotlight>
      ${
        this.card !== null
          ? html`<boot-camp-card
              .view=${this.card}
              .onDeploy=${this.onDeploy}
              .onSkip=${this.onSkip}
              .onArmyOk=${this.onArmyOk}
            ></boot-camp-card>`
          : nothing
      }
      ${
        this.endStats !== null
          ? html`<boot-camp-end
              .stats=${this.endStats}
              .onNext=${this.onNext}
            ></boot-camp-end>`
          : nothing
      }
    `;
  }
}

/** Keeps up to MAX_CANDIDATES of the nearest tiles, CANDIDATE_SPACING apart. */
function spaced(list: { x: number; y: number; d: number }[]): Point[] {
  list.sort((a, b) => a.d - b.d);
  const out: Point[] = [];
  const min = CANDIDATE_SPACING * CANDIDATE_SPACING;
  for (const c of list) {
    if (out.length >= MAX_CANDIDATES) break;
    const near = (o: Point) =>
      (o.x - c.x) * (o.x - c.x) + (o.y - c.y) * (o.y - c.y) < min;
    if (out.some(near)) continue;
    out.push({ x: c.x, y: c.y });
  }
  return out;
}
