import { territoryShape } from "../inventory/TerritoryShapes";

// A party member's land as a solid slab (PartyLand.ts), drawn on one 2D
// canvas: the coast extruded down into cliff walls, then the top face with
// the member's skin. The slab element (the top face's plane, which the bomb
// effects use) leans back with a CSS 3D transform; everything here is
// projected through that same matrix (perspective included), so the drawing
// sits exactly on it and swings with the drag tilt like a solid piece. Drawn
// by hand rather than with stacked 3D layers: some renderers flatten
// preserve-3d or paint perspective approximately, a canvas looks the same
// everywhere.
//
// Lit by one fixed light (upper left, in front). Walls: back faces skipped,
// the rest far to near, each shaded by where it faces (smoothed along the
// coast), in bands: the slot colour's soil under the top, rock strata
// darkening with depth, a thin neon edge at the bottom. Top face: the skin as
// the game draws it (SkinFill's bake, tiled), a terrain relief, the light's
// gradient and a bevel along the coast (light where it faces the light).
//
// Redrawn only when something changes (the drag tilt, a resize, the skin or
// the land): a few hundred quads and one textured polygon.

import { bakeSkin, plainFillColor, skinLook } from "../battlepass/SkinFill";

type Pt = [number, number];

const rings = new Map<string, Pt[][]>();

/** The coast's closed rings, in path units (cached per shape). */
export function shapeRings(id: string): Pt[][] {
  let out = rings.get(id);
  if (out !== undefined) return out;
  out = parseRings(territoryShape(id).path);
  rings.set(id, out);
  return out;
}

/**
 * Parses an outline path of straight segments (M, L, H, V, Z and their
 * relative forms; implicit repeats after M / L) into closed rings.
 */
export function parseRings(path: string): Pt[][] {
  const tokens = path.match(/[MLHVZmlhvz]|-?\d*\.?\d+(?:e-?\d+)?/g) ?? [];
  const out: Pt[][] = [];
  let ring: Pt[] = [];
  let cmd = "M";
  let x = 0;
  let y = 0;
  let i = 0;
  const num = () => Number(tokens[i++]);
  const close = () => {
    if (ring.length >= 3) out.push(ring);
    ring = [];
  };
  while (i < tokens.length) {
    const t = tokens[i];
    if (/[A-Za-z]/.test(t)) {
      cmd = t;
      i++;
      if (cmd === "Z" || cmd === "z") {
        close();
        continue;
      }
    }
    const rel = cmd === cmd.toLowerCase();
    switch (cmd.toUpperCase()) {
      case "M": {
        close();
        const nx = num();
        const ny = num();
        x = rel ? x + nx : nx;
        y = rel ? y + ny : ny;
        ring.push([x, y]);
        // Further pairs after a moveto are linetos.
        cmd = rel ? "l" : "L";
        break;
      }
      case "L": {
        const nx = num();
        const ny = num();
        x = rel ? x + nx : nx;
        y = rel ? y + ny : ny;
        ring.push([x, y]);
        break;
      }
      case "H": {
        const nx = num();
        x = rel ? x + nx : nx;
        ring.push([x, y]);
        break;
      }
      case "V": {
        const ny = num();
        y = rel ? y + ny : ny;
        ring.push([x, y]);
        break;
      }
      default:
        i++;
    }
  }
  close();
  return out;
}

/** The light, in screen space (x right, y down, z toward the viewer). */
const LIGHT = normalize([-0.5, -0.35, 0.8]);

function normalize(v: [number, number, number]): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

interface Band {
  /** Share of the wall's depth where the band starts and ends. */
  from: number;
  to: number;
  /** Base colour [r, g, b] 0-255 before shading. */
  rgb: [number, number, number];
  /** Self-lit share (the neon edge glows whatever it faces). */
  glow: number;
}

function hexRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  const n = parseInt(
    h.length === 3
      ? h
          .split("")
          .map((c) => c + c)
          .join("")
      : h,
    16,
  );
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function mix(
  a: [number, number, number],
  b: [number, number, number],
  t: number,
): [number, number, number] {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

const bandCache = new Map<string, Band[]>();

/** The wall's bands for a slot colour (cached). */
function bands(slot: string): Band[] {
  let b = bandCache.get(slot);
  if (b !== undefined) return b;
  const c = hexRgb(slot);
  const rock = mix([96, 98, 106], c, 0.16);
  const deep = mix(rock, [14, 16, 22], 0.35);
  b = [
    // The soil under the top face: the slot colour, darker.
    { from: 0, to: 0.18, rgb: mix(c, [30, 36, 46], 0.38), glow: 0.15 },
    // Rock strata, darker with depth.
    { from: 0.18, to: 0.48, rgb: rock, glow: 0 },
    { from: 0.48, to: 0.53, rgb: mix(rock, [20, 22, 28], 0.4), glow: 0 },
    { from: 0.53, to: 0.8, rgb: mix(rock, deep, 0.5), glow: 0 },
    { from: 0.8, to: 0.93, rgb: deep, glow: 0 },
    // A thin neon edge underneath.
    { from: 0.93, to: 1, rgb: mix(c, [255, 255, 255], 0.15), glow: 0.8 },
  ];
  bandCache.set(slot, b);
  return b;
}

/** Walls facing the viewer less than this (normal's z) are not drawn. */
const EDGE_ON = 0.02;

/** Edges either side averaged into each wall's light. */
const SMOOTH = 3;

export interface SlabView {
  /** The slab's CSS transform (without its origin) and origin, box px. */
  matrix: DOMMatrixReadOnly;
  originX: number;
  originY: number;
  /** The slab box's size, and its top-left in canvas CSS px. */
  boxW: number;
  boxH: number;
  boxX: number;
  boxY: number;
  /** Wall height, CSS px down the slab's depth axis. */
  depth: number;
}

/** What the top face wears. */
export interface SlabTop {
  /** The slot colour (the player colour the skin is drawn for). */
  color: string;
  /** Bare skin id, or null for the plain colour. */
  skin: string | null;
  /** The skin's baked texture period once loaded (`bakeSlabSkin`). */
  baked: HTMLCanvasElement | null;
  /** CSS px per texture period. */
  period: number;
}

/** The texture `drawSlab` tiles for a skin (null: plain, or not loadable). */
export function bakeSlabSkin(
  skin: string | null,
  color: string,
  periodPx: number,
): Promise<HTMLCanvasElement | null> {
  if (skin === null || skinLook(skin) === "plain") {
    return Promise.resolve(null);
  }
  return bakeSkin(skin, color, periodPx <= 560 ? 512 : 1024);
}

/**
 * Draws land `shapeId` (fitted like `background-size: contain`, centred in
 * the slab box) as a solid slab onto `ctx` (already scaled to CSS px).
 */
export function drawSlab(
  ctx: CanvasRenderingContext2D,
  shapeId: string,
  v: SlabView,
  top: SlabTop,
): void {
  const shape = territoryShape(shapeId);
  const s = Math.min(v.boxW / shape.w, v.boxH / shape.h);
  const ox = (v.boxW - shape.w * s) / 2;
  const oy = (v.boxH - shape.h * s) / 2;
  const m = v.matrix;
  const slot = top.color;
  const project = (px: number, py: number, pz: number): Pt => {
    const x = px - v.originX;
    const y = py - v.originY;
    const X = m.m11 * x + m.m21 * y + m.m31 * pz + m.m41;
    const Y = m.m12 * x + m.m22 * y + m.m32 * pz + m.m42;
    const W = m.m14 * x + m.m24 * y + m.m34 * pz + m.m44;
    const w = W > 0.05 ? W : 0.05;
    return [X / w + v.originX + v.boxX, Y / w + v.originY + v.boxY];
  };
  const depthOf = (px: number, py: number, pz: number): number => {
    const x = px - v.originX;
    const y = py - v.originY;
    return m.m13 * x + m.m23 * y + m.m33 * pz + m.m43;
  };
  const bs = bands(slot);
  interface Face {
    z: number;
    pts: Pt[][];
    shade: number;
  }
  const faces: Face[] = [];
  for (const ring of shapeRings(shapeId)) {
    const ringFaces: (Face & { len: number })[] = [];
    const lights: number[] = [];
    // Ring orientation (shoelace; y down): outward normals follow from it.
    let area = 0;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      area += a[0] * b[1] - b[0] * a[1];
    }
    const sign = area > 0 ? 1 : -1;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      const ax = ox + a[0] * s;
      const ay = oy + a[1] * s;
      const bx = ox + b[0] * s;
      const by = oy + b[1] * s;
      const ex = bx - ax;
      const ey = by - ay;
      const len = Math.hypot(ex, ey);
      if (len < 0.01) {
        lights.push(0);
        ringFaces.push({ z: 0, pts: [], shade: -1, len: 0 });
        continue;
      }
      // Outward normal in the slab plane, then into screen space.
      const nx = (sign * ey) / len;
      const ny = (-sign * ex) / len;
      const sx = m.m11 * nx + m.m21 * ny;
      const sy = m.m12 * nx + m.m22 * ny;
      const sz = m.m13 * nx + m.m23 * ny;
      const nl = Math.hypot(sx, sy, sz) || 1;
      const lambert = Math.max(
        0,
        (sx * LIGHT[0] + sy * LIGHT[1] + sz * LIGHT[2]) / nl,
      );
      lights.push(lambert);
      // Facing away from the viewer: hidden behind the solid.
      if (sz / nl < EDGE_ON) {
        ringFaces.push({ z: 0, pts: [], shade: -1, len });
        continue;
      }
      const mx = (ax + bx) / 2;
      const my = (ay + by) / 2;
      const pts = bs.map((band) => [
        project(ax, ay, -band.from * v.depth),
        project(bx, by, -band.from * v.depth),
        project(bx, by, -band.to * v.depth),
        project(ax, ay, -band.to * v.depth),
      ]);
      ringFaces.push({ z: depthOf(mx, my, -v.depth / 2), pts, shade: 0, len });
    }
    // Smooth the light along the coast (the outline is a polygon of many
    // short edges; flat shading each one reads as stripes).
    const n = lights.length;
    for (let i = 0; i < n; i++) {
      const f = ringFaces[i];
      if (f.shade < 0) continue;
      let sum = 0;
      let wsum = 0;
      for (let k = -SMOOTH; k <= SMOOTH; k++) {
        const j = (i + k + n) % n;
        const w = ringFaces[j].len * (SMOOTH + 1 - Math.abs(k));
        sum += lights[j] * w;
        wsum += w;
      }
      f.shade = 0.28 + 0.9 * (wsum > 0 ? sum / wsum : lights[i]);
      faces.push(f);
    }
  }
  // Far to near (z toward the viewer).
  faces.sort((p, q) => p.z - q.z);
  ctx.lineJoin = "round";
  ctx.lineWidth = 0.6;
  for (const f of faces) {
    for (let k = 0; k < bs.length; k++) {
      const band = bs[k];
      const lit = band.glow + (1 - band.glow) * f.shade;
      const r = Math.min(255, Math.round(band.rgb[0] * lit));
      const g = Math.min(255, Math.round(band.rgb[1] * lit));
      const b = Math.min(255, Math.round(band.rgb[2] * lit));
      const col = `rgb(${r},${g},${b})`;
      const q = f.pts[k];
      ctx.beginPath();
      ctx.moveTo(q[0][0], q[0][1]);
      ctx.lineTo(q[1][0], q[1][1]);
      ctx.lineTo(q[2][0], q[2][1]);
      ctx.lineTo(q[3][0], q[3][1]);
      ctx.closePath();
      ctx.fillStyle = col;
      ctx.strokeStyle = col;
      ctx.fill();
      // Covers the hairline seams between neighbouring quads.
      ctx.stroke();
    }
  }

  // ---- The top face ----
  const coast = new Path2D();
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const ring of shapeRings(shapeId)) {
    ring.forEach((p, i) => {
      const [x, y] = project(ox + p[0] * s, oy + p[1] * s, 0);
      if (i === 0) coast.moveTo(x, y);
      else coast.lineTo(x, y);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    });
    coast.closePath();
  }
  ctx.save();
  ctx.clip(coast);
  // The plane's affine fit around its centre (slab px -> canvas px), for the
  // textures: close enough to the perspective over a piece this size.
  const cx = v.boxW / 2;
  const cy = v.boxH / 2;
  const L = Math.max(1, Math.min(v.boxW, v.boxH) / 4);
  const p0 = project(cx, cy, 0);
  const p1 = project(cx + L, cy, 0);
  const p2 = project(cx, cy + L, 0);
  const a = (p1[0] - p0[0]) / L;
  const b = (p1[1] - p0[1]) / L;
  const c = (p2[0] - p0[0]) / L;
  const d = (p2[1] - p0[1]) / L;
  ctx.save();
  ctx.transform(a, b, c, d, p0[0] - a * cx - c * cy, p0[1] - b * cx - d * cy);
  ctx.fillStyle = plainFillColor(top.color);
  ctx.fillRect(-v.boxW, -v.boxH, v.boxW * 3, v.boxH * 3);
  if (top.baked !== null) {
    const pattern = ctx.createPattern(top.baked, "repeat");
    if (pattern !== null) {
      const k = top.period / top.baked.width;
      pattern.setTransform(new DOMMatrix([k, 0, 0, k, 0, 0]));
      ctx.fillStyle = pattern;
      ctx.fillRect(-v.boxW, -v.boxH, v.boxW * 3, v.boxH * 3);
    }
  }
  const relief = reliefPattern(ctx);
  if (relief !== null) {
    const k = Math.max(v.boxW, v.boxH) / 2 / RELIEF_SIZE;
    relief.setTransform(new DOMMatrix([k, 0, 0, k, 0, 0]));
    ctx.globalCompositeOperation = "overlay";
    ctx.globalAlpha = 0.65;
    ctx.fillStyle = relief;
    ctx.fillRect(-v.boxW, -v.boxH, v.boxW * 3, v.boxH * 3);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  }
  ctx.restore();
  // The light across the face: a touch brighter upper left, darker lower
  // right.
  const g = ctx.createLinearGradient(minX, minY, maxX, maxY);
  g.addColorStop(0, "rgba(255,255,255,0.10)");
  g.addColorStop(0.4, "rgba(255,255,255,0)");
  g.addColorStop(0.55, "rgba(0,4,20,0)");
  g.addColorStop(1, "rgba(0,4,20,0.32)");
  ctx.fillStyle = g;
  ctx.fillRect(minX, minY, maxX - minX, maxY - minY);
  // The bevel: a wide stroke along the coast, its inner half (clipped).
  const bevel = ctx.createLinearGradient(minX, minY, maxX, maxY);
  bevel.addColorStop(0, "rgba(255,255,255,0.75)");
  bevel.addColorStop(0.45, "rgba(255,255,255,0.12)");
  bevel.addColorStop(0.6, "rgba(0,0,0,0.1)");
  bevel.addColorStop(1, "rgba(0,0,0,0.45)");
  ctx.lineJoin = "round";
  ctx.lineWidth = Math.max(2, (maxX - minX + (maxY - minY)) * 0.012);
  ctx.strokeStyle = bevel;
  ctx.stroke(coast);
  ctx.restore();
  // The coastline itself, thin and bright.
  const [r, gg, bb] = mix(hexRgb(slot), [255, 255, 255], 0.6);
  ctx.lineWidth = 1;
  ctx.strokeStyle = `rgba(${Math.round(r)},${Math.round(gg)},${Math.round(bb)},0.55)`;
  ctx.stroke(coast);
}

