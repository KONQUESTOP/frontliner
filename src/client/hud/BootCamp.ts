/**
 * Boot Camp, the Frontliner tutorial: its steps, rules and pacing.
 * Pure and DOM-free (imports nothing), so it runs and is tested in plain
 * Node (edge/test/node/bootCamp.test.ts). OnboardingOverlay reads the facts
 * off the game in scan(), asks this module which step and beat the player
 * is on, whether an intent may go through, and what to do about pausing,
 * speed and restarts; it then carries out the effects in order.
 *
 * Steps: briefing, drop, grow, army, silo, launch (charging, pick, aim),
 * land (boat, en_route, push), then "won". No engine changes: the scenario
 * is the existing Tutorial map and its passive AI.
 */

// ---------------------------------------------------------------- constants

/**
 * Landmarks of the Tutorial map, in tiles (unchanged from Onboarding.ts):
 * where the player may spawn, and the x of the strait. The nation west of
 * it (Rustwall Pact, with the silo) shares the player's island; the one
 * east of it (Tidebreaker Fleet, with the port) has its own. The engine
 * splits them the same way (TutorialSilo.ts STRAIT_X).
 */
export const SPAWN_ZONE = { x: 98, y: 98, radius: 15 } as const;
export const STRAIT_X = 142;
export const STRAIT = { x: STRAIT_X, y: 84 } as const;

/** The grow step is done at this many tiles, or after EXPAND_COUNT expansions. */
export const EXPAND_TILES = 150;
export const EXPAND_COUNT = 3;
/** The army step's suggested attack ratio, and the ratio that completes it. */
export const SUGGESTED_RATIO = 0.4;
export const ARMY_DONE_RATIO = 0.35;
/** An attack or boat that leaves troops under this share of max is refused. */
export const LOW_TROOP_SHARE = 0.1;

/** RUNNING with no accepted intent and nothing in motion this long: re-pause. */
export const IDLE_REPAUSE_MS = 8000;
/** Unpaused time with no step or beat progress before the Regroup restart. */
export const WATCHDOG_MS = 45000;
/** How long the green "done" flash shows before the next card. */
export const RESULT_MS = 1200;
/** A WAITING card shows the idle hand after this long. */
export const IDLE_HAND_MS = 4000;
/** The Regroup card's countdown, in seconds. */
export const REGROUP_COUNTDOWN_S = 3;
/** How long the non-blocking "Incoming!" banner stays up. */
export const INCOMING_MS = 1500;
/** Smallest marker hit area, in px. */
export const MIN_HIT_PX = 44;
/** Re-pan when the target drifts more than this share of the viewport. */
export const REPAN_DRIFT = 1 / 3;

/** Display names from resources/maps/tutorial/manifest.json. */
export const RUSTWALL_NAME = "Rustwall Pact";
export const TIDEBREAKER_NAME = "Tidebreaker Fleet";
/** Pinned territory colours in tutorial mode (ThemeProvider). */
export const PINNED_COLORS = {
  player: "#22e1ff",
  rustwall: "#d9602b",
  tidebreaker: "#b0307a",
} as const;

/** localStorage keys (read and written with try/catch by the caller). */
export const DONE_KEY = "fl_bootcamp_done";
export const OFFERED_KEY = "fl_bootcamp_offered";

// -------------------------------------------------------------- steps/beats

export type StepId =
  | "briefing"
  | "drop"
  | "grow"
  | "army"
  | "silo"
  | "launch"
  | "land";
export type Step = StepId | "won";

export const STEPS: readonly StepId[] = [
  "briefing",
  "drop",
  "grow",
  "army",
  "silo",
  "launch",
  "land",
];

export type LaunchBeat = "charging" | "pick" | "aim";
export type LandBeat = "boat" | "en_route" | "push";
export type Beat = LaunchBeat | LandBeat;

/** The sub-beats of the steps that have them, in order. */
export const BEATS: {
  readonly launch: readonly LaunchBeat[];
  readonly land: readonly LandBeat[];
} = {
  launch: ["charging", "pick", "aim"],
  land: ["boat", "en_route", "push"],
};

/** Where the player is: a step, and its beat for launch and land. */
export interface Position {
  step: Step;
  beat: Beat | null;
}

/** Number of segments in the progress bar (drop .. land). */
export const SEGMENTS = 6;

