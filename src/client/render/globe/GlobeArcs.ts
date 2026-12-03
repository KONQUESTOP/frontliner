// Nuke flight paths as 3D arcs above the globe (no GL here; GlobeArcPass
// draws the triangles this builds).
//
// The simulation moves a nuke along a flat cubic Bezier from its launch
// tile to its target (bowed to one side; see utils/NukeTrajectory). The
// client never learns the launch tile or which side the curve bows to, so
// each nuke is tracked from the first tick it shows up: the launch is where
// it was first seen, and of the two possible curves the one passing closer
// to where it is now wins. Its progress along that curve is then the
// closest point to its tile, eased between ticks. The arc is the same
// ground track raised in a parabola (liftedToScreen), so the missile climbs
// off the map and drops onto its target.

import { computeNukeControlPoints } from "../gl/utils/NukeTrajectory";
import type { NukeTrajectoryData, UnitState } from "../types";
import {
  UT_ATOM_BOMB,
  UT_HYDROGEN_BOMB,
  UT_MIRV,
  UT_MIRV_WARHEAD,
} from "../types";
import {
  type GlobeView,
  liftedToScreen,
  mapToScreen,
  tileRadius,
} from "./GlobeMath";

/** Unit types that fly as an arc. */
export const ARC_TYPES: ReadonlySet<string> = new Set([
  UT_ATOM_BOMB,
  UT_HYDROGEN_BOMB,
  UT_MIRV,
  UT_MIRV_WARHEAD,
]);

export interface Curve {
  p0x: number;
  p0y: number;
  p1x: number;
  p1y: number;
  p2x: number;
  p2y: number;
  p3x: number;
  p3y: number;
}

export function bezierAt(c: Curve, s: number): { x: number; y: number } {
  const a = 1 - s;
  const b0 = a * a * a;
  const b1 = 3 * a * a * s;
  const b2 = 3 * a * s * s;
  const b3 = s * s * s;
  return {
    x: b0 * c.p0x + b1 * c.p1x + b2 * c.p2x + b3 * c.p3x,
    y: b0 * c.p0y + b1 * c.p1y + b2 * c.p2y + b3 * c.p3y,
  };
}

/** The parameter of the point on the curve closest to (x, y), and how far. */
export function closestOnCurve(
  c: Curve,
  x: number,
  y: number,
): { s: number; dist: number } {
  const N = 48;
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i <= N; i++) {
    const p = bezierAt(c, i / N);
    const d = (p.x - x) * (p.x - x) + (p.y - y) * (p.y - y);
    if (d < bestD) {
      bestD = d;
      best = i / N;
    }
  }
  let lo = Math.max(0, best - 1 / N);
  let hi = Math.min(1, best + 1 / N);
  for (let i = 0; i < 24; i++) {
    const m1 = lo + (hi - lo) / 3;
    const m2 = hi - (hi - lo) / 3;
    const a = bezierAt(c, m1);
    const b = bezierAt(c, m2);
    const da = (a.x - x) * (a.x - x) + (a.y - y) * (a.y - y);
    const db = (b.x - x) * (b.x - x) + (b.y - y) * (b.y - y);
    if (da <= db) hi = m2;
    else lo = m1;
  }
  const s = (lo + hi) / 2;
  const p = bezierAt(c, s);
  return { s, dist: Math.hypot(p.x - x, p.y - y) };
}

/** The arc's height (tiles) at its top, for a flight this long. */
export function arcPeak(c: Curve, mapW: number): number {
  const chord = Math.hypot(c.p3x - c.p0x, c.p3y - c.p0y);
  return Math.max(6, Math.min(chord * 0.17, tileRadius(mapW) * 0.3));
}

/** The arc's height (tiles) at parameter s. */
export function arcHeight(peak: number, s: number): number {
  return peak * 4 * s * (1 - s);
}

/** Who launched it, from the local player's side. */
export const RELATION_SELF = 0;
export const RELATION_FRIENDLY = 1;
export const RELATION_ENEMY = 2;

interface Track {
  type: string;
  owner: number;
  /** The unit's targetTile when the track was made. */
  target: number;
  srcX: number;
  srcY: number;
  dstX: number;
  dstY: number;
  curves: [Curve, Curve];
  curve: Curve;
  peak: number;
  sPrev: number;
  sNow: number;
  /** performance.now() of the tick that set sNow. */
  at: number;
}

export interface ArcInstance {
  type: string;
  relation: number;
  curve: Curve;
  peak: number;
  /** Progress 0..1 along the curve, eased between ticks. */
  s: number;
}

