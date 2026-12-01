/**
 * Generates the Frontliner skin textures: resources/images/skins/test/<id>.png,
 * one per catalog skin (packages/shared/src/FrontlinerCatalog.ts).
 *
 * In game a skin is a SEAMLESS territory pattern repeated over the owner's
 * whole territory at 4 image px per map tile (territory.frag.glsl,
 * SKIN_MODE_TILED), REPEAT sampler, linear filtering + mipmaps. The shader
 * blends `mix(playerColour, skin.rgb, skin.a)` (teams: `player * skin.rgb`),
 * so the alpha channel is what keeps the player's colour readable:
 *  - every texture is semi-transparent: the plain "ground" carries a small
 *    alpha (never 0, so the canvas upload keeps its RGB and mipmaps get no dark
 *    fringes) and the pattern carries the tier's alpha;
 *  - commons are one faint ink (the plainest, least exciting looks), rares add
 *    their own colours, the epic and the legendary cover the most.
 *
 * Each design is drawn once as a P x P tile (P divides 1024) whose shapes are
 * periodic in P, then repeated to 1024x1024 (one SkinAtlasArray layer = 256
 * map tiles per repeat), so the image has no seam by construction. Geometry
 * sits on the 4 px (one map tile) grid; edges get 1 px of analytic
 * anti-aliasing, and only the glows on Neon Chevrons, Circuitry, Molten Core
 * and Sovereign Aurum are blurred (wrapped). No noise or grain anywhere.
 *
 * Pure Node (zlib PNG encoder), no browser. Run after changing a design:
 *   npx tsx scripts/genTestSkinTextures.ts             # all skins
 *   npx tsx scripts/genTestSkinTextures.ts plasma_rift # one skin
 *   npx tsx scripts/genTestSkinTextures.ts --check     # verify the files only
 * Every run ends with the seam/size check over the files it wrote (or all
 * files with --check) and exits non-zero if one fails.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync, inflateSync } from "node:zlib";
import {
  TEST_SKIN_IDS,
  type TestSkinId,
} from "../packages/shared/src/TestSkins";

const SIZE = 1024;

// --- colour + maths helpers ----------------------------------------------------

type RGB = [number, number, number];
/** Straight (not premultiplied) colour + alpha, all 0..1. */
type RGBA = [number, number, number, number];

