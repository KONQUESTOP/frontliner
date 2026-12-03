// Nukes as 3D arcs over the globe (src/client/render/globe/GlobeArcs):
// following a nuke along its flight curve, and the arc it draws.

import { describe, expect, it } from "vitest";
import { computeNukeControlPoints } from "../../../src/client/render/gl/utils/NukeTrajectory";
import {
  ArcGeometry,
  arcHeight,
  arcPeak,
  bezierAt,
  buildFlightArcs,
  buildPreviewArc,
  closestOnCurve,
  FLOATS_PER_VERTEX,
  NukeTracker,
  RELATION_ENEMY,
  RELATION_FRIENDLY,
  RELATION_SELF,
} from "../../../src/client/render/globe/GlobeArcs";
import {
  type GlobeView,
  mapToLatLon,
  rotFacing,
} from "../../../src/client/render/globe/GlobeMath";
import type { UnitState } from "../../../src/client/render/types";

const W = 2064;
const H = 1032;
const ref = (x: number, y: number) => Math.round(y) * W + Math.round(x);

function nuke(
  id: number,
  pos: number,
  lastPos: number,
  target: number,
  over: Partial<UnitState> = {},
): UnitState {
  return {
    id,
    unitType: "Atom Bomb",
    ownerID: 3,
    lastOwnerID: null,
    pos,
    lastPos,
    isActive: true,
    reachedTarget: false,
    retreating: false,
    targetable: true,
    waitTicks: 0,
    markedForDeletion: false,
    health: null,
    underConstruction: false,
    targetUnitId: null,
    targetTile: target,
    troops: 0,
    missileTimerQueue: [],
    level: 1,
    veterancy: 0,
    hasTrainStation: false,
    trainType: null,
    loaded: null,
    constructionStartTick: null,
    samUpgradeStartTick: null,
    samUpgradeStartRange: null,
    samUpgradeTargetLevel: null,
    samUpgradeDuration: null,
    ...over,
  };
}

describe("following a nuke", () => {
  const src = { x: 600, y: 400 };
  const dst = { x: 900, y: 520 };

  for (const up of [true, false]) {
    it(`finds its curve and progress (bowing ${up ? "up" : "down"})`, () => {
      const curve = computeNukeControlPoints(src.x, src.y, dst.x, dst.y, H, up);
      const tracker = new NukeTracker(W, H);
      const target = ref(dst.x, dst.y);
      const start = ref(src.x, src.y);
      tracker.update(new Map([[1, nuke(1, start, start, target)]]), 0);
      let now = 0;
      for (const s of [0.1, 0.25, 0.4]) {
        const p = bezierAt(curve, s);
        now += 100;
        tracker.update(
          new Map([[1, nuke(1, ref(p.x, p.y), start, target)]]),
          now,
        );
      }
      // A tick later it has eased to where the last update put it.
      const [arc] = tracker.arcs(now + 100);
      expect(arc.s).toBeGreaterThan(0.37);
      expect(arc.s).toBeLessThan(0.43);
      // The right side of the bow: its middle is where the real one is.
      const mid = bezierAt(arc.curve, 0.5);
      const want = bezierAt(curve, 0.5);
      expect(Math.hypot(mid.x - want.x, mid.y - want.y)).toBeLessThan(1e-6);
    });
  }

  it("eases between ticks and never goes backwards", () => {
    const tracker = new NukeTracker(W, H);
    const curve = computeNukeControlPoints(100, 100, 500, 100, H, true);
    const target = ref(500, 100);
    const start = ref(100, 100);
    tracker.update(new Map([[1, nuke(1, start, start, target)]]), 0);
    const p = bezierAt(curve, 0.5);
    tracker.update(new Map([[1, nuke(1, ref(p.x, p.y), start, target)]]), 100);
    const a = tracker.arcs(100)[0].s;
    const b = tracker.arcs(150)[0].s;
    const c = tracker.arcs(200)[0].s;
    expect(a).toBeLessThan(b);
    expect(b).toBeLessThan(c);
    expect(c).toBeCloseTo(closestOnCurve(curve, p.x, p.y).s, 2);
    // A tile wobble back a little doesn't move it backwards.
    const q = bezierAt(curve, 0.48);
    tracker.update(new Map([[1, nuke(1, ref(q.x, q.y), start, target)]]), 200);
    expect(tracker.arcs(300)[0].s).toBeGreaterThanOrEqual(c - 1e-9);
  });

  it("forgets a nuke once it lands, and ignores what doesn't fly", () => {
    const tracker = new NukeTracker(W, H);
    const t = ref(300, 300);
    tracker.update(
      new Map([
        [1, nuke(1, ref(10, 10), ref(10, 10), t)],
        [2, nuke(2, ref(20, 20), ref(20, 20), t, { unitType: "Warship" })],
        [3, nuke(3, ref(20, 20), ref(20, 20), t, { waitTicks: 5 })],
        [4, nuke(4, ref(20, 20), ref(20, 20), t, { isActive: false })],
      ]),
      0,
    );
    expect(tracker.size).toBe(1);
    tracker.update(new Map(), 100);
    expect(tracker.size).toBe(0);
  });

  it("aims a MIRV at its split point, like the engine", () => {
    const tracker = new NukeTracker(W, H);
    const launch = ref(400, 700);
    const target = ref(1200, 650);
    tracker.update(
      new Map([[1, nuke(1, launch, launch, target, { unitType: "MIRV" })]]),
      0,
      10,
    );
    const [arc] = tracker.arcs(0);
    expect(arc.curve.p3x).toBe(Math.floor((1200 + 400) / 2));
    expect(arc.curve.p3y).toBe(Math.max(0, 650 - 500) + 50);
    // Moving along doesn't rebuild it from the new position.
    const p = bezierAt(arc.curve, 0.3);
    tracker.update(
      new Map([
        [1, nuke(1, ref(p.x, p.y), launch, target, { unitType: "MIRV" })],
      ]),
      100,
      11,
    );
    expect(tracker.arcs(100)[0].curve.p0x).toBe(400);
  });

  it("joined mid-flight, starts the arc where the nuke is, not a guess", () => {
    const tracker = new NukeTracker(W, H);
    tracker.update(new Map(), 0, 10);
    // Seen first five ticks later: lastPos is just its previous tile.
    const pos = ref(700, 300);
    const prev = ref(699, 300);
    tracker.update(new Map([[1, nuke(1, pos, prev, ref(900, 320))]]), 500, 15);
    const [arc] = tracker.arcs(500);
    expect(arc.curve.p0x).toBe(700);
    expect(arc.s).toBe(0);
    // Seen on the very next tick: lastPos is the launch.
    const t2 = new NukeTracker(W, H);
    t2.update(new Map(), 0, 10);
    t2.update(new Map([[1, nuke(1, pos, prev, ref(900, 320))]]), 100, 11);
    expect(t2.arcs(100)[0].curve.p0x).toBe(699);
  });

  it("colours by who launched it", () => {
    const tracker = new NukeTracker(W, H);
    const t = ref(300, 300);
    const p = ref(10, 10);
    tracker.setRelations(3, new Set([4]));
    tracker.update(
      new Map([
        [1, nuke(1, p, p, t, { ownerID: 3 })],
        [2, nuke(2, p, p, t, { ownerID: 4 })],
        [3, nuke(3, p, p, t, { ownerID: 5 })],
      ]),
      0,
    );
    expect(tracker.arcs(0).map((a) => a.relation)).toEqual([
      RELATION_SELF,
      RELATION_FRIENDLY,
      RELATION_ENEMY,
    ]);
  });
});