/**
 * The progress bar index of each step: briefing 0, then one segment per
 * step. Beats share their step's index; "won" fills the bar.
 */
export const STEP_INDEX: Readonly<Record<Step, number>> = {
  briefing: 0,
  drop: 1,
  grow: 2,
  army: 3,
  silo: 4,
  launch: 5,
  land: 6,
  won: 6,
};

/** The index to show: never lower than any index shown before. */
export function progressIndex(prevMax: number, step: Step): number {
  return Math.max(prevMax, STEP_INDEX[step]);
}

/** Beats where the game runs at fast-forward with no input asked for. */
export function isFastBeat(step: Step, beat: Beat | null): boolean {
  return (
    (step === "launch" && beat === "charging") ||
    (step === "land" && beat === "en_route")
  );
}

/** Steps whose card is re-shown ("Again!") each time the player's attack ends. */
const AGAIN_STEPS: ReadonlySet<Step> = new Set<Step>(["silo"]);

// ------------------------------------------------------------------ stepFor

/**
 * What the player has done, as OnboardingOverlay.scan() reads it off the
 * game (plus the few things only the overlay knows: Deploy, the army
 * button). Rivals count as alive until both have been seen once.
 */
export interface BootCampFacts {
  /** Clicked Deploy on the briefing card. */
  deployed: boolean;
  /** me.hasSpawned() (own tiles > 0). */
  hasSpawned: boolean;
  /** The most tiles the player has held so far. */
  peakTiles: number;
  /** Expansions into free land the gate let through that have finished. */
  expansionsDone: number;
  /** Attack ratio reached ARMY_DONE_RATIO, or "Set 40%" was clicked. */
  armyDone: boolean;
  /** The nation west of the strait. */
  rustwallAlive: boolean;
  /** The nation east of the strait. */
  tidebreakerAlive: boolean;
  /** The player owns a missile silo (captured from Rustwall). */
  ownsSilo: boolean;
  /** That silo is in cooldown. */
  siloReloading: boolean;
  /** The atom bomb is picked in the build bar (ghost structure). */
  bombPicked: boolean;
  /** An own AtomBomb unit has been seen. */
  bombFired: boolean;
  /** It was fired and has since detonated (no own AtomBomb unit left). */
  bombLanded: boolean;
  /** An own transport ship is heading to Tidebreaker land. */
  boatToTidebreaker: boolean;
  /** The player holds land east of the strait or borders Tidebreaker. */
  ashore: boolean;
}

/** Whether the grow step's goal is met. */
export function grown(f: BootCampFacts): boolean {
  return f.peakTiles >= EXPAND_TILES || f.expansionsDone >= EXPAND_COUNT;
}

/** Whether an attack ratio (0..1) completes the army step. */
export function armyRatioDone(ratio: number): boolean {
  return ratio >= ARMY_DONE_RATIO;
}

/** The step and beat the player is on. */
export function stepFor(f: BootCampFacts): Position {
  const at = (step: Step, beat: Beat | null = null): Position => ({
    step,
    beat,
  });
  if (!f.deployed) return at("briefing");
  if (!f.hasSpawned) return at("drop");
  if (f.rustwallAlive && !grown(f)) return at("grow");
  if (!f.armyDone) return at("army");
  if (f.rustwallAlive) return at("silo");
  if (!f.tidebreakerAlive) return at("won");
  if ((f.ownsSilo || f.bombFired) && !f.bombLanded) {
    if (f.bombFired) return at("launch", "aim");
    if (f.siloReloading) return at("launch", "charging");
    return at("launch", f.bombPicked ? "aim" : "pick");
  }
  if (f.ashore) return at("land", "push");
  if (f.boatToTidebreaker) return at("land", "en_route");
  return at("land", "boat");
}

// -------------------------------------------------------------------- judge

/** Who an attack or boat goes after. */
export type BootCampTarget = "free" | "rustwall" | "tidebreaker" | "other";

export type BootCampAction =
  | { kind: "spawn"; inZone: boolean }
  | { kind: "attack" | "boat"; target: BootCampTarget }
  /** `onTarget`: an atom bomb on it would hit the marked port. */
  | { kind: "build"; atomBomb: boolean; onTarget: boolean }
  | { kind: "delete_unit" }
  /** Anything else (emoji, chat, toggles): never gated. */
  | { kind: "other" };

export type BootCampVerdict = "ok" | "wrong_target" | "low_troops";

