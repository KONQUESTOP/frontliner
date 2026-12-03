// The globe's camera.
//
// TransformHandler keeps owning the one zoom value (`scale`, pixels per
// tile); while the globe is on, its radius is `radiusForScale(scale)`, so on
// the equator a tile is as big as on the flat map. The globe stays a true
// sphere at every zoom (zoomed all the way in, the bit on screen is nearly
// flat anyway) and turns freely: a drag rolls it the way the pointer moves,
// over the poles too; a zoom keeps the point under the cursor where it is.
// The flat map only comes back when the player switches the globe off.
//
// Only the World map gets one, and only when the player opted in (see
// ClientGameRunner). With `transformHandler.globe === null` none of this runs.

import {
  applyRot,
  applyRotT,
  type GlobeView,
  latLonToMap,
  mapToLatLon,
  MIN_FRACTION,
  radiusForScale,
  type Rot,
  rotFacing,
  screenToLatLon,
  screenToTile,
  screenToView,
  switchScale,
  tileRadius,
  tileToScreen,
  type Vec3,
  vecToLatLon,
} from "./GlobeMath";
import type { GlobeRenderState } from "./GlobeTypes";

/** The parts of TransformHandler the globe reads and moves. */
export interface FlatCamera {
  scale: number;
  offsetX: number;
  offsetY: number;
  boundingRect(): { width: number; height: number };
}

const FACING: Vec3 = [0, 0, 1];

/** The furthest north or south the view turns: straight down on a pole. */
const MAX_LAT = 90;

function wrap180(deg: number): number {
  return ((((deg + 180) % 360) + 360) % 360) - 180;
}

export class GlobeController {
  /** The player's switch (the hidden setting); off means never a globe. */
  enabled = true;
  /** The globe is on screen (the flat map is not). */
  active = false;
  /**
   * The point facing the viewer, degrees. Like a desk globe it turns about
   * its polar axis and tilts up to each pole, north always up: never
   * upside down.
   */
  lat = 0;
  lon = 0;
  /** World -> view rotation (always rotFacing(lat, lon)). */
  rot: Rot = rotFacing(0, 0);

  constructor(
    private readonly mapW: number,
    private readonly mapH: number,
  ) {}

