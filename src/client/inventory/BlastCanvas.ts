// The Inventory's bomb blast in an effect's in-game style: a 2D-canvas
// version of the game's shockwave shader (render/gl/shaders/fx/
// shockwave.frag.glsl) for the island preview's bomb drop. It reads the
// effect's look from FrontlinerEffects.ts (effectAttributes: style, palette,
// thickness, density, palette speed), so it matches the game:
//
//   - sparkles: small twinkling glints in the palette, scattered over the
//     disc and riding outward with the front;
//   - embers: small square pixels with short trails, thrown outward and
//     cooling through the palette;
//   - shockwave: a strong jagged energy ring with a white-hot core line and a
//     glow;
//
// plus what the game adds on the high effects tier: a thinner companion ring
// under sparkles and embers, and a second, later ring for the hydrogen bomb.
// Same timing as the game: the front grows linearly for 1.5 s while the
// effect fades.

import type { NukeExplosionAttributes } from "@openfront/shared/CosmeticSchemas";
import { effectAttributes } from "@openfront/shared/FrontlinerEffects";

/** The game's ring life (size / speed) and the hydrogen bomb's second ring. */
export const BLAST_MS = 1500;
const SECOND_RING_DELAY_MS = 220; // FxSettings SECOND_RING_DELAY_MS
/**
 * Particles are drawn this much larger than the game's (relative to the
 * front): the island is a few hundred pixels across, a map blast thousands.
 */
const PARTICLE_SCALE = 1.8;
/** Canvas half-width over the front's final radius (room for the glow). */
const MARGIN = 1.15;

type Rgb = readonly [number, number, number];

interface Particle {
  rho: number; // 0..1 of the front radius
  ang: number;
  h1: number;
  h2: number;
  h3: number;
  h4: number;
}

export interface BlastLook {
  style: NukeExplosionAttributes["type"];
  palette: Rgb[];
  /** Ring band / average particle size, as a share of the final radius. */
  thickness: number;
  transitionSpeed: number;
  particles: Particle[];
  hydrogen: boolean;
}

