// The 3D globe view of the World map (src/client/render/globe): the map
// wrapped on a real Earth, turned freely, picking on it, and the camera.

import { describe, expect, it } from "vitest";
import {
  type FlatCamera,
  GlobeController,
} from "../../../src/client/render/globe/GlobeController";
import {
  type GlobeView,
  latLonToMap,
  latLonToScreen,
  liftedToScreen,
  mapToLatLon,
  mapToScreen,
  poleFrameRows,
  poleWidening,
  radiusForScale,
  rotFacing,
  screenToLatLon,
  screenToMap,
  screenToTile,
  seamWidths,
  switchScale,
  tileRadius,
  tileToScreen,
} from "../../../src/client/render/globe/GlobeMath";

const W = 2064;
const H = 1032;

describe("World map on the Earth", () => {
  it("round-trips map points through lat/lon, full and compact size", () => {
    for (const [w, h] of [
      [W, H],
      [W / 2, H / 2],
    ]) {
      for (let x = 0.5; x < w; x += 97) {
        for (let y = 0.5; y < h; y += 61) {
          const ll = mapToLatLon(x, y, w, h);
          const m = latLonToMap(ll.lat, ll.lon, w, h);
          expect(m.x).toBeCloseTo(x, 6);
          expect(m.y).toBeCloseTo(y, 6);
        }
      }
    }
  });

  it("puts landmarks where the map draws them", () => {
    // Cape Agulhas, Hawaii (fitted on the map art, within a few tiles).
    const agulhas = latLonToMap(-34.83, 20.0, W, H);
    expect(Math.abs(agulhas.x - 1078.5)).toBeLessThan(6);
    expect(Math.abs(agulhas.y - 734.5)).toBeLessThan(6);
    const hawaii = latLonToMap(19.6, -155.5, W, H);
    expect(Math.abs(hawaii.x - 77.5)).toBeLessThan(6);
    expect(Math.abs(hawaii.y - 415.5)).toBeLessThan(6);
  });

  it("widens names and icons by exactly what the globe narrows the map", () => {
    expect(poleWidening(H / 2, H)).toBeCloseTo(1, 2);
    // 60°N: the globe draws the map half as wide, so they're drawn twice as wide.
    const y60 = latLonToMap(60, 0, W, H).y;
    expect(poleWidening(y60, H)).toBeCloseTo(2, 6);
    // Capped by the poles.
    expect(poleWidening(0, H)).toBeLessThanOrEqual(5 + 1e-9);
  });
});

describe("seam and pole frame", () => {
  it("measures the impassable frame at each end of every row", () => {
    // Row 0: 3 frame tiles left, 2 right; row 1: none; row 2: all frame.
    const frame = (x: number, y: number) =>
      y === 2 || (y === 0 && (x < 3 || x >= 18));
    const m = seamWidths(frame, 20, 3);
    expect([...m]).toEqual([3, 2, 0, 0, 5, 5]);
  });

  it("counts the frame rows along the top and bottom edges", () => {
    // 5 full rows at the top thinning out, 3 at the bottom.
    const frame = (x: number, y: number) =>
      y < 5 || (y < 8 && x % 2 === 0) || y >= 400 - 3;
    expect(poleFrameRows(frame, 512, 400)).toEqual({ top: 8, bottom: 3 });
  });
});