const ATTACK_OK: Readonly<Record<Step, readonly BootCampTarget[]>> = {
  briefing: [],
  drop: [],
  grow: ["free"],
  army: [],
  silo: ["free", "rustwall"],
  launch: [],
  land: ["free", "tidebreaker"],
  won: ["free", "rustwall", "tidebreaker", "other"],
};

const BOAT_OK: Readonly<Record<Step, readonly BootCampTarget[]>> = {
  briefing: [],
  drop: [],
  grow: [],
  army: [],
  silo: [],
  launch: [],
  land: ["free", "tidebreaker"],
  won: ["free", "rustwall", "tidebreaker", "other"],
};

/**
 * Whether an action may go through on this step and beat. Accepts any tile
 * of the step's rival nation, not only the marked one. `troopShareAfter` is
 * the player's troops over their max once the action has sent its troops;
 * only attacks and boats are held to LOW_TROOP_SHARE.
 */
export function judge(
  step: Step,
  beat: Beat | null,
  action: BootCampAction,
  troopShareAfter: number,
): BootCampVerdict {
  switch (action.kind) {
    case "other":
      return "ok";
    case "delete_unit":
      // Deleting the captured silo would leave no way to fire the bomb.
      return "wrong_target";
    case "spawn":
      return step === "drop" && action.inZone ? "ok" : "wrong_target";
    case "build":
      if (step === "won") return "ok";
      return step === "launch" &&
        beat !== "charging" &&
        action.atomBomb &&
        action.onTarget
        ? "ok"
        : "wrong_target";
    case "attack":
    case "boat": {
      const allowed = (action.kind === "attack" ? ATTACK_OK : BOAT_OK)[step];
      if (!allowed.includes(action.target)) return "wrong_target";
      if (step === "won") return "ok";
      return troopShareAfter < LOW_TROOP_SHARE ? "low_troops" : "ok";
    }
  }
}

/** The en.json key of the nudge for a refused action, or null for a plain shake. */
export function nudgeKey(step: Step, verdict: BootCampVerdict): string | null {
  if (verdict === "ok") return null;
  if (verdict === "low_troops") return "ftut.low_troops";
  if (step === "drop") return "ftut.nudge.ring";
  if (step === "grow") return "ftut.nudge.not_yet";
  return null;
}

// --------------------------------------------------------------------- text

export interface CardText {
  title: string;
  body: string;
  /** The amber pill next to the map marker, if the step has one. */
  pill: string | null;
}

/** Keys whose text says "Click"; each has a `_touch` twin that says "Tap". */
const TOUCH_KEYS: ReadonlySet<string> = new Set([
  "ftut.drop.body",
  "ftut.grow.body",
  "ftut.silo.body",
  "ftut.launch.pick",
  "ftut.launch.aim",
  "ftut.land.boat",
  "ftut.land.push",
]);

/** `key`, or its `_touch` twin on touch devices when it has one. */
export function touchKey(key: string, touch: boolean): string {
  return touch && TOUCH_KEYS.has(key) ? `${key}_touch` : key;
}

/** The en.json keys of a step's card (spec section 6). */
export function cardText(
  step: Step,
  beat: Beat | null,
  touch: boolean,
): CardText {
  const k = (title: string, body: string, pill: string | null = null) => ({
    title,
    body: touchKey(body, touch),
    pill,
  });
  switch (step) {
    case "briefing":
      return k("ftut.intro.title", "ftut.intro.body");
    case "drop":
      return k("ftut.drop.title", "ftut.drop.body", "ftut.pill.drop");
    case "grow":
      return k("ftut.grow.title", "ftut.grow.body", "ftut.pill.grow");
    case "army":
      return k("ftut.army.title", "ftut.army.body");
    case "silo":
      return k("ftut.silo.title", "ftut.silo.body", "ftut.pill.attack");
    case "launch":
      if (beat === "charging") {
        return k("ftut.launch.title", "ftut.launch.charging");
      }
      if (beat === "aim") {
        return k("ftut.launch.title", "ftut.launch.aim", "ftut.pill.launch");
      }
      return k("ftut.launch.title", "ftut.launch.pick", "ftut.pill.bomb");
    case "land":
      if (beat === "en_route") {
        return k("ftut.land.title", "ftut.land.en_route");
      }
      if (beat === "push") {
        return k("ftut.land.title", "ftut.land.push", "ftut.pill.attack");
      }
      return k("ftut.land.title", "ftut.land.boat", "ftut.pill.land");
    case "won":
      return k("ftut.won.title", "ftut.won.body");
  }
}

