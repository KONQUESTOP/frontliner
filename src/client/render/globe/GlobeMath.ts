// Pure math for the 3D globe view of the World map (no GL, no DOM).
//
// The World map art is an equirectangular (plate carrée) projection, fitted
// on landmarks: x spans 360° of longitude starting at the Bering Strait,
// and y runs from 90.2°N down to 85.6°S. That projection is what stretches
// the far north and south on the flat map (Greenland as big as Africa);
// wrapped on a sphere by latitude and longitude it becomes the real Earth
// again, every country its true shape.
//
// The globe is drawn orthographically: a disk of radius R pixels, centred
// on (cx, cy), turned by a rotation matrix `rot` (world -> view). It turns
// freely, over the poles too. The shader (shaders/globe.frag.glsl) runs the
// same algebra per pixel, so a pixel and the tile picked under it always
// agree.
//
// World axes: x = cos(lat) sin(lon), y = sin(lat), z = cos(lat) cos(lon).
// View axes: x right, y up, z towards the viewer.
//
// Client-only: Math.sin etc. are fine here (the engine's DetMath rule is for
// the deterministic simulation, which this never touches).

/** Longitude (degrees) of the map's left edge, u = 0. */
export const LON0 = -168.2;
/** Latitude (degrees) of the map's top edge, v = 0. */
export const LAT_TOP = 90.2;
/** Degrees of latitude from the top edge to the bottom edge. */
export const LAT_SPAN = 175.8;

const DEG = 180 / Math.PI;
const RAD = Math.PI / 180;

/** A 3x3 rotation, row-major: view = rot · world. */
export type Rot = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export type Vec3 = [number, number, number];

export interface GlobeView {
  /** World -> view rotation. */
  rot: Rot;
  /** Globe radius in pixels. */
  radius: number;
  /** Globe centre on screen, pixels from the top-left. */
  cx: number;
  cy: number;
  /** Map size in tiles. */
  mapW: number;
  mapH: number;
}

export interface LatLon {
  /** Degrees, north positive. */
  lat: number;
  /** Degrees in [-180, 180), east positive. */
  lon: number;
}

function wrap180(deg: number): number {
  const d = (((deg + 180) % 360) + 360) % 360;
  return d - 180;
}

/** Wraps a map x into [0, W). */
export function wrapX(x: number, W: number): number {
  return ((x % W) + W) % W;
}

// --- Map <-> lat/lon ---------------------------------------------------------

/** The lat/lon of a map point (continuous tile coordinates). */
export function mapToLatLon(
  x: number,
  y: number,
  W: number,
  H: number,
): LatLon {
  return {
    lat: LAT_TOP - (LAT_SPAN * y) / H,
    lon: wrap180((360 * x) / W + LON0),
  };
}

/** The map point (continuous) at a lat/lon; y may fall outside [0, H). */
export function latLonToMap(
  lat: number,
  lon: number,
  W: number,
  H: number,
): { x: number; y: number } {
  const u = ((((lon - LON0) % 360) + 360) % 360) / 360;
  return { x: u * W, y: ((LAT_TOP - lat) / LAT_SPAN) * H };
}

/** The lat/lon (degrees) as a unit vector on the globe. */
export function latLonToVec(lat: number, lon: number): Vec3 {
  const la = lat * RAD;
  const lo = lon * RAD;
  return [
    Math.cos(la) * Math.sin(lo),
    Math.sin(la),
    Math.cos(la) * Math.cos(lo),
  ];
}

export function vecToLatLon(w: Vec3): LatLon {
  const y = Math.max(-1, Math.min(1, w[1]));
  return {
    lat: Math.asin(y) * DEG,
    lon: wrap180(Math.atan2(w[0], w[2]) * DEG),
  };
}

/** Caps poleWidening (and the shaders' copy of it) by the poles. */
export const MIN_POLE_COS = 0.2;

/**
 * How much wider than on the flat map a thing drawn at map row y must be
 * to look its normal shape on the globe (1 / cos(latitude), capped so the
 * last rows by the poles stay sane).
 */
export function poleWidening(y: number, H: number): number {
  const lat = LAT_TOP - (LAT_SPAN * y) / H;
  return 1 / Math.max(Math.cos(lat * RAD), MIN_POLE_COS);
}

// --- Rotations ---------------------------------------------------------------

export const IDENTITY: Rot = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function mulRot(a: Rot, b: Rot): Rot {
  const o: Rot = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      o[i * 3 + j] =
        a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
    }
  }
  return o;
}

export function applyRot(r: Rot, v: Vec3): Vec3 {
  return [
    r[0] * v[0] + r[1] * v[1] + r[2] * v[2],
    r[3] * v[0] + r[4] * v[1] + r[5] * v[2],
    r[6] * v[0] + r[7] * v[1] + r[8] * v[2],
  ];
}