// ---- Terrain relief ----------------------------------------------------------

const RELIEF_SIZE = 128;
let reliefCanvas: HTMLCanvasElement | null | undefined;

/**
 * A tileable grey relief: value noise in a few octaves, lit from the upper
 * left (mid grey on the flat, so `overlay` leaves the skin's colour).
 * Generated once.
 */
function reliefPattern(ctx: CanvasRenderingContext2D): CanvasPattern | null {
  if (reliefCanvas === undefined) {
    reliefCanvas = null;
    try {
      const n = RELIEF_SIZE;
      const hgt = new Float32Array(n * n);
      const octaves: [number, number][] = [
        [4, 0.55],
        [8, 0.28],
        [16, 0.12],
        [32, 0.05],
      ];
      for (const [cells, amp] of octaves) {
        const grid = new Float32Array(cells * cells);
        for (let i = 0; i < grid.length; i++) {
          // A fixed hash, so the relief is the same every load.
          const h = Math.sin(i * 127.1 + cells * 311.7) * 43758.5453;
          grid[i] = h - Math.floor(h);
        }
        const step = n / cells;
        for (let y = 0; y < n; y++) {
          for (let x = 0; x < n; x++) {
            const gx = x / step;
            const gy = y / step;
            const x0 = Math.floor(gx);
            const y0 = Math.floor(gy);
            const tx = gx - x0;
            const ty = gy - y0;
            const sx = tx * tx * (3 - 2 * tx);
            const sy = ty * ty * (3 - 2 * ty);
            const at = (i: number, j: number) =>
              grid[((j + cells) % cells) * cells + ((i + cells) % cells)];
            const top = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * sx;
            const bot =
              at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * sx;
            hgt[y * n + x] += (top + (bot - top) * sy) * amp;
          }
        }
      }
      const c = document.createElement("canvas");
      c.width = c.height = n;
      const cx = c.getContext("2d");
      if (cx !== null) {
        const img = cx.createImageData(n, n);
        for (let y = 0; y < n; y++) {
          for (let x = 0; x < n; x++) {
            const h = (i: number, j: number) =>
              hgt[((j + n) % n) * n + ((i + n) % n)];
            // Slope towards the light (upper left) brightens.
            const dx = h(x + 1, y) - h(x - 1, y);
            const dy = h(x, y + 1) - h(x, y - 1);
            const v = Math.max(0, Math.min(255, 128 + (dx + dy) * 900));
            const o = (y * n + x) * 4;
            img.data[o] = img.data[o + 1] = img.data[o + 2] = v;
            img.data[o + 3] = 255;
          }
        }
        cx.putImageData(img, 0, 0);
        reliefCanvas = c;
      }
    } catch {
      reliefCanvas = null;
    }
  }
  return reliefCanvas === null
    ? null
    : ctx.createPattern(reliefCanvas, "repeat");
}