/** The en.json key of a finished step's result line, if it has one. */
export function resultKey(step: StepId): string | null {
  switch (step) {
    case "drop":
      return "ftut.done.drop";
    case "grow":
      return "ftut.done.grow";
    case "silo":
      return "ftut.done.silo";
    case "launch":
      return "ftut.done.launch";
    default:
      return null;
  }
}

/** Which parts of the HUD Boot Camp shows at a progress index. */
export interface HudUnlocks {
  troopBar: boolean;
  slider: boolean;
  gold: boolean;
  buildBar: boolean;
}

export function hudFor(index: number): HudUnlocks {
  return {
    troopBar: index >= STEP_INDEX.drop,
    slider: index >= STEP_INDEX.army,
    gold: index >= STEP_INDEX.launch,
    buildBar: index >= STEP_INDEX.launch,
  };
}

// -------------------------------------------------------------------- pacer

/** WAITING: paused on a card. RUNNING: unpaused. RESULT: paused on a done flash. */
export type Phase = "WAITING" | "RUNNING" | "RESULT";

export interface PacerState {
  phase: Phase;
  /** The step and beat on screen; null before the first "enter". */
  step: Step | null;
  beat: Beat | null;
  /** During RESULT: the step and beat to show once it ends. */
  pending: Position | null;
  /** Whether the last pause effect paused the game. */
  paused: boolean;
  /** Whether the speed is raised. */
  fast: boolean;
  /** RUNNING time with no accepted intent and nothing in motion. */
  idleMs: number;
  /** WAITING time, for the idle hand. */
  waitMs: number;
  /** Unpaused time with no step or beat progress and no new land. */
  stallMs: number;
  /** The most tiles held so far: taking new land counts as progress. */
  peakTiles: number;
  /** Time left on the RESULT flash. */
  resultMs: number;
  /** Set once Boot Camp is over; later events do nothing. */
  ended: "won" | "skipped" | "regroup" | null;
}

export type PacerEvent =
  /** stepFor() returned a new step or beat (or the first one). */
  | { type: "enter"; step: Step; beat: Beat | null }
  /** The gate accepted an intent. */
  | { type: "accepted" }
  /**
   * Time passed. `tiles`: own tiles now. `busy`: attacks, boats or a bomb
   * of the player's are in motion (the player isn't idle).
   */
  | { type: "tick"; dtMs: number; tiles: number; busy: boolean }
  /** The player's last attack in motion has ended. */
  | { type: "settled" }
  /** Skip Boot Camp (button or Esc). */
  | { type: "skip" };

/**
 * What the overlay must do, in this order. `allow` makes the gate return
 * true; it always comes after any `unpause`, so the intent reaches
 * LocalServer once it is no longer paused.
 */
export type PacerEffect =
  | { kind: "pause" }
  | { kind: "unpause" }
  | { kind: "allow" }
  | { kind: "speed"; fast: boolean }
  /** Show this step's card. */
  | { kind: "show"; step: Step; beat: Beat | null }
  /** Flash this finished step's result. */
  | { kind: "result"; step: StepId }
  /** Idle re-pause: pulse the marker. */
  | { kind: "pulse" }
  /** Re-shown after an attack ended: the "again" line. */
  | { kind: "again" }
  /** Show the Regroup card and restart the tutorial game. */
  | { kind: "regroup" }
  | { kind: "skip" }
  | { kind: "won" };

export interface PacerResult {
  state: PacerState;
  effects: PacerEffect[];
}

/** The pacer before the first "enter" event (the game is not yet paused). */
export function initialPacer(): PacerState {
  return {
    phase: "RUNNING",
    step: null,
    beat: null,
    pending: null,
    paused: false,
    fast: false,
    idleMs: 0,
    waitMs: 0,
    stallMs: 0,
    peakTiles: 0,
    resultMs: 0,
    ended: null,
  };
}

/** Whether the idle hand shows: a WAITING card left alone IDLE_HAND_MS. */
export function showIdleHand(s: PacerState): boolean {
  return s.ended === null && s.phase === "WAITING" && s.waitMs >= IDLE_HAND_MS;
}