describe("the globe", () => {
  const facing = (lat: number, lon: number, radius = 400): GlobeView => ({
    rot: rotFacing(lat, lon),
    radius,
    cx: 960,
    cy: 540,
    mapW: W,
    mapH: H,
  });

  it("faces its centre point at the middle of the disk", () => {
    const ll = screenToLatLon(facing(30, -40), 960, 540)!;
    expect(ll.lat).toBeCloseTo(30, 9);
    expect(ll.lon).toBeCloseTo(-40, 9);
  });

  it("misses outside the disk", () => {
    expect(screenToLatLon(facing(30, -40), 960 + 401, 540)).toBeNull();
    expect(screenToTile(facing(30, -40), 960, 540 - 401)).toEqual({
      x: -1,
      y: -1,
    });
  });

  it("projects and picks the same point, however it's turned", () => {
    for (const [lat, lon] of [
      [0, 0],
      [72, 140],
      [-80, -60],
      [90, 0],
      [-90, 33],
    ]) {
      const v = facing(lat, lon);
      for (const [px, py] of [
        [960, 540],
        [700, 300],
        [1250, 780],
        [960 - 390, 540],
      ]) {
        const ll = screenToLatLon(v, px, py)!;
        const back = latLonToScreen(v, ll.lat, ll.lon);
        expect(back.visible).toBe(true);
        expect(back.x).toBeCloseTo(px, 6);
        expect(back.y).toBeCloseTo(py, 6);
        const m = screenToMap(v, px, py)!;
        const s = mapToScreen(v, m.x, m.y);
        expect(s.x).toBeCloseTo(px, 6);
        expect(s.y).toBeCloseTo(py, 6);
      }
    }
  });

  it("north is up and east is right at the centre", () => {
    const v = facing(10, 20);
    const up = screenToLatLon(v, 960, 500)!;
    const right = screenToLatLon(v, 1000, 540)!;
    expect(up.lat).toBeGreaterThan(10);
    expect(right.lon).toBeGreaterThan(20);
  });

  it("draws the far north its true shape, not the flat map's stretch", () => {
    // Facing 70°N: a patch of map a degree square on the Earth looks square.
    const v = facing(70, 0, 5000);
    const a = latLonToScreen(v, 70, 0);
    const east = latLonToScreen(v, 70, 1 / Math.cos((70 * Math.PI) / 180));
    const north = latLonToScreen(v, 71, 0);
    expect(east.x - a.x).toBeCloseTo(a.y - north.y, 0);
    // ...so a map tile there is cos(70°) as wide as it is tall.
    const t0 = mapToScreen(v, 1000, latLonToMap(70, 0, W, H).y);
    const t1 = mapToScreen(v, 1001, latLonToMap(70, 0, W, H).y);
    const t2 = mapToScreen(v, 1000, latLonToMap(70, 0, W, H).y + 1);
    const wide = Math.hypot(t1.x - t0.x, t1.y - t0.y);
    const tall = Math.hypot(t2.x - t0.x, t2.y - t0.y);
    expect(wide / tall).toBeCloseTo(
      Math.cos((70 * Math.PI) / 180) / LAT_TILE_DEG,
      2,
    );
  });

  it("wraps the seam and hides the far side", () => {
    const v = facing(0, -168.2); // the map's left edge, at the Bering Strait
    const west = screenToMap(v, 900, 540)!;
    expect(west.x).toBeGreaterThan(W - 200);
    expect(mapToScreen(v, W / 2, H / 2).visible).toBe(false);
    expect(tileToScreen(v, W / 2, H / 2).x).toBeLessThan(-1e4);
  });

  it("keeps an equator tile as big as on the flat map", () => {
    const scale = 5;
    const v = facing(0, 0, radiusForScale(scale, W));
    const a = screenToMap(v, 960, 540)!;
    const b = screenToMap(v, 961, 540)!;
    expect(b.x - a.x).toBeCloseTo(1 / scale, 4);
  });
});

/** Degrees of latitude per map row over degrees of longitude per column. */
const LAT_TILE_DEG = (175.8 * W) / (360 * H);

describe("points above the map", () => {
  const v: GlobeView = {
    rot: rotFacing(20, 10),
    radius: 400,
    cx: 960,
    cy: 540,
    mapW: W,
    mapH: H,
  };
  const at = latLonToMap(20, 10, W, H);

  it("sit on the map at height 0", () => {
    const g = mapToScreen(v, at.x + 30, at.y - 20);
    const l = liftedToScreen(v, at.x + 30, at.y - 20, 0);
    expect(l.x).toBeCloseTo(g.x, 6);
    expect(l.y).toBeCloseTo(g.y, 6);
  });

  it("rise up the screen, even straight under the camera", () => {
    const g = liftedToScreen(v, at.x, at.y, 0);
    const h = liftedToScreen(v, at.x, at.y, 40);
    expect(h.visible).toBe(true);
    expect(h.y).toBeLessThan(g.y - 5);
  });

  it("peek over the horizon from behind when high enough", () => {
    // 120° east of the centre: well behind the rim.
    const behind = latLonToMap(20, 130, W, H);
    expect(liftedToScreen(v, behind.x, behind.y, 2).visible).toBe(false);
    const high = liftedToScreen(v, behind.x, behind.y, tileRadius(W) * 1.2);
    expect(high.visible).toBe(true);
    expect(high.x).toBeGreaterThan(960 + 400);
  });
});