/** Follows the nukes in flight from tick to tick. */
export class NukeTracker {
  private tracks = new Map<number, Track>();
  private tickMs = 100;
  private lastUpdate = -1;
  private lastTick = -1;
  private localPlayerID = 0;
  private friendly: ReadonlySet<number> = new Set();

  constructor(
    private readonly mapW: number,
    private readonly mapH: number,
  ) {}

  setRelations(localPlayerID: number, friendly: ReadonlySet<number>): void {
    this.localPlayerID = localPlayerID;
    this.friendly = friendly;
  }

  /**
   * The units at a new tick. `gameTick` tells whether the last update was
   * the previous tick: only then is a new nuke's lastPos its launch tile.
   */
  update(
    units: ReadonlyMap<number, UnitState>,
    now: number,
    gameTick?: number,
  ): void {
    const contiguous =
      gameTick === undefined ||
      (this.lastTick >= 0 &&
        gameTick > this.lastTick &&
        gameTick - this.lastTick <= 2);
    if (gameTick !== undefined) this.lastTick = gameTick;
    if (this.lastUpdate >= 0) {
      const dt = now - this.lastUpdate;
      // A smoothed tick length, ignoring pauses and hitches.
      if (dt > 20 && dt < 1000) this.tickMs += (dt - this.tickMs) * 0.2;
    }
    this.lastUpdate = now;
    const seen = new Set<number>();
    const W = this.mapW;
    for (const u of units.values()) {
      if (
        !ARC_TYPES.has(u.unitType) ||
        !u.isActive ||
        u.waitTicks > 0 ||
        u.targetTile === null
      )
        continue;
      seen.add(u.id);
      const x = u.pos % W;
      const y = (u.pos - x) / W;
      let t = this.tracks.get(u.id);
      if (t === undefined || t.target !== u.targetTile) {
        // Seen from its first tick, lastPos is the launch; joined mid-flight,
        // the launch is unknown, so the arc starts where the nuke is now.
        const from = contiguous ? u.lastPos : u.pos;
        const sx = from % W;
        const sy = (from - sx) / W;
        let dstX = u.targetTile % W;
        let dstY = (u.targetTile - dstX) / W;
        if (u.unitType === UT_MIRV) {
          // A MIRV flies to its split point, not its target (MIRVExecution).
          dstX = Math.floor((dstX + sx) / 2);
          dstY = Math.max(0, dstY - 500) + 50;
        }
        const curves: [Curve, Curve] = [
          computeNukeControlPoints(sx, sy, dstX, dstY, this.mapH, true),
          computeNukeControlPoints(sx, sy, dstX, dstY, this.mapH, false),
        ];
        t = {
          type: u.unitType,
          owner: u.ownerID,
          target: u.targetTile,
          srcX: sx,
          srcY: sy,
          dstX,
          dstY,
          curves,
          curve: curves[0],
          peak: arcPeak(curves[0], W),
          sPrev: 0,
          sNow: 0,
          at: now,
        };
        this.tracks.set(u.id, t);
      }
      const a = closestOnCurve(t.curves[0], x, y);
      const b = closestOnCurve(t.curves[1], x, y);
      const pick = a.dist <= b.dist ? a : b;
      t.curve = a.dist <= b.dist ? t.curves[0] : t.curves[1];
      t.sPrev = this.easedS(t, now);
      // Never backwards: the closest point can wobble on a tile grid.
      t.sNow = Math.max(t.sPrev, pick.s);
      t.at = now;
    }
    for (const id of this.tracks.keys()) {
      if (!seen.has(id)) this.tracks.delete(id);
    }
  }

  private easedS(t: Track, now: number): number {
    const k = Math.max(0, Math.min(1, (now - t.at) / this.tickMs));
    return t.sPrev + (t.sNow - t.sPrev) * k;
  }

  private relation(owner: number): number {
    if (this.localPlayerID <= 0) return RELATION_ENEMY;
    if (owner === this.localPlayerID) return RELATION_SELF;
    if (this.friendly.has(owner)) return RELATION_FRIENDLY;
    return RELATION_ENEMY;
  }

  /** The nukes in flight as of `now`. */
  arcs(now: number): ArcInstance[] {
    const out: ArcInstance[] = [];
    for (const t of this.tracks.values()) {
      out.push({
        type: t.type,
        relation: this.relation(t.owner),
        curve: t.curve,
        peak: t.peak,
        s: this.easedS(t, now),
      });
    }
    return out;
  }

  get size(): number {
    return this.tracks.size;
  }
}