/**
 * The pacing reducer. Pauses on each new card, unpauses (before allowing)
 * on an accepted intent and never re-pauses because of intents; re-pauses
 * after IDLE_REPAUSE_MS of idling; restarts after WATCHDOG_MS without
 * progress or at 0 tiles; fast-forwards through the silo reload and the
 * boat trip and restores 1x on the next card, skip and win.
 */
export function pacer(state: PacerState, event: PacerEvent): PacerResult {
  const s: PacerState = { ...state };
  const fx: PacerEffect[] = [];
  if (s.ended !== null) {
    return { state: s, effects: event.type === "accepted" ? [allow()] : [] };
  }

  const pause = () => {
    if (!s.paused) fx.push({ kind: "pause" });
    s.paused = true;
  };
  const unpause = () => {
    if (s.paused) fx.push({ kind: "unpause" });
    s.paused = false;
  };
  const speed = (fast: boolean) => {
    if (s.fast !== fast) fx.push({ kind: "speed", fast });
    s.fast = fast;
  };
  /** Shows a step's card: fast-forward beats run, the rest wait. */
  const show = (step: Step, beat: Beat | null) => {
    s.step = step;
    s.beat = beat;
    s.pending = null;
    s.idleMs = 0;
    s.waitMs = 0;
    s.stallMs = 0;
    if (isFastBeat(step, beat)) {
      s.phase = "RUNNING";
      unpause();
      speed(true);
    } else {
      s.phase = "WAITING";
      pause();
      speed(false);
    }
    fx.push({ kind: "show", step, beat });
  };
  const end = (how: "won" | "skipped" | "regroup") => {
    s.ended = how;
    if (how === "regroup") pause();
    // Every exit path restores 1x, even if it was never raised.
    s.fast = false;
    fx.push({ kind: "speed", fast: false });
    fx.push({ kind: how === "skipped" ? "skip" : how });
  };

  switch (event.type) {
    case "enter": {
      const { step, beat } = event;
      if (step === "won") {
        s.step = "won";
        s.beat = null;
        end("won");
        break;
      }
      if (s.phase === "RESULT") {
        // Still flashing the last step: show this one when it ends.
        s.pending = { step, beat };
        s.stallMs = 0;
        break;
      }
      if (s.step === step && s.beat === beat) break;
      const finished = s.step;
      if (
        finished !== null &&
        finished !== "won" &&
        finished !== "briefing" &&
        finished !== step
      ) {
        // A step was done: flash its result, paused, then show the next.
        s.phase = "RESULT";
        s.pending = { step, beat };
        s.resultMs = RESULT_MS;
        s.idleMs = 0;
        s.stallMs = 0;
        pause();
        speed(false);
        fx.push({ kind: "result", step: finished });
        break;
      }
      show(step, beat);
      break;
    }
    case "accepted": {
      if (s.phase === "RESULT" && s.pending !== null) {
        // Acting already: cut the flash short, never drop the action.
        const p = s.pending;
        s.step = p.step;
        s.beat = p.beat;
        s.pending = null;
        fx.push({ kind: "show", step: p.step, beat: p.beat });
      }
      s.phase = "RUNNING";
      s.idleMs = 0;
      s.waitMs = 0;
      unpause();
      fx.push(allow());
      break;
    }
    case "tick": {
      const dt = Math.max(0, event.dtMs);
      const spawned =
        s.step !== null && s.step !== "briefing" && s.step !== "drop";
      if (spawned && event.tiles <= 0) {
        end("regroup");
        break;
      }
      if (event.tiles > s.peakTiles) {
        // A long step (Rustwall falls in about 40 s) is not a stall while
        // the front still moves.
        s.peakTiles = event.tiles;
        s.stallMs = 0;
      }
      if (!s.paused) {
        s.stallMs += dt;
        if (s.stallMs >= WATCHDOG_MS) {
          end("regroup");
          break;
        }
      }
      if (s.phase === "RESULT") {
        s.resultMs -= dt;
        if (s.resultMs <= 0 && s.pending !== null) {
          show(s.pending.step, s.pending.beat);
        }
      } else if (s.phase === "WAITING") {
        s.waitMs += dt;
      } else if (s.step !== null && !isFastBeat(s.step, s.beat)) {
        if (event.busy) {
          s.idleMs = 0;
        } else {
          s.idleMs += dt;
          if (s.idleMs >= IDLE_REPAUSE_MS) {
            s.phase = "WAITING";
            s.idleMs = 0;
            s.waitMs = 0;
            pause();
            fx.push({ kind: "pulse" });
          }
        }
      }
      break;
    }
    case "settled": {
      if (
        s.phase === "RUNNING" &&
        s.step !== null &&
        AGAIN_STEPS.has(s.step) &&
        !isFastBeat(s.step, s.beat)
      ) {
        s.phase = "WAITING";
        s.idleMs = 0;
        s.waitMs = 0;
        pause();
        fx.push({ kind: "again" });
      }
      break;
    }
    case "skip":
      end("skipped");
      break;
  }
  return { state: s, effects: fx };
}