function hex(c: string): RGB {
  const n = parseInt(c.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
const rgba = (c: string, a: number): RGBA => [...hex(c), a];
const clamp = (v: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
function mixc(a: RGB, b: RGB, t: number): RGB {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}
/** Piecewise-linear colour ramp over evenly spaced stops, t in 0..1. */
function ramp(stops: RGB[], t: number): RGB {
  const x = clamp(t) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  return mixc(stops[i], stops[i + 1], x - i);
}
const mod = (a: number, n: number) => ((a % n) + n) % n;
/** Wrap a delta into [-P/2, P/2). */
const wrapD = (d: number, P: number) => mod(d + P / 2, P) - P / 2;
/** 1 px anti-aliased coverage of a signed distance (negative = inside). */
const cover = (sdf: number) => clamp(0.5 - sdf);

/** Deterministic PRNG so regenerating gives identical files. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** Stable hash of integer coordinates to [0, 1). */
function hash2(i: number, j: number, seed: number): number {
  let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ seed;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// --- tile buffers (premultiplied float RGBA) --------------------------------------

class Tile {
  readonly px: Float32Array;
  constructor(readonly P: number) {
    this.px = new Float32Array(P * P * 4);
  }

  /** Fills every pixel with one colour. */
  fill(c: RGBA): this {
    for (let i = 0; i < this.P * this.P; i++) this.put(i, c, 1);
    return this;
  }

  /** Composites `c` over pixel i with extra coverage k. */
  private put(i: number, c: RGBA, k: number) {
    const a = c[3] * k;
    if (a <= 0) return;
    const o = i * 4;
    const p = this.px;
    const inv = 1 - a;
    p[o] = c[0] * a + p[o] * inv;
    p[o + 1] = c[1] * a + p[o + 1] * inv;
    p[o + 2] = c[2] * a + p[o + 2] * inv;
    p[o + 3] = a + p[o + 3] * inv;
  }

  /**
   * Paints `f(x, y)` (straight colour, or null) over the tile. `ss` x `ss`
   * samples per pixel, averaged; ss = 1 samples the pixel centre (use it when
   * `f` already anti-aliases through `cover`).
   */
  paint(f: (x: number, y: number) => RGBA | null, ss = 1): this {
    const P = this.P;
    const n = ss * ss;
    for (let y = 0; y < P; y++) {
      for (let x = 0; x < P; x++) {
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 0;
        for (let sy = 0; sy < ss; sy++) {
          for (let sx = 0; sx < ss; sx++) {
            const c = f(x + (sx + 0.5) / ss, y + (sy + 0.5) / ss);
            if (!c || c[3] <= 0) continue;
            r += c[0] * c[3];
            g += c[1] * c[3];
            b += c[2] * c[3];
            a += c[3];
          }
        }
        if (a <= 0) continue;
        a /= n;
        this.put(y * P + x, [r / n / a, g / n / a, b / n / a, a], 1);
      }
    }
    return this;
  }

  /** Composites another tile (premultiplied) over this one. */
  over(src: Tile, alpha = 1): this {
    const p = this.px;
    const s = src.px;
    for (let i = 0; i < p.length; i += 4) {
      const a = s[i + 3] * alpha;
      const inv = 1 - a;
      p[i] = s[i] * alpha + p[i] * inv;
      p[i + 1] = s[i + 1] * alpha + p[i + 1] * inv;
      p[i + 2] = s[i + 2] * alpha + p[i + 2] * inv;
      p[i + 3] = a + p[i + 3] * inv;
    }
    return this;
  }

  /** Gaussian-ish blur (three wrapped box passes), for glows. */
  blur(sigma: number): Tile {
    const P = this.P;
    const out = new Tile(P);
    out.px.set(this.px);
    const r = Math.max(
      1,
      Math.round(Math.sqrt((12 * sigma * sigma) / 3 + 1) / 2),
    );
    const tmp = new Float32Array(this.px.length);
    for (let pass = 0; pass < 3; pass++) {
      for (const horizontal of [true, false]) {
        const src = out.px;
        for (let y = 0; y < P; y++) {
          for (let x = 0; x < P; x++) {
            for (let c = 0; c < 4; c++) {
              let sum = 0;
              for (let k = -r; k <= r; k++) {
                const xx = horizontal ? mod(x + k, P) : x;
                const yy = horizontal ? y : mod(y + k, P);
                sum += src[(yy * P + xx) * 4 + c];
              }
              tmp[(y * P + x) * 4 + c] = sum / (2 * r + 1);
            }
          }
        }
        out.px.set(tmp);
      }
    }
    return out;
  }
}

/** Distance from p to segment ab (all in the same frame). */
function segDist(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const t = clamp(((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy));
  return Math.hypot(px - ax - dx * t, py - ay - dy * t);
}

/** Distance to the nearest point of a periodic grid of points (pitch P). */
function wrappedDist(x: number, y: number, cx: number, cy: number, P: number) {
  return Math.hypot(wrapD(x - cx, P), wrapD(y - cy, P));
}

interface VoronoiHit {
  /** Index of the nearest seed. */
  i: number;
  /** Offset from that seed's (wrapped) position to the point. */
  dx: number;
  dy: number;
  d1: number;
  /** Distance to the nearest cell edge (bisector). */
  edge: number;
  /** Distance difference to the third-nearest seed (small near junctions). */
  junction: number;
}

/** Voronoi on a torus of size P, exact edge distance. */
function voronoi(
  seeds: readonly [number, number][],
  P: number,
  x: number,
  y: number,
): VoronoiHit {
  let best = -1;
  let bdx = 0;
  let bdy = 0;
  const ds: number[] = [];
  for (let i = 0; i < seeds.length; i++) {
    const dx = wrapD(x - seeds[i][0], P);
    const dy = wrapD(y - seeds[i][1], P);
    const d = Math.hypot(dx, dy);
    ds.push(d);
    if (best < 0 || d < ds[best]) {
      best = i;
      bdx = dx;
      bdy = dy;
    }
  }
  // Edge distance: the nearest bisector between the winner and any other
  // seed (in the winner's frame, so wrapping is handled by the deltas).
  let edge = Infinity;
  for (let i = 0; i < seeds.length; i++) {
    if (i === best) continue;
    // Other seed relative to the winner, wrapped.
    const ox = wrapD(seeds[i][0] - seeds[best][0], P);
    const oy = wrapD(seeds[i][1] - seeds[best][1], P);
    const len = Math.hypot(ox, oy);
    if (len === 0) continue;
    const e = (len / 2 - (bdx * ox + bdy * oy) / len) as number;
    if (e < edge) edge = e;
  }
  const sorted = [...ds].sort((a, b) => a - b);
  return {
    i: best,
    dx: bdx,
    dy: bdy,
    d1: sorted[0],
    edge,
    junction: sorted[2] - sorted[0],
  };
}

/** Roughly even random points on a torus (dart throwing). */
function torusSeeds(
  P: number,
  n: number,
  minDist: number,
  rand: () => number,
): [number, number][] {
  const out: [number, number][] = [];
  let tries = 0;
  while (out.length < n && tries++ < 20000) {
    const x = rand() * P;
    const y = rand() * P;
    if (out.every(([sx, sy]) => wrappedDist(x, y, sx, sy, P) >= minDist))
      out.push([x, y]);
  }
  return out;
}

// --- designs -----------------------------------------------------------------------

interface Design {
  /** Repeat period in px (divides 1024). */
  P: number;
  draw: (t: Tile) => void;
}

// COMMON: one ink, one simple shape, faint. Deliberately the plainest skins.

/** Pinstripe: 1-tile vertical lines every 8 tiles. */
const pinstripe: Design = {
  P: 32,
  draw: (t) => {
    const ink = "#14170f";
    t.fill(rgba(ink, 0.06));
    t.paint((x) => (x < 4 ? rgba(ink, 0.34) : null), 4);
  },
};

/** Plain Grid: 1-tile lines both ways every 8 tiles. */
const plainGrid: Design = {
  P: 32,
  draw: (t) => {
    const ink = "#f4f6f8";
    t.fill(rgba(ink, 0.05));
    t.paint((x, y) => (x < 4 || y < 4 ? rgba(ink, 0.28) : null), 4);
  },
};

/** Polka Dots: small dots, alternate rows offset. */
const polkaDots: Design = {
  P: 32,
  draw: (t) => {
    const ink = "#f4f2ea";
    t.fill(rgba(ink, 0.05));
    t.paint((x, y) => {
      const d = Math.min(
        wrappedDist(x, y, 8, 8, 32),
        wrappedDist(x, y, 24, 24, 32),
      );
      const c = cover(d - 5);
      return c > 0 ? rgba(ink, 0.32 * c) : null;
    });
  },
};

/** Checker: 8-tile squares, every other one slightly darker. */
const checker: Design = {
  P: 64,
  draw: (t) => {
    const ink = "#0c0f14";
    t.fill(rgba(ink, 0.06));
    t.paint((x, y) => (x < 32 !== y < 32 ? rgba(ink, 0.24) : null), 4);
  },
};

/** Diagonal Hatch: 45 degree lines. */
const diagonalHatch: Design = {
  P: 32,
  draw: (t) => {
    const ink = "#15120c";
    t.fill(rgba(ink, 0.06));
    t.paint((x, y) => {
      // Perpendicular distance to the nearest line x + y = 32k.
      const d = (Math.abs(wrapD(x + y, 32)) / Math.SQRT2) as number;
      const c = cover(d - 2);
      return c > 0 ? rgba(ink, 0.34 * c) : null;
    });
  },
};

/** Scanlines: 1-tile horizontal lines every 4 tiles. */
const scanlines: Design = {
  P: 16,
  draw: (t) => {
    const ink = "#0a0d0a";
    t.fill(rgba(ink, 0.06));
    t.paint((_x, y) => (y < 4 ? rgba(ink, 0.26) : null), 4);
  },
};

/** Hazard Bands: wide muted diagonal bands, 50/50. */
const hazardBands: Design = {
  P: 64,
  draw: (t) => {
    const ink = "#101010";
    t.fill(rgba(ink, 0.06));
    t.paint((x, y) => {
      const u = mod(x - y, 64);
      // Distance into the dark band [0, 32), measured along x - y.
      const d = (Math.min(u, 64 - u, Math.abs(u - 32)) / Math.SQRT2) as number;
      const inside = u < 32;
      const c = inside ? clamp(0.5 + d) : clamp(0.5 - d);
      return c > 0 ? rgba(ink, 0.22 * c) : null;
    });
  },
};

/** Brickwork: running-bond bricks with light mortar lines. */
const brickwork: Design = {
  P: 64,
  draw: (t) => {
    const ink = "#f2efe8";
    t.fill(rgba(ink, 0.05));
    t.paint((x, y) => {
      const row = y < 32 ? 0 : 1;
      const xv = row === 0 ? x : mod(x + 32, 64);
      const mortar = y % 32 < 4 || xv < 4;
      return mortar ? rgba(ink, 0.3) : null;
    }, 4);
  },
};

/** Rings: two thin concentric rings per cell. */
const rings: Design = {
  P: 64,
  draw: (t) => {
    const ink = "#f6f8fa";
    t.fill(rgba(ink, 0.05));
    t.paint((x, y) => {
      const d = wrappedDist(x, y, 32, 32, 64);
      const ring = Math.min(Math.abs(d - 8), Math.abs(d - 22)) - 2;
      const c = cover(ring);
      return c > 0 ? rgba(ink, 0.27 * c) : null;
    });
  },
};

// RARE: own colours, layered shapes, more coverage.

/** Hex Camo: three-tone violet hex cells with neon-edged highlights. */
const hexCamo: Design = {
  P: 256,
  draw: (t) => {
    // Cell centres: 32 px columns, 32 px rows, odd rows shifted 16 px.
    const centres: [number, number][] = [];
    for (let j = 0; j < 8; j++)
      for (let i = 0; i < 8; i++)
        centres.push([i * 32 + (j % 2) * 16 + 16, j * 32 + 16]);
    const rand = rng(0x4e7);
    const tone = centres.map(() => {
      const r = rand();
      return r < 0.34 ? 0 : r < 0.7 ? 1 : 2;
    });
    const glow = centres.map(() => rand() < 0.16);
    const toneA: RGBA = rgba("#1e1733", 0.7);
    const toneB: RGBA = rgba("#5a44a6", 0.62);
    t.fill(rgba("#16121f", 0.16));
    t.paint((x, y) => {
      const v = voronoi(centres, 256, x, y);
      const k = v.i;
      // Gap line between cells (2 px), then the cell fill.
      const gap = cover(v.edge - 1);
      let c: RGBA | null = tone[k] === 1 ? toneA : tone[k] === 2 ? toneB : null;
      if (glow[k]) {
        const rim = cover(Math.abs(v.edge - 3.5) - 1.25);
        const fillc: RGBA = c ?? rgba("#2a2240", 0.5);
        const mixed = mixc([fillc[0], fillc[1], fillc[2]], hex("#c49bff"), rim);
        c = [...mixed, lerp(fillc[3], 0.9, rim)];
      }
      if (gap > 0) {
        const g: RGBA = rgba("#0b0912", 0.62);
        if (!c) return [g[0], g[1], g[2], g[3] * gap];
        return [
          lerp(c[0], g[0], gap),
          lerp(c[1], g[1], gap),
          lerp(c[2], g[2], gap),
          lerp(c[3], g[3], gap),
        ];
      }
      return c;
    });
  },
};

/** Neon Chevrons: stacked glowing chevrons in a magenta-violet-cyan sweep. */
const neonChevrons: Design = {
  P: 256,
  draw: (t) => {
    const P = 256;
    t.fill(rgba("#140a22", 0.18));
    const sweep = [
      hex("#ff3fd2"),
      hex("#8a5cff"),
      hex("#36e6ff"),
      hex("#8a5cff"),
      hex("#ff3fd2"),
    ];
    // Distance to the chevron centre lines y = 32k + |x mod 64 - 32| (as a
    // vertical distance, corrected for the 45 degree slope).
    const dist = (x: number, y: number) => {
      const u = Math.abs(mod(x, 64) - 32);
      return (Math.abs(wrapD(y - u, 32)) / Math.SQRT2) as number;
    };
    const band = new Tile(P).paint((x, y) => {
      const d = dist(x, y);
      const c = cover(d - 4.5);
      if (c <= 0) return null;
      const col = ramp(sweep, mod(x + y, P) / P);
      return [...col, 0.8 * c];
    });
    t.over(band.blur(3), 0.55);
    t.over(band);
    t.paint((x, y) => {
      const c = cover(dist(x, y) - 1);
      return c > 0 ? rgba("#ffe8fb", 0.9 * c) : null;
    });
  },
};

/** Carbon Weave: 2x2 twill carbon fibre with a gold thread every 32 tiles. */
const carbonWeave: Design = {
  P: 128,
  draw: (t) => {
    t.fill(rgba("#0a0a0d", 0.2));
    const dark = hex("#0d0d11");
    const sheen = hex("#5a5c68");
    t.paint((x, y) => {
      const ci = Math.floor(x / 8);
      const cj = Math.floor(y / 8);
      const horizontal = mod(ci + cj, 4) < 2;
      // Position across the yarn, 0..1, and along it.
      const across = horizontal ? (y % 8) / 8 : (x % 8) / 8;
      const profile = Math.sin(Math.PI * across) ** 0.6; // round tow
      // Horizontal tows catch the light, vertical ones sit in shadow: that
      // contrast is what draws the twill's diagonal steps.
      const col = mixc(dark, sheen, profile * (horizontal ? 0.95 : 0.35));
      return [...col, 0.52 + 0.1 * profile];
    }, 2);
    // Gold thread, both ways, every 128 px.
    t.paint((x, y) => {
      const d = Math.min(
        Math.abs(wrapD(x - 64, 128)),
        Math.abs(wrapD(y - 64, 128)),
      );
      const c = cover(d - 2);
      if (c <= 0) return null;
      const col = mixc(hex("#9c7424"), hex("#f2d38a"), clamp(1 - d / 2));
      return [...col, 0.85 * c];
    });
  },
};

/** Circuitry: teal PCB traces with pads and a soft glow. */
const circuitry: Design = {
  P: 256,
  draw: (t) => {
    const P = 256;
    const N = 16; // nodes per side, 16 px apart
    const rand = rng(0xc1c);
    const used = new Set<number>();
    const key = (i: number, j: number) => mod(j, N) * N + mod(i, N);
    const dirs: [number, number][] = [
      [1, 0],
      [1, 1],
      [0, 1],
      [-1, 1],
      [-1, 0],
      [-1, -1],
      [0, -1],
      [1, -1],
    ];
    const segs: [number, number, number, number][] = [];
    const pads: [number, number][] = [];
    for (let trace = 0; trace < 60 && used.size < N * N * 0.6; trace++) {
      let i = Math.floor(rand() * N);
      let j = Math.floor(rand() * N);
      if (used.has(key(i, j))) continue;
      used.add(key(i, j));
      pads.push([i, j]);
      let dir = Math.floor(rand() * 8);
      const len = 3 + Math.floor(rand() * 6);
      for (let s = 0; s < len; s++) {
        if (s > 0 && rand() < 0.35) dir = mod(dir + (rand() < 0.5 ? 1 : -1), 8);
        const [di, dj] = dirs[dir];
        const ni = i + di;
        const nj = j + dj;
        if (used.has(key(ni, nj))) break;
        used.add(key(ni, nj));
        segs.push([i, j, ni, nj]);
        i = ni;
        j = nj;
      }
      pads.push([i, j]);
    }
    const node = (v: number) => v * 16 + 8;
    const traceDist = (x: number, y: number) => {
      let d = Infinity;
      for (const [ai, aj, bi, bj] of segs) {
        const ax = node(ai);
        const ay = node(aj);
        const px = ax + wrapD(x - ax, P);
        const py = ay + wrapD(y - ay, P);
        d = Math.min(d, segDist(px, py, ax, ay, node(bi), node(bj)));
      }
      return d;
    };
    const padDist = (x: number, y: number) => {
      let d = Infinity;
      for (const [i, j] of pads)
        d = Math.min(d, wrappedDist(x, y, node(i), node(j), P));
      return d;
    };
    t.fill(rgba("#03201b", 0.2));
    const traces = new Tile(P).paint((x, y) => {
      const c = Math.max(cover(traceDist(x, y) - 2), cover(padDist(x, y) - 5));
      return c > 0 ? rgba("#36f2c8", 0.88 * c) : null;
    });
    t.over(traces.blur(3), 0.45);
    t.over(traces);
    // Pad holes and a bright trace core.
    t.paint((x, y) => {
      const pd = padDist(x, y);
      const hole = cover(pd - 2);
      if (hole > 0) return rgba("#03201b", 0.85 * hole);
      const ring = cover(Math.abs(pd - 3.5) - 1);
      if (ring > 0) return rgba("#e7fffa", 0.9 * ring);
      const core = cover(traceDist(x, y) - 0.6);
      return core > 0 ? rgba("#c8fff1", 0.7 * core) : null;
    });
  },
};

/** Digital Camo: 1-tile pixel camouflage in four greens and greys. */
const digitalCamo: Design = {
  P: 128,
  draw: (t) => {
    const P = 128;
    const rand = rng(0xd16);
    // A smooth periodic field: a few waves with integer frequencies.
    const waves = Array.from({ length: 6 }, () => ({
      fx: 1 + Math.floor(rand() * 3),
      fy: 1 + Math.floor(rand() * 3),
      sx: rand() < 0.5 ? 1 : -1,
      ph: rand() * Math.PI * 2,
      w: 0.5 + rand(),
    }));
    const field = (x: number, y: number) => {
      let v = 0;
      for (const w of waves)
        v +=
          w.w *
          Math.sin((2 * Math.PI * (w.fx * w.sx * x + w.fy * y)) / P + w.ph);
      return v;
    };
    const tones: RGBA[] = [
      rgba("#1d2418", 0.72),
      rgba("#46523a", 0.68),
      rgba("#7d8466", 0.6),
    ];
    t.fill(rgba("#1d2418", 0.12));
    // Snap to 4 px pixels; each pixel jitters a little so the edges break up.
    t.paint((x, y) => {
      const i = Math.floor(x / 4);
      const j = Math.floor(y / 4);
      const v = field(i * 4 + 2, j * 4 + 2) + (hash2(i, j, 0xd16) - 0.5) * 1.6;
      const v2 =
        field(mod(i * 4 + 2 + 48, P), mod(j * 4 + 2 + 24, P)) +
        (hash2(i, j, 0x2d16) - 0.5) * 1.6;
      if (v > 1.1) return tones[0];
      if (v2 > 1.3) return tones[2];
      if (v < -0.9) return tones[1];
      return null;
    });
  },
};

/** Tidal Waves: layered rolling waves with white foam crests. */
const tidalWaves: Design = {
  P: 128,
  draw: (t) => {
    const P = 128;
    const blues = [
      hex("#0b3d6b"),
      hex("#1565a8"),
      hex("#2a8fd6"),
      hex("#1565a8"),
    ];
    t.fill(rgba("#08263f", 0.16));
    // Four bands per period, 32 px tall, each crest a periodic wave.
    const crest = (band: number, x: number) =>
      band * 32 +
      6 * Math.sin((2 * Math.PI * x) / P + band * 1.7) +
      3 * Math.sin((4 * Math.PI * x) / P + band * 0.9);
    t.paint((x, y) => {
      // This pixel's water belongs to the nearest crest above it.
      let b = -1;
      let dy = Infinity;
      for (let k = 0; k < 4; k++) {
        const d = wrapD(y - crest(k, x), P);
        if (d >= -0.5 && d < dy) {
          dy = d;
          b = k;
        }
      }
      if (b < 0) return null;
      const depth = clamp(dy / 30);
      const col = mixc(blues[b], hex("#06213a"), depth * 0.6);
      const foam = cover(Math.abs(dy - 1.5) - 1.5);
      const c = mixc(col, hex("#eaf7ff"), foam);
      return [...c, lerp(0.62 - depth * 0.2, 0.9, foam)];
    }, 2);
  },
};

/** Zigzag: one thin zigzag line every 8 tiles. */
const zigzag: Design = {
  P: 32,
  draw: (t) => {
    const ink = "#f2f4f6";
    t.fill(rgba(ink, 0.05));
    t.paint((x, y) => {
      // Line y = 8 + |x mod 32 - 16| / 2 (rises and falls 8 px per period).
      const u = mod(x, 32);
      const yl = 8 + Math.abs(u - 16) / 2;
      const d = (Math.abs(wrapD(y - yl, 32)) * 2) / Math.sqrt(5);
      const c = cover(d - 2);
      return c > 0 ? rgba(ink, 0.3 * c) : null;
    }, 2);
  },
};

/** Tartan: crossing red, navy and gold bands woven over each other. */
const tartan: Design = {
  P: 128,
  draw: (t) => {
    t.fill(rgba("#14182a", 0.16));
    // One sett: [start, width, colour, alpha], same bands both ways.
    const bands: [number, number, string, number][] = [
      [0, 32, "#9e1b2a", 0.5],
      [40, 8, "#0f1b3d", 0.6],
      [56, 4, "#e2b33c", 0.8],
      [64, 32, "#0f1b3d", 0.5],
      [104, 8, "#9e1b2a", 0.6],
      [120, 4, "#f2efe6", 0.7],
    ];
    const bandAt = (v: number) =>
      bands.find(([s, w]) => v >= s && v < s + w) ?? null;
    t.paint((x, y) => {
      const bx = bandAt(x);
      const by = bandAt(y);
      // Twill: on alternating diagonals the vertical thread is on top.
      const vTop = mod(Math.floor(x / 4) + Math.floor(y / 4), 2) === 0;
      const top = vTop ? (bx ?? by) : (by ?? bx);
      const other = top === bx ? by : bx;
      if (!top) return null;
      const c = hex(top[2]);
      if (other) {
        const m = mixc(c, hex(other[2]), 0.35);
        return [...m, Math.max(top[3], other[3]) + 0.08];
      }
      return [...c, top[3]];
    }, 1);
  },
};

/** Dragon Scales: overlapping emerald scales with gold rims. */
const dragonScales: Design = {
  P: 64,
  draw: (t) => {
    t.fill(rgba("#06180f", 0.18));
    // Scale centres: 32 px columns, rows 16 px apart, odd rows shifted.
    // A pixel belongs to the lowest scale (largest cy) whose disc covers it.
    const R = 16;
    t.paint((x, y) => {
      let best: { cy: number; d: number } | null = null;
      for (let row = -1; row <= 4; row++) {
        const cy = row * 16;
        const off = mod(row, 2) * 16;
        for (let col = -1; col <= 2; col++) {
          const cx = col * 32 + off;
          const d = Math.hypot(wrapD(x - cx, 64), wrapD(y - cy, 64));
          if (
            d < R + 0.5 &&
            (best === null || wrapD(cy - y, 64) < wrapD(best.cy - y, 64))
          )
            best = { cy, d };
        }
      }
      if (!best) return null;
      const depth = clamp(best.d / R);
      const body = mixc(hex("#2fae6a"), hex("#0b3d24"), depth);
      const rim = cover(Math.abs(best.d - (R - 1.5)) - 1);
      const c = mixc(body, hex("#e8c35a"), rim);
      return [...c, lerp(0.58, 0.9, rim)];
    }, 2);
  },
};

/** Argyle: diamonds in two tones crossed by thin gold over-check lines. */
const argyle: Design = {
  P: 64,
  draw: (t) => {
    t.fill(rgba("#1a1030", 0.16));
    t.paint((x, y) => {
      // Diamonds centred on (32, 32) and (0, 0) with half-diagonal 32.
      const d1 = Math.abs(wrapD(x - 32, 64)) + Math.abs(wrapD(y - 32, 64));
      const inA = d1 < 32;
      const base: RGBA = inA ? rgba("#6b3fb8", 0.58) : rgba("#2a1a52", 0.5);
      // Over-check: thin lines along both diagonals through the centres.
      const l1 = Math.abs(wrapD(x - y, 64)) / Math.SQRT2;
      const l2 = Math.abs(wrapD(x + y, 64)) / Math.SQRT2;
      const line = cover(Math.min(l1, l2) - 1);
      if (line > 0) {
        const c = mixc([base[0], base[1], base[2]], hex("#f0cf6a"), line);
        return [...c, lerp(base[3], 0.9, line)];
      }
      return base;
    }, 2);
  },
};

/** Topographic: contour lines over rolling hills, every 5th line bolder. */
const topographic: Design = {
  P: 256,
  draw: (t) => {
    const P = 256;
    const rand = rng(0x7090);
    const waves = Array.from({ length: 7 }, () => ({
      fx: Math.floor(rand() * 3) + (rand() < 0.5 ? 1 : 0),
      fy: Math.floor(rand() * 3) + 1,
      sx: rand() < 0.5 ? 1 : -1,
      ph: rand() * Math.PI * 2,
      w: 0.4 + rand(),
    }));
    const field = (x: number, y: number) => {
      let v = 0;
      for (const w of waves)
        v +=
          w.w *
          Math.sin((2 * Math.PI * (w.fx * w.sx * x + w.fy * y)) / P + w.ph);
      return v;
    };
    const STEP = 0.55;
    t.fill(rgba("#0f1d17", 0.16));
    t.paint((x, y) => {
      const v = field(x, y);
      const gx = field(x + 0.5, y) - field(x - 0.5, y) || 1e-6;
      const gy = field(x, y + 0.5) - field(x, y - 0.5) || 1e-6;
      const g = Math.hypot(gx, gy);
      const k = Math.round(v / STEP);
      const d = Math.abs(v - k * STEP) / g;
      const major = mod(k, 5) === 0;
      const c = cover(d - (major ? 1.4 : 0.7));
      // Hills tinted by height: low teal, high sand.
      const h = clamp((v + 3) / 6);
      const tint = mixc(hex("#1f6f63"), hex("#c9b27a"), h);
      const fillA = 0.22 + 0.18 * h;
      if (c <= 0) return [...tint, fillA];
      const line = mixc(tint, hex(major ? "#fff4d6" : "#e6efe9"), c);
      return [...line, lerp(fillA, major ? 0.92 : 0.75, c)];
    }, 2);
  },
};

// LEGENDARY (inferno_vanguard): Frontliner Pass level 100, the rare crate's
// 1% bonus roll, or the store. (It was the epic before the tier swap; the id
// is permanent.)

/** Molten Core: dark basalt plates split by glowing lava cracks. */
const moltenCore: Design = {
  P: 256,
  draw: (t) => {
    const P = 256;
    const rand = rng(0x1a7a);
    const seeds = torusSeeds(P, 34, 30, rand);
    const width = seeds.map(() => 2 + rand() * 1.6); // crack half-width
    const plateTint = seeds.map(() => rand());
    const fields = new Array<VoronoiHit>(P * P);
    for (let y = 0; y < P; y++)
      for (let x = 0; x < P; x++)
        fields[y * P + x] = voronoi(seeds, P, x + 0.5, y + 0.5);
    const at = (x: number, y: number) =>
      fields[Math.floor(y) * P + Math.floor(x)];

    t.fill(rgba("#1b0d08", 0.3));
    // Plates: dark rock, lit from the top left, a darker bevel at the rim.
    t.paint((x, y) => {
      const v = at(x, y);
      const r = Math.max(1, v.d1 + v.edge);
      const light = clamp(0.5 - (0.45 * (v.dx + v.dy)) / (r * Math.SQRT2));
      const rim = clamp(1 - (v.edge - 2) / 6);
      const base = mixc(
        hex("#140906"),
        hex("#3a1f16"),
        plateTint[v.i] * 0.5 + light * 0.5,
      );
      const col = mixc(base, hex("#5c2310"), rim * 0.6);
      // ~half the owner's colour shows through the rock (shader: mix(player,
      // skin, a)), so a blue player's land still reads blue, not grey.
      return [...col, 0.48 + rim * 0.12];
    });
    // Lava: a wide glow, then the core of each crack, brighter at junctions.
    const lava = new Tile(P).paint((x, y) => {
      const v = at(x, y);
      const w = Math.min(width[v.i], 3.6) + clamp(1 - v.junction / 10) * 3;
      const c = cover(v.edge - w);
      if (c <= 0) return null;
      const heat = clamp(1 - v.edge / w);
      const col = ramp(
        [hex("#ff3b10"), hex("#ff7a1a"), hex("#ffc94a"), hex("#fff3c4")],
        heat,
      );
      return [...col, c];
    });
    t.over(lava.blur(3), 0.7);
    t.over(lava);
  },
};

// EPIC (sovereign_aurum): ranked level 100, the common crate's 1% bonus
// roll, or the store. (It was the legendary before the tier swap.)

/** Signed distance to an ellipse (approximate, good near the edge). */
function ellipse(x: number, y: number, rx: number, ry: number): number {
  const k = Math.hypot(x / rx, y / ry);
  return ((k - 1) * Math.min(rx, ry)) as number;
}

/** Sovereign Aurum: a royal gold damask on deep wine. */
const sovereignAurum: Design = {
  P: 128,
  draw: (t) => {
    const P = 128;
    // Ogee lattice: two families of sine curves, crossing every 64 px.
    const lattice = (x: number, y: number) => {
      const k = (2 * Math.PI) / P;
      const s = 60 * Math.sin(k * x);
      const slope = Math.hypot(1, 60 * k * Math.cos(k * x));
      const d1 = Math.abs(wrapD(y - s, P)) / slope;
      const d2 = Math.abs(wrapD(y + s, P)) / slope;
      return Math.min(d1, d2) - 2;
    };
    // Medallion in a lens centred at the origin (64 wide, 128 tall), mirrored.
    const medallion = (x0: number, y0: number) => {
      const x = Math.abs(x0);
      const y = y0;
      let d = Infinity;
      // Central jewel: a ring around a dot.
      d = Math.min(d, Math.abs(ellipse(x, y, 7, 11)) - 1.6);
      d = Math.min(d, ellipse(x, y, 2.6, 4));
      // Fleur on top: three lobes over a stem.
      d = Math.min(d, ellipse(x, y + 30, 3.4, 7));
      d = Math.min(d, ellipse(x - 6.5, y + 25, 3, 5.2));
      d = Math.min(d, segDist(x, y, 0, -22, 0, -13) - 1.4);
      // Teardrop below.
      d = Math.min(d, ellipse(x, y - 26, 4.5, 6.5));
      d = Math.min(d, segDist(x, y, 0, 13, 0, 32) - 1.2);
      // Side scrolls: open rings with a dot inside.
      const sx = x - 16;
      const sy = y + 2;
      const ang = Math.atan2(sy, sx);
      const open = ang > 0.4 && ang < 1.9 ? 3 : 0;
      d = Math.min(d, Math.abs(Math.hypot(sx, sy) - 6) - 1.4 + open);
      d = Math.min(d, Math.hypot(sx, sy) - 2);
      // Leaves sweeping up and down from the jewel.
      const leaf = (cx: number, cy: number, rot: number) => {
        const c = Math.cos(rot);
        const s = Math.sin(rot);
        const lx = (x - cx) * c - (y - cy) * s;
        const ly = (x - cx) * s + (y - cy) * c;
        return ellipse(lx, ly, 2.6, 8);
      };
      d = Math.min(d, leaf(11, -15, 0.75), leaf(11, 18, -0.75));
      // Dots at the lens tips.
      d = Math.min(d, Math.hypot(x, y + 44) - 2.2, Math.hypot(x, y - 44) - 2.2);
      return d;
    };
    // Lens centres: (32 + 64i, 128j) and (64i, 64 + 128j).
    const pattern = (x: number, y: number) => {
      const ax = wrapD(x - 32, 64);
      const ay = wrapD(y, P);
      const bx = wrapD(x, 64);
      const by = wrapD(y - 64, P);
      const inA =
        (ax / 32) ** 2 + (ay / 64) ** 2 < (bx / 32) ** 2 + (by / 64) ** 2;
      return Math.min(
        lattice(x, y),
        inA ? medallion(ax, ay) : medallion(bx, by),
      );
    };
    const gold = [
      hex("#7a4a06"),
      hex("#c9870f"),
      hex("#ffd34d"),
      hex("#fff4c2"),
    ];
    const shade = (x: number, y: number): RGBA | null => {
      const d = pattern(x, y);
      const c = cover(d);
      if (c <= 0) return null;
      // Emboss: light from the top left on the shape's gradient.
      const gx = pattern(x + 0.5, y) - pattern(x - 0.5, y);
      const gy = pattern(x, y + 0.5) - pattern(x, y - 0.5);
      const lit = clamp(0.5 - 0.5 * (gx * 0.7 + gy * 0.7) * clamp(1 + d / 2.5));
      const depth = clamp(-d / 2.5);
      const col = ramp(gold, lerp(lit, 0.78, depth * 0.35));
      return [...col, c];
    };
    t.fill(rgba("#1c0710", 0.46));
    // A faint darker lens inside each cell, tone on tone.
    t.paint((x, y) => {
      const l = lattice(x, y);
      const c = cover(5 - l) * clamp((l - 5) / 4);
      return c > 0 ? rgba("#3c0d1e", 0.4 * c) : null;
    });
    const goldTile = new Tile(P).paint(shade, 2);
    t.over(goldTile.blur(2.5), 0.55);
    t.over(goldTile);
  },
};

// EXCLUSIVE: the beta tester skin, never dropped or sold.

/**
 * Beta Tester: dense neon contour lines over deep violet, shifting from
 * electric blue through purple to hot pink across the land, with a soft glow.
 * The ground is opaque so the look holds whatever the player colour.
 */
const betaTester: Design = {
  P: 1024,
  draw: (t) => {
    const P = 1024;
    const rand = rng(0xbe7a);
    // Integer frequencies (periodic in P) in every direction, so the hills
    // do not line up along one diagonal.
    const wave = (lo: number, hi: number) => {
      const r = lo + rand() * (hi - lo);
      const a = rand() * Math.PI * 2;
      let fx = Math.round(r * Math.cos(a));
      const fy = Math.round(r * Math.sin(a));
      if (fx === 0 && fy === 0) fx = lo;
      return { fx, fy, sx: 1, ph: rand() * Math.PI * 2 };
    };
    // Height: broad hills plus finer wiggles, all periodic in P.
    const hills = Array.from({ length: 9 }, () => ({
      ...wave(1.5, 4.5),
      w: 0.5 + rand() * 0.6,
    }));
    const wiggle = Array.from({ length: 8 }, () => ({
      ...wave(6, 13),
      w: 0.06 + rand() * 0.08,
    }));
    // Hue: a slow separate field picks blue / purple / pink regions.
    const hue = Array.from({ length: 3 }, () => ({ ...wave(1, 2), w: 1 }));
    const sum = (ws: typeof hills, x: number, y: number) => {
      let v = 0;
      for (const w of ws)
        v +=
          w.w *
          Math.sin((2 * Math.PI * (w.fx * w.sx * x + w.fy * y)) / P + w.ph);
      return v;
    };
    const field = (x: number, y: number) =>
      sum(hills, x, y) + sum(wiggle, x, y);
    const STEP = 0.32;
    const blue = hex("#4f6dff");
    const violet = hex("#a24dff");
    const pink = hex("#ff3fa4");
    const lineColor = (x: number, y: number): RGB => {
      const h = clamp((sum(hue, x, y) / 1.8 + 1) / 2);
      return h < 0.5
        ? mixc(blue, violet, h * 2)
        : mixc(violet, pink, (h - 0.5) * 2);
    };
    const lines = new Tile(P).paint((x, y) => {
      const v = field(x, y);
      const gx = field(x + 0.5, y) - field(x - 0.5, y) || 1e-6;
      const gy = field(x, y + 0.5) - field(x, y - 0.5) || 1e-6;
      const g = Math.hypot(gx, gy);
      const k = Math.round(v / STEP);
      const d = Math.abs(v - k * STEP) / g;
      const major = mod(k, 4) === 0;
      const c = cover(d - (major ? 1.0 : 0.45));
      if (c <= 0) return null;
      return [...lineColor(x, y), (major ? 1 : 0.8) * c];
    }, 2);
    // Opaque ground: the game mixes the player colour in by (1 - alpha), so
    // at 1 the skin looks the same for every player, as the previews show.
    t.fill(rgba("#14062e", 1));
    t.over(lines.blur(2.5), 0.45);
    t.over(lines);
  },
};

/** The design for every catalog id (FrontlinerCatalog.ts). */
const DESIGNS: Record<TestSkinId, Design> = {
  field_olive: pinstripe,
  arctic_grid: plainGrid,
  desert_ops: polkaDots,
  harbor_steel: checker,
  trench_line: diagonalHatch,
  night_vision: scanlines,
  hazard_chevron: hazardBands,
  marine_pixel: brickwork,
  radar_sweep: rings,
  zigzag_line: zigzag,
  void_sentinel: hexCamo,
  neon_frontline: neonChevrons,
  obsidian_crown: carbonWeave,
  plasma_rift: circuitry,
  digital_camo: digitalCamo,
  tidal_wave: tidalWaves,
  royal_tartan: tartan,
  dragon_scales: dragonScales,
  argyle_diamond: argyle,
  topo_contour: topographic,
  inferno_vanguard: moltenCore,
  sovereign_aurum: sovereignAurum,
  beta_tester: betaTester,
};

// --- PNG encode / decode -------------------------------------------------------------

const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    tbl[n] = c >>> 0;
  }
  return tbl;
})();
function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  Buffer.from(data).copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** RGBA8 -> PNG, per-row filter picked by the minimum-sum heuristic. */
function encodePng(rgba8: Uint8Array, w: number, h: number): Buffer {
  const stride = w * 4;
  const raw = Buffer.alloc((stride + 1) * h);
  const cand = Array.from({ length: 5 }, () => Buffer.alloc(stride));
  for (let y = 0; y < h; y++) {
    const row = rgba8.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? rgba8.subarray((y - 1) * stride, y * stride) : null;
    let best = 0;
    let bestSum = Infinity;
    for (let f = 0; f < 5; f++) {
      const out = cand[f];
      let sum = 0;
      for (let i = 0; i < stride; i++) {
        const a = i >= 4 ? row[i - 4] : 0;
        const b = prev ? prev[i] : 0;
        const c = prev && i >= 4 ? prev[i - 4] : 0;
        const pred =
          f === 0
            ? 0
            : f === 1
              ? a
              : f === 2
                ? b
                : f === 3
                  ? (a + b) >> 1
                  : paeth(a, b, c);
        const v = (row[i] - pred) & 255;
        out[i] = v;
        sum += v < 128 ? v : 256 - v;
      }
      if (sum < bestSum) {
        bestSum = sum;
        best = f;
      }
    }
    raw[y * (stride + 1)] = best;
    cand[best].copy(raw, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", new Uint8Array(0)),
  ]);
}

/** PNG (8-bit RGBA, non-interlaced, as written above) -> RGBA8. */
function decodePng(png: Buffer): { w: number; h: number; px: Uint8Array } {
  const w = png.readUInt32BE(16);
  const h = png.readUInt32BE(20);
  if (png[24] !== 8 || png[25] !== 6) throw new Error("not 8-bit RGBA");
  const idat: Buffer[] = [];
  for (let o = 8; o < png.length;) {
    const len = png.readUInt32BE(o);
    const type = png.toString("ascii", o + 4, o + 8);
    if (type === "IDAT") idat.push(png.subarray(o + 8, o + 8 + len));
    o += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = w * 4;
  const px = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    for (let i = 0; i < stride; i++) {
      const v = raw[y * (stride + 1) + 1 + i];
      const a = i >= 4 ? px[y * stride + i - 4] : 0;
      const b = y > 0 ? px[(y - 1) * stride + i] : 0;
      const c = y > 0 && i >= 4 ? px[(y - 1) * stride + i - 4] : 0;
      const pred =
        f === 0
          ? 0
          : f === 1
            ? a
            : f === 2
              ? b
              : f === 3
                ? (a + b) >> 1
                : paeth(a, b, c);
      px[y * stride + i] = (v + pred) & 255;
    }
  }
  return { w, h, px };
}

// --- render + check ---------------------------------------------------------------

/** The design tile, repeated to 1024x1024 straight RGBA8. */
function render(d: Design): Uint8Array {
  if (SIZE % d.P !== 0) throw new Error(`period ${d.P} must divide ${SIZE}`);
  const tile = new Tile(d.P);
  d.draw(tile);
  const out = new Uint8Array(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const s = ((y % d.P) * d.P + (x % d.P)) * 4;
      const o = (y * SIZE + x) * 4;
      const a = tile.px[s + 3];
      // Ground alpha is never 0, so straight RGB is always defined.
      const inv = a > 0 ? 1 / a : 0;
      out[o] = Math.round(clamp(tile.px[s] * inv) * 255);
      out[o + 1] = Math.round(clamp(tile.px[s + 1] * inv) * 255);
      out[o + 2] = Math.round(clamp(tile.px[s + 2] * inv) * 255);
      out[o + 3] = Math.max(1, Math.round(clamp(a) * 255));
    }
  }
  return out;
}

/**
 * Fails on a visible seam: the colour step across the wrap (column 1023 -> 0,
 * row 1023 -> 0) must look like any other step inside the image, and the
 * declared period must actually repeat. Also checks size and alpha.
 */
function check(id: string, png: Buffer, P: number): string[] {
  const errs: string[] = [];
  const { w, h, px } = decodePng(png);
  if (w !== SIZE || h !== SIZE)
    errs.push(`${id}: ${w}x${h}, expected ${SIZE}x${SIZE}`);
  const at = (x: number, y: number, c: number) =>
    px[(mod(y, h) * w + mod(x, w)) * 4 + c];
  const step = (x0: number, y0: number, x1: number, y1: number) => {
    let s = 0;
    for (let c = 0; c < 4; c++) s += Math.abs(at(x0, y0, c) - at(x1, y1, c));
    return s;
  };
  let wrap = 0;
  let inner = 0;
  for (let i = 0; i < SIZE; i++) {
    wrap += step(SIZE - 1, i, 0, i) + step(i, SIZE - 1, i, 0);
    inner +=
      step(SIZE / 2 - 1, i, SIZE / 2, i) + step(i, SIZE / 2 - 1, i, SIZE / 2);
  }
  if (wrap > inner * 1.25 + SIZE)
    errs.push(`${id}: seam at the wrap (${wrap} vs ${inner})`);
  for (let k = 0; k < 4000; k++) {
    const x = (k * 7919) % SIZE;
    const y = (k * 104729) % SIZE;
    for (let c = 0; c < 4; c++) {
      if (at(x, y, c) !== at(x + P, y, c) || at(x, y, c) !== at(x, y + P, c)) {
        errs.push(`${id}: does not repeat every ${P} px at ${x},${y}`);
        k = Infinity;
        break;
      }
    }
  }
  let minA = 255;
  for (let i = 3; i < px.length; i += 4) minA = Math.min(minA, px[i]);
  if (minA === 0) errs.push(`${id}: fully transparent pixels`);
  return errs;
}

// --- main ----------------------------------------------------------------------

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "resources/images/skins/test");
mkdirSync(outDir, { recursive: true });

const args = process.argv.slice(2);
const checkOnly = args.includes("--check");
const only = args.filter((a) => !a.startsWith("--"));
const ids = TEST_SKIN_IDS.filter(
  (id) => only.length === 0 || only.includes(id),
);

const errors: string[] = [];
for (const id of ids) {
  const design = DESIGNS[id];
  if (!design) {
    errors.push(`${id}: no design in scripts/genTestSkinTextures.ts`);
    continue;
  }
  const file = join(outDir, `${id}.png`);
  let png: Buffer;
  if (checkOnly) {
    png = readFileSync(file);
  } else {
    png = encodePng(render(design), SIZE, SIZE);
    writeFileSync(file, png);
    console.log(
      `wrote resources/images/skins/test/${id}.png (${Math.round(png.length / 1024)} KB, period ${design.P})`,
    );
  }
  errors.push(...check(id, png, design.P));
}
if (errors.length) {
  for (const e of errors) console.error(e);
  process.exit(1);
}
console.log(
  `checked ${ids.length} skin texture(s): seamless, ${SIZE}x${SIZE} RGBA`,
);