  /** Faces (lat, lon) degrees, north up; lat stops at the poles. */
  setFacing(lat: number, lon: number): void {
    this.lat = Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));
    this.lon = wrap180(lon);
    this.rot = rotFacing(this.lat, this.lon);
  }

  private switchScale(cam: FlatCamera): number {
    return switchScale(cam.boundingRect().height, this.mapW);
  }

  /** The globe as laid out on the canvas, in CSS pixels. */
  view(cam: FlatCamera, scale: number = cam.scale): GlobeView {
    const rect = cam.boundingRect();
    return {
      rot: this.rot,
      radius: radiusForScale(scale, this.mapW),
      cx: rect.width / 2,
      cy: rect.height / 2,
      mapW: this.mapW,
      mapH: this.mapH,
    };
  }

  /** The flat map's centre point (same formula as ClientGameRunner.syncCamera). */
  private flatCenter(cam: FlatCamera): { x: number; y: number } {
    const rect = cam.boundingRect();
    return {
      x:
        cam.offsetX +
        this.mapW / 2 +
        (rect.width - this.mapW) / (2 * cam.scale),
      y:
        cam.offsetY +
        this.mapH / 2 +
        (rect.height - this.mapH) / (2 * cam.scale),
    };
  }

  /** Turns the globe on, facing what the flat map was centred on, north up. */
  maybeEnter(cam: FlatCamera): boolean {
    if (!this.enabled || this.active) return false;
    const c = this.flatCenter(cam);
    const x = Math.max(0, Math.min(this.mapW, c.x));
    const y = Math.max(0, Math.min(this.mapH, c.y));
    const ll = mapToLatLon(x, y, this.mapW, this.mapH);
    this.setFacing(ll.lat, ll.lon);
    this.clampScale(cam);
    this.active = true;
    return true;
  }

  private clampScale(cam: FlatCamera): void {
    const min = Math.max(0.2, MIN_FRACTION * this.switchScale(cam));
    if (cam.scale < min) cam.scale = min;
  }

  /**
   * Back to the flat map (the globe switched off), centred on the globe's
   * centre point. The caller clamps the offsets afterwards.
   */
  exitToFlat(cam: FlatCamera): void {
    if (!this.active) return;
    const c = this.centerPoint();
    this.active = false;
    const rect = cam.boundingRect();
    // Inverse of TransformHandler.screenToWorldCoordinatesFloat at the
    // canvas centre.
    cam.offsetX =
      c.x - this.mapW / 2 - (rect.width / 2 - this.mapW / 2) / cam.scale;
    cam.offsetY =
      c.y - this.mapH / 2 - (rect.height / 2 - this.mapH / 2) / cam.scale;
  }

  /**
   * A zoom while the globe shows (scale already updated and clamped by
   * TransformHandler): the point under the cursor stays under it (as near
   * as it can with north up and the view stopping at the poles).
   */
  onZoom(
    cam: FlatCamera,
    canvasX: number,
    canvasY: number,
    oldScale: number = cam.scale,
  ): void {
    const want = screenToLatLon(this.view(cam, oldScale), canvasX, canvasY);
    this.clampScale(cam);
    if (want === null) return;
    for (let i = 0; i < 8; i++) {
      const now = screenToLatLon(this.view(cam), canvasX, canvasY);
      // Off the (smaller) globe now: just zoom about its centre.
      if (now === null) return;
      const dLat = want.lat - now.lat;
      const dLon = wrap180(want.lon - now.lon);
      if (Math.abs(dLat) + Math.abs(dLon) < 1e-9) return;
      this.setFacing(this.lat + dLat, this.lon + dLon);
    }
  }

  /**
   * A drag turns the globe like a desk globe: sideways spins it about its
   * axis, up and down tilts it, as far as looking straight down on a pole.
   * At the centre of the view the map moves with the pointer.
   */
  onDrag(cam: FlatCamera, dx: number, dy: number): void {
    if (dx === 0 && dy === 0) return;
    const r = Math.max(1, this.view(cam).radius);
    const DEG = 180 / Math.PI;
    // Near a pole a sideways drag spins the globe at the speed it turns at
    // the centre of the view, not at the equator's.
    const k = 1 / Math.max(Math.cos((this.lat * Math.PI) / 180), 0.35);
    this.setFacing(this.lat + (dy / r) * DEG, this.lon - (dx / r) * DEG * k);
  }

  /**
   * One step of a camera fly-to: turns the globe a fraction `r` of the way
   * to the tile (at most `maxTiles` tiles' worth).
   */
  stepToward(
    _cam: FlatCamera,
    tile: { x: number; y: number },
    r: number,
    maxTiles: number,
  ): void {
    const ll = mapToLatLon(tile.x + 0.5, tile.y + 0.5, this.mapW, this.mapH);
    // The map's top row lies past 90°N: aim just short of the pole, so the
    // centre reads back on the target's meridian and the fly-to can finish.
    const lat = Math.max(-89.9, Math.min(89.9, ll.lat));
    const maxDeg = (maxTiles / tileRadius(this.mapW)) * (180 / Math.PI);
    const step = (d: number) => Math.max(-maxDeg, Math.min(maxDeg, d * r));
    this.setFacing(
      this.lat + step(lat - this.lat),
      this.lon + step(wrap180(ll.lon - this.lon)),
    );
  }

  /** The tile under a canvas point, (-1, -1) off the globe or the map. */
  canvasToTile(
    cam: FlatCamera,
    x: number,
    y: number,
  ): { x: number; y: number } {
    return screenToTile(this.view(cam), x, y);
  }

  /** Where a map point is on the canvas; far off screen on the back side. */
  tileToCanvas(
    cam: FlatCamera,
    x: number,
    y: number,
  ): { x: number; y: number } {
    return tileToScreen(this.view(cam), x, y);
  }

  /** The map point facing the viewer (y may be past the bottom edge). */
  private centerPoint(): { x: number; y: number } {
    const ll = vecToLatLon(applyRotT(this.rot, FACING));
    return latLonToMap(ll.lat, ll.lon, this.mapW, this.mapH);
  }

  /** The tile at the globe's centre (kept on the map). */
  centerTile(_cam?: FlatCamera): { x: number; y: number } {
    const c = this.centerPoint();
    return {
      x: Math.min(c.x, this.mapW - 1e-9),
      y: Math.max(0, Math.min(this.mapH - 1e-9, c.y)),
    };
  }

  /**
   * The map area on screen, in tiles (x unwrapped around the centre, or the
   * whole width when a pole is in view), or null when the whole globe is on
   * screen. The renderer still skips it when it wouldn't be sharper.
   */
  visibleArea(
    cam: FlatCamera,
  ): { x0: number; y0: number; x1: number; y1: number } | null {
    const rect = cam.boundingRect();
    const v = this.view(cam);
    // The whole globe fits on screen: the whole-map texture is sharp enough.
    if (2 * v.radius <= Math.min(rect.width, rect.height)) return null;
    const c = this.centerPoint();
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    const NX = 16;
    const NY = 10;
    for (let i = 0; i <= NX; i++) {
      for (let j = 0; j <= NY; j++) {
        const sv = screenToView(
          v,
          (rect.width * i) / NX,
          (rect.height * j) / NY,
        );
        if (sv === null) continue;
        const ll = vecToLatLon(applyRotT(this.rot, sv));
        const m = latLonToMap(ll.lat, ll.lon, this.mapW, this.mapH);
        let x = m.x;
        if (x - c.x > this.mapW / 2) x -= this.mapW;
        else if (c.x - x > this.mapW / 2) x += this.mapW;
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        y0 = Math.min(y0, m.y);
        y1 = Math.max(y1, m.y);
      }
    }
    if (!(x1 >= x0)) return null;
    // A pole on screen: every longitude meets there.
    for (const [pole, edge] of [
      [1, 0],
      [-1, this.mapH],
    ] as const) {
      const p = applyRot(this.rot, [0, pole, 0]);
      const sx = v.cx + p[0] * v.radius;
      const sy = v.cy - p[1] * v.radius;
      if (
        p[2] > 0 &&
        sx >= 0 &&
        sx <= rect.width &&
        sy >= 0 &&
        sy <= rect.height
      ) {
        x0 = 0;
        x1 = this.mapW;
        if (edge === 0) y0 = 0;
        else y1 = this.mapH;
      }
    }
    if (x1 - x0 > this.mapW / 2) {
      x0 = 0;
      x1 = this.mapW;
    }
    // Between grid points the edge can bulge out a little.
    const mx = x1 - x0 >= this.mapW ? 0 : (x1 - x0) * 0.04 + 2;
    const my = (y1 - y0) * 0.04 + 2;
    const area = {
      x0: x0 - mx,
      y0: Math.max(0, y0 - my),
      x1: x1 + mx,
      y1: Math.min(this.mapH, y1 + my),
    };
    return area.y1 > area.y0 ? area : null;
  }

  /** For the renderer, in device pixels; null while the flat map shows. */
  renderState(
    cam: FlatCamera,
    cssW: number,
    cssH: number,
    dpr: number,
  ): GlobeRenderState | null {
    if (!this.active) return null;
    return {
      rot: this.rot,
      radius: radiusForScale(cam.scale, this.mapW) * dpr,
      cx: (cssW / 2) * dpr,
      cy: (cssH / 2) * dpr,
      pixelRatio: dpr,
      detail: this.visibleArea(cam),
    };
  }
}