/** rotᵀ · v: view -> world. */
export function applyRotT(r: Rot, v: Vec3): Vec3 {
  return [
    r[0] * v[0] + r[3] * v[1] + r[6] * v[2],
    r[1] * v[0] + r[4] * v[1] + r[7] * v[2],
    r[2] * v[0] + r[5] * v[1] + r[8] * v[2],
  ];
}

/** Rotation by `angle` radians about a unit axis (Rodrigues). */
export function axisAngle(axis: Vec3, angle: number): Rot {
  const [x, y, z] = axis;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const t = 1 - c;
  return [
    t * x * x + c,
    t * x * y - s * z,
    t * x * z + s * y,
    t * x * y + s * z,
    t * y * y + c,
    t * y * z - s * x,
    t * x * z - s * y,
    t * y * z + s * x,
    t * z * z + c,
  ];
}

/**
 * The shortest rotation taking unit vector a onto unit vector b, or only
 * `fraction` of the way there (and at most `maxAngle` radians).
 */
export function rotBetween(
  a: Vec3,
  b: Vec3,
  fraction = 1,
  maxAngle = Infinity,
): Rot {
  const cx = a[1] * b[2] - a[2] * b[1];
  const cy = a[2] * b[0] - a[0] * b[2];
  const cz = a[0] * b[1] - a[1] * b[0];
  const s = Math.hypot(cx, cy, cz);
  const c = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  if (s < 1e-12) return IDENTITY;
  const angle = Math.atan2(s, c);
  return axisAngle(
    [cx / s, cy / s, cz / s],
    Math.min(angle * fraction, maxAngle),
  );
}

/** Facing (lat, lon) degrees with north straight up. */
export function rotFacing(lat: number, lon: number): Rot {
  // view = Rx(lat) · Ry(-lon) · world
  const la = lat * RAD;
  const lo = lon * RAD;
  const ry: Rot = [
    Math.cos(lo),
    0,
    -Math.sin(lo),
    0,
    1,
    0,
    Math.sin(lo),
    0,
    Math.cos(lo),
  ];
  const rx: Rot = [
    1,
    0,
    0,
    0,
    Math.cos(la),
    -Math.sin(la),
    0,
    Math.sin(la),
    Math.cos(la),
  ];
  return mulRot(rx, ry);
}

/** Re-orthonormalises a rotation (rounding creeps in over many drags). */
export function orthonormalize(r: Rot): Rot {
  const zl = Math.hypot(r[6], r[7], r[8]);
  const z: Vec3 = [r[6] / zl, r[7] / zl, r[8] / zl];
  const d = r[3] * z[0] + r[4] * z[1] + r[5] * z[2];
  const y0: Vec3 = [r[3] - d * z[0], r[4] - d * z[1], r[5] - d * z[2]];
  const yl = Math.hypot(...y0);
  const y: Vec3 = [y0[0] / yl, y0[1] / yl, y0[2] / yl];
  const x: Vec3 = [
    y[1] * z[2] - y[2] * z[1],
    y[2] * z[0] - y[0] * z[2],
    y[0] * z[1] - y[1] * z[0],
  ];
  return [x[0], x[1], x[2], y[0], y[1], y[2], z[0], z[1], z[2]];
}

// --- Screen <-> globe --------------------------------------------------------

/** The view-space unit vector under a screen point, or null off the disk. */
export function screenToView(
  view: GlobeView,
  px: number,
  py: number,
): Vec3 | null {
  const nx = (px - view.cx) / view.radius;
  const ny = -(py - view.cy) / view.radius;
  const r2 = nx * nx + ny * ny;
  if (r2 > 1) return null;
  return [nx, ny, Math.sqrt(1 - r2)];
}

/** The lat/lon under a screen point, or null off the globe. */
export function screenToLatLon(
  view: GlobeView,
  px: number,
  py: number,
): LatLon | null {
  const v = screenToView(view, px, py);
  return v === null ? null : vecToLatLon(applyRotT(view.rot, v));
}

/**
 * Where a lat/lon lands on screen. `visible` is false on the far side of the
 * globe (the point is then still projected, behind the disk).
 */
export function latLonToScreen(
  view: GlobeView,
  lat: number,
  lon: number,
): { x: number; y: number; visible: boolean } {
  const v = applyRot(view.rot, latLonToVec(lat, lon));
  return {
    x: view.cx + v[0] * view.radius,
    y: view.cy - v[1] * view.radius,
    visible: v[2] > 0,
  };
}

/**
 * The map point under a screen point (continuous; y may be past the map's
 * bottom edge, which stops short of the south pole), or null off the globe.
 */
export function screenToMap(
  view: GlobeView,
  px: number,
  py: number,
): { x: number; y: number } | null {
  const ll = screenToLatLon(view, px, py);
  return ll === null ? null : latLonToMap(ll.lat, ll.lon, view.mapW, view.mapH);
}