describe("the arc", () => {
  const c = mapToLatLon(750, 450, W, H);
  const view: GlobeView = {
    rot: rotFacing(c.lat, c.lon),
    radius: 900,
    cx: 960,
    cy: 540,
    mapW: W,
    mapH: H,
  };
  const curve = computeNukeControlPoints(600, 400, 900, 520, H, true);

  it("leaves the ground at launch and lands on the target", () => {
    const peak = arcPeak(curve, W);
    expect(arcHeight(peak, 0)).toBe(0);
    expect(arcHeight(peak, 1)).toBe(0);
    expect(arcHeight(peak, 0.5)).toBeCloseTo(peak, 9);
    expect(peak).toBeGreaterThan(5);
  });

  it("builds triangles for a nuke in flight and for the aim preview", () => {
    const g = new ArcGeometry();
    buildFlightArcs(
      g,
      view,
      [
        {
          type: "Atom Bomb",
          relation: 0,
          curve,
          peak: arcPeak(curve, W),
          s: 0.5,
        },
      ],
      2,
    );
    expect(g.count).toBeGreaterThan(0);
    expect(g.count % 3).toBe(0);
    const flight = g.count;
    buildPreviewArc(
      g,
      view,
      {
        ...curve,
        tUntargetableStart: -1,
        tUntargetableEnd: -1,
        tSamIntercept: 0.7,
      },
      2,
    );
    expect(g.count).toBeGreaterThan(flight);
    // All on screen, nothing NaN.
    for (let i = 0; i < g.count; i++) {
      const x = g.data[i * FLOATS_PER_VERTEX];
      const y = g.data[i * FLOATS_PER_VERTEX + 1];
      expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true);
    }
  });

  it("draws nothing for a flight on the far side of the globe", () => {
    const g = new ArcGeometry();
    const far = computeNukeControlPoints(1700, 450, 1800, 450, H, true);
    buildFlightArcs(
      g,
      view,
      [
        {
          type: "Atom Bomb",
          relation: 0,
          curve: far,
          peak: arcPeak(far, W),
          s: 0.5,
        },
      ],
      1,
    );
    expect(g.count).toBe(0);
  });
});