// --- Geometry -------------------------------------------------------------

/** x, y (device px), u, v (shape: 0,±1 across a line, -1..1 in a dot), rgba. */
export const FLOATS_PER_VERTEX = 8;

type RGB = readonly [number, number, number];

const RELATION_COLORS: readonly RGB[] = [
  [0.45, 0.92, 1.0], // own: cyan
  [0.5, 1.0, 0.55], // allies: green
  [1.0, 0.42, 0.22], // everyone else: orange-red
];
const PREVIEW_COLOR: RGB = [1.0, 1.0, 1.0];
const PREVIEW_SAFE_COLOR: RGB = [0.55, 0.78, 1.0];
const PREVIEW_INTERCEPT_COLOR: RGB = [1.0, 0.25, 0.25];

/** Grows a vertex buffer as triangles are added. */
export class ArcGeometry {
  data = new Float32Array(4096);
  count = 0;

  reset(): void {
    this.count = 0;
  }

  private push(
    x: number,
    y: number,
    u: number,
    v: number,
    c: RGB,
    a: number,
  ): void {
    const need = (this.count + 1) * FLOATS_PER_VERTEX;
    if (need > this.data.length) {
      const next = new Float32Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    const o = this.count * FLOATS_PER_VERTEX;
    const d = this.data;
    d[o] = x;
    d[o + 1] = y;
    d[o + 2] = u;
    d[o + 3] = v;
    d[o + 4] = c[0];
    d[o + 5] = c[1];
    d[o + 6] = c[2];
    d[o + 7] = a;
    this.count++;
  }

  /** One segment of a line, `w` px wide (the soft edge included). */
  segment(
    ax: number,
    ay: number,
    bx: number,
    by: number,
    w: number,
    c: RGB,
    alphaA: number,
    alphaB: number,
  ): void {
    const len = Math.hypot(bx - ax, by - ay);
    if (len < 1e-6) return;
    const nx = (-(by - ay) / len) * (w / 2);
    const ny = ((bx - ax) / len) * (w / 2);
    // Overhang the ends a little so consecutive segments overlap.
    const ex = ((bx - ax) / len) * (w / 4);
    const ey = ((by - ay) / len) * (w / 4);
    const a0x = ax - ex;
    const a0y = ay - ey;
    const b0x = bx + ex;
    const b0y = by + ey;
    this.push(a0x + nx, a0y + ny, 0, 1, c, alphaA);
    this.push(a0x - nx, a0y - ny, 0, -1, c, alphaA);
    this.push(b0x + nx, b0y + ny, 0, 1, c, alphaB);
    this.push(b0x + nx, b0y + ny, 0, 1, c, alphaB);
    this.push(a0x - nx, a0y - ny, 0, -1, c, alphaA);
    this.push(b0x - nx, b0y - ny, 0, -1, c, alphaB);
  }

  /** A soft round dot of radius `r` px. */
  dot(x: number, y: number, r: number, c: RGB, a: number): void {
    this.push(x - r, y - r, -1, -1, c, a);
    this.push(x + r, y - r, 1, -1, c, a);
    this.push(x + r, y + r, 1, 1, c, a);
    this.push(x - r, y - r, -1, -1, c, a);
    this.push(x + r, y + r, 1, 1, c, a);
    this.push(x - r, y + r, -1, 1, c, a);
  }
}

/**
 * Adds a stretch of the arc, s0 to s1, as line segments with alpha running
 * from a0 to a1; breaks where the globe hides it. `dash` > 0 draws dashes of
 * that many px with equal gaps.
 */
function arcStroke(
  g: ArcGeometry,
  view: GlobeView,
  curve: Curve,
  peak: number,
  s0: number,
  s1: number,
  steps: number,
  width: number,
  color: RGB,
  a0: number,
  a1: number,
  dash = 0,
): void {
  if (s1 <= s0) return;
  let prev: { x: number; y: number; visible: boolean } | null = null;
  let run = 0;
  for (let i = 0; i <= steps; i++) {
    const k = i / steps;
    const s = s0 + (s1 - s0) * k;
    const p = bezierAt(curve, s);
    const q = liftedToScreen(view, p.x, p.y, arcHeight(peak, s));
    if (prev !== null && prev.visible && q.visible) {
      const len = Math.hypot(q.x - prev.x, q.y - prev.y);
      // Off-screen jumps (the far side) aren't part of the line.
      if (len < view.radius) {
        const on = dash <= 0 || Math.floor(run / dash) % 2 === 0;
        if (on) {
          const kp = (i - 1) / steps;
          g.segment(
            prev.x,
            prev.y,
            q.x,
            q.y,
            width,
            color,
            a0 + (a1 - a0) * kp,
            a0 + (a1 - a0) * k,
          );
        }
        run += len;
      }
    }
    prev = q;
  }
}

/** Builds the arcs of the nukes in flight (device px). */
export function buildFlightArcs(
  g: ArcGeometry,
  view: GlobeView,
  arcs: readonly ArcInstance[],
  pixelRatio: number,
): void {
  const px = Math.max(1, pixelRatio);
  for (const arc of arcs) {
    const color = RELATION_COLORS[arc.relation] ?? RELATION_COLORS[2];
    const warhead = arc.type === UT_MIRV_WARHEAD;
    const s = Math.max(0, Math.min(1, arc.s));
    if (!warhead) {
      // Where it's going: a faint dashed arc to the target.
      arcStroke(
        g,
        view,
        arc.curve,
        arc.peak,
        s,
        1,
        40,
        3 * px,
        color,
        0.6,
        0.6,
        6 * px,
      );
    }
    // Where it's been: a bright trail fading out behind it.
    const tail = warhead ? 0.18 : 0.35;
    arcStroke(
      g,
      view,
      arc.curve,
      arc.peak,
      Math.max(0, s - tail),
      s,
      warhead ? 8 : 24,
      (warhead ? 2.5 : 4) * px,
      color,
      0,
      0.9,
    );
    const p = bezierAt(arc.curve, s);
    const head = liftedToScreen(view, p.x, p.y, arcHeight(arc.peak, s));
    // Its shadow on the ground, straight below.
    const ground = mapToScreen(view, p.x, p.y);
    if (ground.visible) {
      g.dot(ground.x, ground.y, (warhead ? 2 : 4) * px, [0, 0, 0], 0.35);
    }
    if (!head.visible) continue;
    // Head radius, px: a small bright point with a tight glow.
    const headPx = warhead
      ? 2.5
      : arc.type === UT_MIRV
        ? 5
        : arc.type === UT_HYDROGEN_BOMB
          ? 3.5
          : 3.5;
    const r = headPx * px;
    g.dot(head.x, head.y, r * 1.8, color, 0.3);
    g.dot(head.x, head.y, r, [1, 0.97, 0.85], 0.95);
  }
}

/** Builds the aimed nuke's arc while one is being placed (device px). */
export function buildPreviewArc(
  g: ArcGeometry,
  view: GlobeView,
  data: NukeTrajectoryData,
  pixelRatio: number,
): void {
  const px = Math.max(1, pixelRatio);
  const curve: Curve = data;
  const peak = arcPeak(curve, view.mapW);
  const end = Math.max(0, Math.min(1, data.tSamIntercept));
  const w = 3 * px;
  const dash = 9 * px;
  const safeStart = data.tUntargetableStart;
  const safeEnd = data.tUntargetableEnd;
  if (safeStart >= 0 && safeEnd > safeStart) {
    // Out of SAM reach in the middle of the flight: drawn bluer.
    arcStroke(
      g,
      view,
      curve,
      peak,
      0,
      Math.min(safeStart, end),
      40,
      w,
      PREVIEW_COLOR,
      0.9,
      0.9,
      dash,
    );
    arcStroke(
      g,
      view,
      curve,
      peak,
      safeStart,
      Math.min(safeEnd, end),
      60,
      w,
      PREVIEW_SAFE_COLOR,
      0.8,
      0.8,
      dash,
    );
    arcStroke(
      g,
      view,
      curve,
      peak,
      safeEnd,
      end,
      40,
      w,
      PREVIEW_COLOR,
      0.9,
      0.9,
      dash,
    );
  } else {
    arcStroke(
      g,
      view,
      curve,
      peak,
      0,
      end,
      80,
      w,
      PREVIEW_COLOR,
      0.9,
      0.9,
      dash,
    );
  }
  if (end < 1) {
    // Where a SAM would shoot it down: the rest in red, and a marker.
    arcStroke(
      g,
      view,
      curve,
      peak,
      end,
      1,
      40,
      w,
      PREVIEW_INTERCEPT_COLOR,
      0.7,
      0.7,
      dash,
    );
    const p = bezierAt(curve, end);
    const q = liftedToScreen(view, p.x, p.y, arcHeight(peak, end));
    if (q.visible) g.dot(q.x, q.y, 7 * px, PREVIEW_INTERCEPT_COLOR, 0.95);
  }
}