function allow(): PacerEffect {
  return { kind: "allow" };
}

// ----------------------------------------------------------- pickSafeTarget

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Where a marker may sit on screen: inside `view` (the viewport) and off
 * every `blocked` rect (the card, the control panel, the unit display, the
 * right icon column). `radiusPx` is the marker's radius; at least half of
 * MIN_HIT_PX is kept clear.
 */
export interface SafeRect {
  view: Rect;
  blocked: readonly Rect[];
  radiusPx?: number;
}

/**
 * The map and how many tiles the viewport shows, for clamping a pan centre
 * so no void shows past the map edge.
 */
export interface MapBounds {
  width: number;
  height: number;
  viewTilesW: number;
  viewTilesH: number;
}

export type SafeTargetPick<T> =
  | { kind: "marker"; target: T; screen: Point }
  | { kind: "pan"; target: T; center: Point };

/** Whether a circle of radius r at p lies inside the safe area. */
export function inSafeRect(p: Point, safe: SafeRect): boolean {
  const r = Math.max(safe.radiusPx ?? 0, MIN_HIT_PX / 2);
  const v = safe.view;
  if (
    p.x - r < v.left ||
    p.x + r > v.right ||
    p.y - r < v.top ||
    p.y + r > v.bottom
  ) {
    return false;
  }
  return safe.blocked.every((b) => {
    const nx = Math.max(b.left, Math.min(p.x, b.right));
    const ny = Math.max(b.top, Math.min(p.y, b.bottom));
    const dx = p.x - nx;
    const dy = p.y - ny;
    return dx * dx + dy * dy > r * r;
  });
}

/** A pan centre (in tiles) moved so the view stays on the map. */
export function clampCenter(c: Point, b: MapBounds): Point {
  const axis = (v: number, size: number, view: number) => {
    const half = view / 2;
    if (half * 2 >= size) return size / 2;
    return Math.max(half, Math.min(size - half, v));
  };
  return {
    x: axis(c.x, b.width, b.viewTilesW),
    y: axis(c.y, b.height, b.viewTilesH),
  };
}

/**
 * The first candidate (best first) whose screen spot is in the safe area,
 * or, if none is, a pan to the first candidate with its centre clamped to
 * the map. Null when there are no candidates.
 */
export function pickSafeTarget<T extends Point>(
  candidates: readonly T[],
  safe: SafeRect,
  toScreen: (c: T) => Point,
  bounds: MapBounds,
): SafeTargetPick<T> | null {
  for (const c of candidates) {
    const screen = toScreen(c);
    if (inSafeRect(screen, safe)) return { kind: "marker", target: c, screen };
  }
  const first = candidates[0];
  if (first === undefined) return null;
  return {
    kind: "pan",
    target: first,
    center: clampCenter({ x: first.x, y: first.y }, bounds),
  };
}

/**
 * Whether the target has moved on screen by more than REPAN_DRIFT of the
 * viewport since the camera last centred it.
 */
export function drifted(from: Point, to: Point, view: Rect): boolean {
  return (
    Math.abs(to.x - from.x) > (view.right - view.left) * REPAN_DRIFT ||
    Math.abs(to.y - from.y) > (view.bottom - view.top) * REPAN_DRIFT
  );
}

/** Whether (x, y) is inside a circle. */
export function inCircle(
  c: { x: number; y: number; radius: number },
  x: number,
  y: number,
): boolean {
  const dx = x - c.x;
  const dy = y - c.y;
  return dx * dx + dy * dy <= c.radius * c.radius;
}

/** Which rival a nation is, by the side of the strait it spawned on. */
export function rivalBySpawnX(spawnX: number): "rustwall" | "tidebreaker" {
  return spawnX < STRAIT_X ? "rustwall" : "tidebreaker";
}