/** Where a map point (continuous) lands on screen. */
export function mapToScreen(
  view: GlobeView,
  x: number,
  y: number,
): { x: number; y: number; visible: boolean } {
  const ll = mapToLatLon(x, y, view.mapW, view.mapH);
  return latLonToScreen(view, ll.lat, ll.lon);
}

/** How far the "up" of a raised point leans towards the top of the screen. */
export const LIFT_TILT = 0.8;

/**
 * Where a point `h` tiles above the map at (x, y) lands on screen: raised
 * along the globe's surface normal, leaning towards the top of the screen
 * so height shows even straight under the camera. `visible` is false when
 * the globe hides it.
 */
export function liftedToScreen(
  view: GlobeView,
  x: number,
  y: number,
  h: number,
): { x: number; y: number; visible: boolean } {
  const ll = mapToLatLon(x, y, view.mapW, view.mapH);
  const n = applyRot(view.rot, latLonToVec(ll.lat, ll.lon));
  const k = h / tileRadius(view.mapW);
  const px = n[0] * (1 + k);
  const py = n[1] * (1 + k);
  const pz = n[2] * (1 + k);
  const hidden = pz < 0 && px * px + py * py < 1;
  return {
    x: view.cx + view.radius * px,
    y: view.cy - view.radius * (py + LIFT_TILT * k * Math.max(n[2], 0)),
    visible: !hidden,
  };
}

/** The tile under a screen point, or (-1, -1) off the globe or the map. */
export function screenToTile(
  view: GlobeView,
  px: number,
  py: number,
): { x: number; y: number } {
  const m = screenToMap(view, px, py);
  if (m === null || m.y < 0 || m.y >= view.mapH) return { x: -1, y: -1 };
  return { x: Math.min(m.x, view.mapW - 1e-9), y: m.y };
}

/** Far off screen: where a tile on the back of the globe "is". */
export const OFF_SCREEN = -1e5;

/**
 * Where a map point (continuous tiles, as TransformHandler's
 * worldToCanvasCoordinates takes) lands on screen; far off screen when
 * hidden. The exact inverse of screenToTile.
 */
export function tileToScreen(
  view: GlobeView,
  x: number,
  y: number,
): { x: number; y: number } {
  const p = mapToScreen(view, x, y);
  return p.visible ? { x: p.x, y: p.y } : { x: OFF_SCREEN, y: OFF_SCREEN };
}

// --- Zoom --------------------------------------------------------------------

/** The sphere's radius in tiles (its equator is the map's width). */
export function tileRadius(W: number): number {
  return W / (2 * Math.PI);
}

/**
 * The globe radius for a zoom `scale` (pixels per tile): the map's width
 * becomes the equator's circumference, so on the equator a tile is as big
 * as on the flat map at the same zoom.
 */
export function radiusForScale(scale: number, W: number): number {
  return (scale * W) / (2 * Math.PI);
}

/** The zoom at which the globe fills 90% of the viewport's height. */
export function switchScale(viewHeight: number, W: number): number {
  return (0.9 * Math.PI * viewHeight) / W;
}

/** The smallest globe, as a fraction of switchScale. */
export const MIN_FRACTION = 0.25;

// --- The map's frame ---------------------------------------------------------

/**
 * Per map row, how many tiles of impassable frame sit at the left and right
 * edges (the World map's frame where its two ends meet, at the Bering
 * Strait). Returned as [left, right] byte pairs, one pair per row; the globe
 * paints over them so the seam disappears.
 */
export function seamWidths(
  isImpassable: (x: number, y: number) => boolean,
  W: number,
  H: number,
): Uint8Array {
  const out = new Uint8Array(H * 2);
  const cap = Math.min(255, Math.floor(W / 4));
  for (let y = 0; y < H; y++) {
    let left = 0;
    while (left < cap && isImpassable(left, y)) left++;
    let right = 0;
    while (right < cap && isImpassable(W - 1 - right, y)) right++;
    out[y * 2] = left;
    out[y * 2 + 1] = right;
  }
  return out;
}

/** A row by the top or bottom edge counts as frame while this much of it is. */
const FRAME_ROW_SHARE = 0.06;

/**
 * How many rows of impassable frame run along the map's top and bottom
 * edges (mostly frame, thinning out into a fringe): by the poles the globe
 * paints over them with the map just inside.
 */
export function poleFrameRows(
  isImpassable: (x: number, y: number) => boolean,
  W: number,
  H: number,
): { top: number; bottom: number } {
  const step = Math.max(1, Math.floor(W / 256));
  const frameShare = (y: number) => {
    let n = 0;
    let all = 0;
    for (let x = 0; x < W; x += step) {
      all++;
      if (isImpassable(x, y)) n++;
    }
    return n / all;
  };
  let top = 0;
  while (top < H / 8 && frameShare(top) > FRAME_ROW_SHARE) top++;
  let bottom = 0;
  while (bottom < H / 8 && frameShare(H - 1 - bottom) > FRAME_ROW_SHARE)
    bottom++;
  return { top, bottom };
}