class FakeCamera implements FlatCamera {
  constructor(
    public scale: number,
    public offsetX: number,
    public offsetY: number,
    private w = 1920,
    private h = 1080,
  ) {}
  boundingRect() {
    return { width: this.w, height: this.h };
  }
  /** TransformHandler.screenToWorldCoordinatesFloat on the flat map. */
  tileAt(px: number, py: number) {
    return {
      x: (px - W / 2) / this.scale + this.offsetX + W / 2,
      y: (py - H / 2) / this.scale + this.offsetY + H / 2,
    };
  }
}

describe("the globe's camera", () => {
  const sw = switchScale(1080, W);

  it("comes on at any zoom, facing the flat view's centre, north up", () => {
    for (const scale of [sw * 0.8, 6, 18]) {
      const g = new GlobeController(W, H);
      const cam = new FakeCamera(scale, -300, 120);
      const before = cam.tileAt(960, 540);
      expect(g.maybeEnter(cam)).toBe(true);
      const c = g.centerTile(cam);
      expect(c.x).toBeCloseTo(before.x, 6);
      expect(c.y).toBeCloseTo(before.y, 6);
      const above = g.canvasToTile(cam, 960, 500);
      expect(above.y).toBeLessThan(c.y);
    }
  });

  it("never comes on when disabled", () => {
    const g = new GlobeController(W, H);
    g.enabled = false;
    expect(g.maybeEnter(new FakeCamera(0.2, 0, 0))).toBe(false);
  });

  it("stays a globe all the way in (no hand-off to the flat map)", () => {
    const g = new GlobeController(W, H);
    const cam = new FakeCamera(sw, 0, 0);
    g.maybeEnter(cam);
    for (let i = 0; i < 40; i++) {
      const old = cam.scale;
      cam.scale = Math.min(20, cam.scale * 1.2);
      g.onZoom(cam, 960, 540, old);
    }
    expect(g.active).toBe(true);
  });

  it("zooming keeps the point under the cursor", () => {
    for (const scale of [sw * 0.6, sw * 2, 8, 16]) {
      const g = new GlobeController(W, H);
      const cam = new FakeCamera(scale, 0, -200);
      g.maybeEnter(cam);
      const cursor = { x: 1100, y: 600 };
      const under = g.canvasToTile(cam, cursor.x, cursor.y);
      const oldScale = cam.scale;
      cam.scale *= 1.15;
      g.onZoom(cam, cursor.x, cursor.y, oldScale);
      const now = g.canvasToTile(cam, cursor.x, cursor.y);
      expect(Math.abs(now.x - under.x)).toBeLessThan(0.01);
      expect(Math.abs(now.y - under.y)).toBeLessThan(0.01);
    }
  });

  it("a drag moves the map with the pointer", () => {
    const g = new GlobeController(W, H);
    const cam = new FakeCamera(sw * 1.5, 0, 0);
    g.maybeEnter(cam);
    const before = g.canvasToTile(cam, 960, 540);
    g.onDrag(cam, 80, -30);
    const after = g.canvasToTile(cam, 960 + 80, 540 - 30);
    // A spin plus a tilt (north stays up): within a fraction of a tile.
    expect(Math.abs(after.x - before.x)).toBeLessThan(0.25);
    expect(Math.abs(after.y - before.y)).toBeLessThan(0.25);
  });

  it("tilts up to the north pole, never past it, north always up", () => {
    const g = new GlobeController(W, H);
    const cam = new FakeCamera(sw, 0, 0);
    g.maybeEnter(cam);
    // Drag down again and again: the view climbs north and stops on the pole.
    for (let i = 0; i < 80; i++) g.onDrag(cam, 0, 20);
    expect(g.lat).toBe(90);
    // Straight down on the pole: the map's top row is under the centre.
    expect(g.centerTile(cam).y).toBeLessThan(2);
    // And all the way the other way, onto the south pole.
    for (let i = 0; i < 200; i++) g.onDrag(cam, 0, -20);
    expect(g.lat).toBe(-90);
    // North stays up: just above the centre is further north.
    g.setFacing(40, 10);
    const c = g.canvasToTile(cam, 960, 540);
    expect(g.canvasToTile(cam, 960, 500).y).toBeLessThan(c.y);
  });

  it("turns all the way round east to west", () => {
    const g = new GlobeController(W, H);
    const cam = new FakeCamera(sw, 0, 0);
    g.maybeEnter(cam);
    const start = { lat: g.lat, lon: g.lon };
    const step = 40;
    const steps = Math.round((2 * Math.PI * radiusForScale(sw, W)) / step);
    for (let i = 0; i < steps; i++) g.onDrag(cam, step, 0);
    expect(Math.abs(g.lat - start.lat)).toBeLessThan(1e-9);
    // One full turn round (2πR of dragging) brings it back.
    expect(Math.abs(((g.lon - start.lon + 540) % 360) - 180)).toBeLessThan(2);
  });

  it("a fly-to turns the globe to the target", () => {
    const g = new GlobeController(W, H);
    const cam = new FakeCamera(sw * 2, 0, 0);
    g.maybeEnter(cam);
    const target = { x: 1078, y: 734 }; // Cape Agulhas
    for (let i = 0; i < 200; i++) g.stepToward(cam, target, 0.2, 40);
    const c = g.centerTile(cam);
    expect(Math.abs(c.x - (target.x + 0.5))).toBeLessThan(0.5);
    expect(Math.abs(c.y - (target.y + 0.5))).toBeLessThan(0.5);
  });

  it("a fly-to the map's top row (past 90°N) still arrives", () => {
    const g = new GlobeController(W, H);
    const cam = new FakeCamera(sw * 2, 0, 0);
    g.maybeEnter(cam);
    const target = { x: 500, y: 0 };
    for (let i = 0; i < 300; i++) g.stepToward(cam, target, 0.2, 40);
    const c = g.centerTile(cam);
    expect(Math.abs(c.x - (target.x + 0.5))).toBeLessThan(1);
    expect(Math.abs(c.y - target.y)).toBeLessThan(2);
  });

  it("won't zoom the globe smaller than its floor", () => {
    const g = new GlobeController(W, H);
    const cam = new FakeCamera(sw * 0.8, 0, 0);
    g.maybeEnter(cam);
    cam.scale = 0.2;
    g.onZoom(cam, 960, 540);
    expect(cam.scale).toBeGreaterThanOrEqual(sw * 0.25 - 1e-9);
    expect(g.active).toBe(true);
  });

  it("switching it off puts the flat map on the same spot", () => {
    const g = new GlobeController(W, H);
    const cam = new FakeCamera(6, 100, -50);
    g.maybeEnter(cam);
    g.onDrag(cam, 300, 120);
    const c = g.centerTile(cam);
    g.exitToFlat(cam);
    expect(g.active).toBe(false);
    const flat = cam.tileAt(960, 540);
    expect(flat.x).toBeCloseTo(c.x, 6);
    expect(flat.y).toBeCloseTo(c.y, 6);
  });

  it("hands the renderer device pixels, and nothing while flat", () => {
    const g = new GlobeController(W, H);
    const cam = new FakeCamera(sw * 0.8, 0, 0);
    expect(g.renderState(cam, 1920, 1080, 2)).toBeNull();
    g.maybeEnter(cam);
    const s = g.renderState(cam, 1920, 1080, 2)!;
    expect(s.cx).toBe(1920);
    expect(s.cy).toBe(1080);
    expect(s.radius).toBeCloseTo(radiusForScale(cam.scale, W) * 2, 6);
    expect(s.rot).toHaveLength(9);
    // Zoomed out the whole-map texture is enough...
    expect(s.detail).toBeNull();
  });

  it("asks for a close-up of the visible area once zoomed in", () => {
    const g = new GlobeController(W, H);
    const cam = new FakeCamera(8, -200, 100);
    g.maybeEnter(cam);
    const d = g.renderState(cam, 1920, 1080, 2)!.detail!;
    for (const [px, py] of [
      [0, 0],
      [1919, 0],
      [0, 1079],
      [1919, 1079],
      [960, 540],
    ]) {
      const t = g.canvasToTile(cam, px, py);
      expect(t.x).toBeGreaterThanOrEqual(d.x0);
      expect(t.x).toBeLessThanOrEqual(d.x1);
      expect(t.y).toBeGreaterThanOrEqual(d.y0);
      expect(t.y).toBeLessThanOrEqual(d.y1);
    }
    expect(d.x1 - d.x0).toBeLessThan(W / 2);
  });

  it("with a pole in view, the close-up spans every longitude", () => {
    const g = new GlobeController(W, H);
    const cam = new FakeCamera(6, 0, 0);
    g.maybeEnter(cam);
    g.setFacing(88, 30);
    const d = g.renderState(cam, 1920, 1080, 2)!.detail!;
    expect(d.x0).toBeLessThanOrEqual(0);
    expect(d.x1).toBeGreaterThanOrEqual(W);
    expect(d.y0).toBe(0);
  });
});