function hexRgb(hex: string): Rgb {
  const n = parseInt(hex.slice(1, 7), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Deterministic float in [0,1) from an integer seed (mulberry32). */
function rand(seed: number): number {
  let t = (seed + 0x6d2b79f5) | 0;
  t = Math.imul(t ^ (t >>> 15), 1 | t);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
}

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

function css(c: Rgb, a: number): string {
  return `rgb(${c[0] | 0} ${c[1] | 0} ${c[2] | 0} / ${Math.min(Math.max(a, 0), 1).toFixed(3)})`;
}

const WHITE: Rgb = [255, 255, 255];

/**
 * The look of an effect on one bomb, from its in-game attributes; undefined
 * for no effect (the plain bomb keeps the preview's default blast).
 */
export function blastLook(
  effect: string | null,
  hydrogen: boolean,
): BlastLook | undefined {
  if (effect === null) return undefined;
  const a = effectAttributes(effect, hydrogen ? "hydro" : "atom");
  if (a === undefined) return undefined;
  const maxRadius = a.size / 2;
  const density = "density" in a && a.density !== undefined ? a.density : 0;
  // The island is far smaller than a map: about three tenths of the game's
  // particles keep the same feel without crowding it.
  const count = Math.round(density * 0.3);
  const particles: Particle[] = [];
  for (let i = 0; i < count; i++) {
    const s = i * 7919 + 13;
    particles.push({
      // Uniform over the disc, none right at the centre.
      rho: Math.sqrt(0.004 + 0.996 * rand(s)),
      ang: rand(s + 1) * Math.PI * 2,
      h1: rand(s + 2),
      h2: rand(s + 3),
      h3: rand(s + 4),
      h4: rand(s + 5),
    });
  }
  return {
    style: a.type,
    palette: a.colors.map(hexRgb),
    thickness: (a.thickness ?? 4) / maxRadius,
    transitionSpeed: a.transitionSpeed ?? 0,
    particles,
    hydrogen,
  };
}

/** The canvas's CSS width as a multiple of the front's final radius. */
export function blastCanvasScale(): number {
  return 2 * MARGIN;
}

/** Palette colour at a (fractional) cycle index, blended like the shader. */
function cycle(p: readonly Rgb[], idx: number): Rgb {
  const n = p.length;
  const i = Math.floor(idx);
  const a = p[((i % n) + n) % n];
  const b = p[(((i + 1) % n) + n) % n];
  return mix(a, b, idx - i);
}

function noise(x: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  return rand(i * 31 + 7) * (1 - u) + rand((i + 1) * 31 + 7) * u;
}

/**
 * One frame. `w` is the canvas's CSS width, `ms` the time since the blast,
 * `clock` a running time in seconds (palette cycle, crackle).
 */
export function drawBlast(
  ctx: CanvasRenderingContext2D,
  w: number,
  look: BlastLook,
  ms: number,
  clock: number,
): void {
  ctx.clearRect(0, 0, w, w);
  const c = w / 2;
  const rMax = w / 2 / MARGIN;
  const t = Math.min(ms / BLAST_MS, 1);
  if (t >= 1 && (!look.hydrogen || ms >= BLAST_MS + SECOND_RING_DELAY_MS)) {
    return;
  }
  const r = t * rMax;
  const alpha = 1 - t;
  const th = Math.max(look.thickness * rMax, 1.5);

  if (t < 1) {
    if (look.style === "sparkles") {
      drawSparkles(ctx, c, r, alpha, look, th, clock);
    } else if (look.style === "embers") {
      drawEmbers(ctx, c, r, alpha, look, th, clock);
    }
    // The ring itself, or the thinner companion ring under particles.
    const ringTh = look.style === "shockwave" ? th : Math.max(th * 0.6, 1.5);
    drawRing(ctx, c, r, alpha, look, ringTh, clock);
  }
  if (look.hydrogen && ms > SECOND_RING_DELAY_MS) {
    const t2 = Math.min((ms - SECOND_RING_DELAY_MS) / BLAST_MS, 1);
    if (t2 < 1) {
      const ringTh = look.style === "shockwave" ? th : Math.max(th * 0.6, 1.5);
      drawRing(ctx, c, t2 * rMax * 0.8, 1 - t2, look, ringTh, clock + 3.1);
    }
  }
}

function drawSparkles(
  ctx: CanvasRenderingContext2D,
  c: number,
  r: number,
  alpha: number,
  look: BlastLook,
  th: number,
  clock: number,
): void {
  const lifeT = 1 - alpha;
  const endFade = smoothstep(0, 0.25, alpha);
  const n = look.palette.length;
  for (const p of look.particles) {
    const birth = smoothstep(p.h4 * 0.2, p.h4 * 0.2 + 0.08, lifeT);
    const a = birth * endFade;
    if (a < 0.01) continue;
    // Constant size (thickness = the average glint), small while young.
    const rad = Math.max(
      Math.min(0.5 * PARTICLE_SCALE * th * (0.5 + p.h3), r * 0.05 + 0.6),
      1,
    );
    const x = c + Math.cos(p.ang) * p.rho * r;
    const y = c + Math.sin(p.ang) * p.rho * r;
    const s = 0.5 + 0.5 * Math.sin(6.2832 * (p.h3 + clock * (1.5 + p.h1)));
    const tw = 0.35 + 0.65 * s * s;
    const base = cycle(
      look.palette,
      clock * look.transitionSpeed + Math.floor(p.h2 * n),
    );
    const k = 0.72 + 0.28 * tw;
    const col = mix(
      [base[0] * k, base[1] * k, base[2] * k],
      WHITE,
      0.25 * tw * tw,
    );
    // A solid glint, no halo: like the game's sparkles (a halo here would
    // blur a dense burst such as Nova into one pink carpet).
    ctx.fillStyle = css(col, a);
    ctx.beginPath();
    ctx.arc(x, y, rad, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawEmbers(
  ctx: CanvasRenderingContext2D,
  c: number,
  r: number,
  alpha: number,
  look: BlastLook,
  th: number,
  clock: number,
): void {
  const lifeT = 1 - alpha;
  const fade = smoothstep(0, 0.35, alpha);
  const n = look.palette.length;
  for (const p of look.particles) {
    const birth = smoothstep(p.h4 * 0.2, p.h4 * 0.2 + 0.06, lifeT);
    const a = birth * fade;
    if (a < 0.01) continue;
    // Pixel half-size: constant (at least about a pixel), small while young.
    const s = Math.max(
      Math.min(0.5 * PARTICLE_SCALE * th * (0.6 + 0.8 * p.h3), r * 0.03 + 0.4),
      1.1,
    );
    const dx = Math.cos(p.ang);
    const dy = Math.sin(p.ang);
    const x = c + dx * p.rho * r;
    const y = c + dy * p.rho * r;
    const idx =
      Math.floor(
        p.h2 * Math.min(n, 2) +
          lifeT * (n - 1) * 0.8 +
          clock * look.transitionSpeed,
      ) % n;
    const col = look.palette[(idx + n) % n];
    // Trail back towards the centre, narrowing and fading.
    const len = Math.min(s * 9, p.rho * r);
    if (len > 1) {
      const g = ctx.createLinearGradient(x, y, x - dx * len, y - dy * len);
      g.addColorStop(0, css(col, a * 0.7));
      g.addColorStop(1, css(col, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(x - dy * s, y + dx * s);
      ctx.lineTo(x + dy * s, y - dx * s);
      ctx.lineTo(x - dx * len, y - dy * len);
      ctx.closePath();
      ctx.fill();
    }
    // Soft glow, then the hot square pixel.
    ctx.fillStyle = css(col, a * 0.3);
    ctx.beginPath();
    ctx.arc(x, y, s * 2.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = css(mix(col, WHITE, 0.35 * (1 - lifeT)), a);
    ctx.fillRect(x - s, y - s, s * 2, s * 2);
  }
}

/** The jagged, crackling energy ring (the shader's empPulse). */
function drawRing(
  ctx: CanvasRenderingContext2D,
  c: number,
  r: number,
  alpha: number,
  look: BlastLook,
  th: number,
  clock: number,
): void {
  if (r < 0.5) return;
  const life = alpha * (2 - alpha) * (0.8 + 0.2 * noise(clock * 30));
  if (life < 0.01) return;
  const base = cycle(look.palette, clock * look.transitionSpeed);
  const bright = look.palette.reduce<Rgb>(
    (m, x) => [
      Math.max(m[0], x[0]),
      Math.max(m[1], x[1]),
      Math.max(m[2], x[2]),
    ],
    [0, 0, 0],
  );
  const hot = mix(bright, WHITE, 0.4);
  const SEG = 72;
  const pts: [number, number][] = [];
  for (let i = 0; i <= SEG; i++) {
    const ang = (i / SEG) * Math.PI * 2;
    const nz = noise(ang * 6 + clock * 6) + 0.5 * noise(ang * 17 - clock * 11);
    const rr = r * (0.95 + nz * 0.05);
    pts.push([c + Math.cos(ang) * rr, c + Math.sin(ang) * rr]);
  }
  const path = () => {
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.closePath();
  };
  ctx.lineJoin = "round";
  // Glow outside the band, the band, then the white-hot core line.
  path();
  ctx.strokeStyle = css(base, 0.22 * life);
  ctx.lineWidth = th * 2.6;
  ctx.stroke();
  ctx.strokeStyle = css(base, 0.9 * life);
  ctx.lineWidth = th;
  ctx.stroke();
  ctx.strokeStyle = css(mix(base, mix(hot, WHITE, 0.6), 0.8), life);
  ctx.lineWidth = Math.max(th * 0.35, 1);
  ctx.stroke();
  // Rotating lightning arcs flaring towards white along the band.
  ctx.lineWidth = th * 0.8;
  ctx.strokeStyle = css(hot, 0.8 * life);
  for (let i = 0; i < SEG; i++) {
    const ang = ((i + 0.5) / SEG) * Math.PI * 2;
    const b1 = 0.5 + 0.5 * Math.sin(ang * 5 - clock * 8);
    const b2 = 0.5 + 0.5 * Math.sin(ang * 8 + clock * 13);
    const b1_4 = b1 * b1 * b1 * b1;
    const b2_4 = b2 * b2 * b2 * b2;
    const arc = b1_4 * b1_4 + b2_4 * b2_4 * b2_4; // b1^8 + b2^12
    if (arc < 0.5) continue;
    ctx.beginPath();
    ctx.moveTo(pts[i][0], pts[i][1]);
    ctx.lineTo(pts[i + 1][0], pts[i + 1][1]);
    ctx.stroke();
  }
}
