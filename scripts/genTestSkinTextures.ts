/**
 * Generates the in-game territory textures for the battle-pass test skins:
 * resources/images/skins/test/<id>.png, one per TEST_SKIN_IDS entry
 * (packages/shared/src/TestSkins.ts; card art in src/client/battlepass/Skins.ts).
 *
 * In game a test skin is a SEAMLESS texture repeated over the owner's whole
 * territory at 4 image px per map tile (territory.frag.glsl, SKIN_MODE_TILED),
 * sampled with linear filtering + mipmaps. So each texture here is:
 *  - 1024x1024 (one SkinAtlasArray layer; spans 256 map tiles per repeat),
 *  - built from a design tile of T px (256 or 512, a divisor of 1024) that is
 *    drawn on a grid INCLUDING one ring of wrapped copies around the canvas,
 *    so anything crossing an edge (blobs, glows, traces) continues on the far
 *    side and the 1024 image repeats with no seam,
 *  - rasterised to PNG (vector SVG -> pixels, no upscaling) so WebGL uploads
 *    the exact pixels in every browser, Safari included.
 * The Inventory shows the same file as the skin's thumbnail.
 *
 * Rasterising uses Playwright's WebKit (a dev dependency; `npx playwright
 * install webkit` once). Run after changing a design:
 *   npx tsx scripts/genTestSkinTextures.ts            # all skins
 *   npx tsx scripts/genTestSkinTextures.ts plasma_rift # one skin
 * Add --svg to also keep the intermediate SVG next to each PNG for debugging.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { webkit } from "playwright";
import {
  TEST_SKIN_IDS,
  type TestSkinId,
} from "../packages/shared/src/TestSkins";

const SIZE = 1024;

// --- small helpers -----------------------------------------------------------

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

const f = (n: number) => +n.toFixed(2);

/** A smooth closed organic blob (Catmull-Rom through jittered radial points). */
function blob(
  rand: () => number,
  cx: number,
  cy: number,
  r: number,
  stretch = 1,
): string {
  const n = 7 + Math.floor(rand() * 4);
  const rot = rand() * Math.PI;
  const pts: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const rr = r * (0.55 + rand() * 0.45);
    const x = Math.cos(a) * rr * stretch;
    const y = Math.sin(a) * rr;
    pts.push([
      cx + x * Math.cos(rot) - y * Math.sin(rot),
      cy + x * Math.sin(rot) + y * Math.cos(rot),
    ]);
  }
  let d = `M${f(pts[0][0])} ${f(pts[0][1])}`;
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const p3 = pts[(i + 2) % n];
    const c1x = p1[0] + (p2[0] - p0[0]) / 6;
    const c1y = p1[1] + (p2[1] - p0[1]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6;
    const c2y = p2[1] - (p3[1] - p1[1]) / 6;
    d += `C${f(c1x)} ${f(c1y)} ${f(c2x)} ${f(c2y)} ${f(p2[0])} ${f(p2[1])}`;
  }
  return d + "Z";
}

/** Regular star / sparkle polygon. */
function star(
  cx: number,
  cy: number,
  outer: number,
  inner: number,
  points: number,
): string {
  let d = "";
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const a = (i / (points * 2)) * Math.PI * 2 - Math.PI / 2;
    d += `${i === 0 ? "M" : "L"}${f(cx + Math.cos(a) * r)} ${f(cy + Math.sin(a) * r)}`;
  }
  return d + "Z";
}

/** A jagged random-walk polyline from (x0,y0) to (x1,y1). */
function crack(
  rand: () => number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  steps: number,
  jitter: number,
): string {
  let d = `M${f(x0)} ${f(y0)}`;
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const x = x0 + (x1 - x0) * t + (rand() - 0.5) * jitter;
    const y = y0 + (y1 - y0) * t + (rand() - 0.5) * jitter;
    d += `L${f(x)} ${f(y)}`;
  }
  return d + `L${f(x1)} ${f(y1)}`;
}

/** Fine seamless grain (feTurbulence stitched over the full canvas). */
function grain(id: string, opacity: number, freq = 0.5): string {
  return `
  <filter id="${id}" x="0" y="0" width="${SIZE}" height="${SIZE}" filterUnits="userSpaceOnUse">
    <feTurbulence type="fractalNoise" baseFrequency="${freq}" numOctaves="2" seed="7" stitchTiles="stitch"/>
    <feColorMatrix type="matrix" values="0 0 0 0 0.5  0 0 0 0 0.5  0 0 0 0 0.5  0 0 0 1.2 -0.35"/>
  </filter>
  <rect width="${SIZE}" height="${SIZE}" filter="url(#${id})" opacity="${opacity}" style="mix-blend-mode:overlay"/>`;
}

interface Design {
  /** Repeat size of the design tile, a divisor of 1024. */
  tile: number;
  /** <defs> content (gradients, filters, patterns). */
  defs?: string;
  /** Solid backdrop under everything. */
  bg: string;
  /** The design tile's content, in tile coordinates [0, tile). */
  body: string;
  /** Drawn once over the whole 1024 canvas (must itself be seamless). */
  overlay?: string;
}

/** Wrap a design into a seamless 1024x1024 SVG. */
function compose(id: string, d: Design): string {
  const n = SIZE / d.tile;
  if (!Number.isInteger(n)) throw new Error(`${id}: tile must divide ${SIZE}`);
  let uses = "";
  for (let j = -1; j <= n; j++) {
    for (let i = -1; i <= n; i++) {
      uses += `<use xlink:href="#t" x="${i * d.tile}" y="${j * d.tile}"/>`;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">
<!-- Generated by scripts/genTestSkinTextures.ts (${id}). Do not edit by hand. -->
<defs>${d.defs ?? ""}<g id="t">${d.body}</g></defs>
<rect width="${SIZE}" height="${SIZE}" fill="${d.bg}"/>
${uses}
${d.overlay ?? ""}
</svg>`;
}

// --- designs -----------------------------------------------------------------

function fieldOlive(): Design {
  const T = 256;
  const rand = rng(11);
  const layers: [string, number, number][] = [
    ["#6b7a3c", 12, 34],
    ["#7d8b48", 8, 24],
    ["#323d1e", 11, 30],
    ["#252e15", 9, 18],
  ];
  let body = "";
  for (const [color, count, size] of layers) {
    let d = "";
    for (let i = 0; i < count; i++) {
      d += blob(
        rand,
        rand() * T,
        rand() * T,
        size * (0.7 + rand() * 0.6),
        1.2 + rand() * 0.9,
      );
    }
    body += `<path d="${d}" fill="${color}"/>`;
  }
  // Sparse stencilled stars, two per tile.
  const starPts: [number, number][] = [
    [70, 66],
    [196, 190],
  ];
  for (const [x, y] of starPts) {
    body += `<path d="${star(x, y, 16, 6.5, 5)}" fill="#d9d3a3" opacity=".55"/>`;
  }
  return { tile: T, bg: "#4b5a2e", body, overlay: grain("g", 0.35) };
}

function arcticGrid(): Design {
  const T = 256;
  const rand = rng(23);
  let cracks = "";
  for (let i = 0; i < 6; i++) {
    const x = rand() * T;
    const y = rand() * T;
    cracks += crack(
      rand,
      x,
      y,
      x + (rand() - 0.5) * 160,
      y + (rand() - 0.5) * 160,
      6,
      22,
    );
  }
  const defs = `
    <pattern id="minor" width="32" height="32" patternUnits="userSpaceOnUse">
      <path d="M32 0H0v32" fill="none" stroke="#a9d2ec" stroke-width="1.5"/>
    </pattern>
    <radialGradient id="ice" cx=".5" cy=".5" r=".5">
      <stop offset="0" stop-color="#ffffff" stop-opacity=".85"/>
      <stop offset="1" stop-color="#ffffff" stop-opacity="0"/>
    </radialGradient>`;
  const body = `
    <rect width="${T}" height="${T}" fill="url(#minor)"/>
    <path d="M0 ${T}L${T} 0" stroke="#cfe8f7" stroke-width="70" opacity=".55"/>
    <path d="M0 ${T}L${T} 0" stroke="#ffffff" stroke-width="18" opacity=".5"/>
    <path d="${cracks}" fill="none" stroke="#8fc3e3" stroke-width="2" stroke-linejoin="round" opacity=".8"/>
    <path d="M0 0H${T}M0 128H${T}M0 0V${T}M128 0V${T}" stroke="#6fb0dc" stroke-width="3"/>
    <circle cx="64" cy="64" r="30" fill="url(#ice)"/>
    <g transform="translate(64 64)" fill="none" stroke="#2f7fb8">
      <circle r="26" stroke-width="5"/>
      <circle r="12" stroke-width="2.5"/>
      <path d="M0-38V-18M0 18V38M-38 0H-18M18 0H38" stroke-width="4" stroke-linecap="round"/>
    </g>
    <g transform="translate(192 192)" fill="none" stroke="#2f7fb8" opacity=".75">
      <circle r="16" stroke-width="3"/>
      <path d="M0-24V-10M0 10V24M-24 0H-10M10 0H24" stroke-width="3" stroke-linecap="round"/>
    </g>
    <g fill="#2f7fb8">
      <rect x="186" y="58" width="12" height="12" transform="rotate(45 192 64)"/>
      <rect x="58" y="186" width="12" height="12" transform="rotate(45 64 192)"/>
    </g>`;
  return { tile: T, defs, bg: "#e6f2fa", body, overlay: grain("g", 0.18) };
}

function desertOps(): Design {
  const T = 256;
  const rand = rng(37);
  const layers: [string, number, number][] = [
    ["#d8bd86", 10, 32],
    ["#b48c52", 10, 30],
    ["#9a7442", 8, 20],
  ];
  let body = "";
  for (const [color, count, size] of layers) {
    let d = "";
    for (let i = 0; i < count; i++) {
      d += blob(
        rand,
        rand() * T,
        rand() * T,
        size * (0.7 + rand() * 0.6),
        1.4 + rand(),
      );
    }
    body += `<path d="${d}" fill="${color}"/>`;
  }
  let dots = "";
  for (let i = 0; i < 40; i++) {
    dots += `<circle cx="${f(rand() * T)}" cy="${f(rand() * T)}" r="${f(1.5 + rand() * 2.5)}"/>`;
  }
  body += `<g fill="#5b4326" opacity=".55">${dots}</g>`;
  // Stencilled unit markings, two per tile.
  const mark = (x: number, y: number) => `
    <g transform="translate(${x} ${y})">
      <rect x="-34" y="-14" width="68" height="28" rx="4" fill="#5b4326" opacity=".85"/>
      <text x="0" y="7.5" text-anchor="middle" font-family="Arial Black, Arial, sans-serif" font-weight="900" font-size="19" letter-spacing="2" fill="#f1dfb7">OPS</text>
    </g>`;
  body += mark(72, 70) + mark(200, 196);
  const defs = `
    <pattern id="hatch" width="32" height="32" patternUnits="userSpaceOnUse">
      <path d="M-8 8L8-8M0 32L32 0M24 40L40 24" stroke="#7a5a30" stroke-width="3" opacity=".22"/>
    </pattern>`;
  return {
    tile: T,
    defs,
    bg: "#c9a66b",
    body,
    overlay: `<rect width="${SIZE}" height="${SIZE}" fill="url(#hatch)"/>${grain("g", 0.3)}`,
  };
}

function harborSteel(): Design {
  const T = 256;
  // Flat-top hexes, 64 px apart horizontally in pairs, 32 px rows.
  const s = 21.33;
  const h = 16;
  const hex = (cx: number, cy: number) => {
    const k = 0.86;
    const p = [
      [s, 0],
      [s / 2, h],
      [-s / 2, h],
      [-s, 0],
      [-s / 2, -h],
      [s / 2, -h],
    ];
    return (
      "M" +
      p.map(([x, y]) => `${f(cx + x * k)} ${f(cy + y * k)}`).join("L") +
      "Z"
    );
  };
  let hexes = "";
  let rivets = "";
  for (let cy = 0; cy <= T; cy += 32) {
    for (let cx = 0; cx <= T; cx += 64) {
      hexes += hex(cx, cy) + hex(cx + 32, cy + 16);
      rivets += `<circle cx="${cx + 32}" cy="${cy + 16}" r="2"/>`;
    }
  }
  const defs = `
    <linearGradient id="plate" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#6e8aa0"/>
      <stop offset="1" stop-color="#3f5466"/>
    </linearGradient>
    <linearGradient id="shield" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#2b3b48"/>
      <stop offset="1" stop-color="#16212a"/>
    </linearGradient>`;
  const body = `
    <path d="${hexes}" fill="url(#plate)" stroke="#22303a" stroke-width="2"/>
    <g fill="#c9d8e4" opacity=".55">${rivets}</g>
    <path d="M0 ${T}L${T} 0" stroke="#ffffff" stroke-width="60" opacity=".08"/>
    <path d="M0 ${T / 2}L${T / 2} 0M${T / 2} ${T}L${T} ${T / 2}" stroke="#ffffff" stroke-width="24" opacity=".06"/>
    <g transform="translate(128 128)">
      <path d="M0-46l38 17v30c0 24-16 40-38 48-22-8-38-24-38-48v-30z" fill="url(#shield)" stroke="#9fb7c9" stroke-width="5"/>
      <path d="M0-30v52M-18 -4h36" stroke="#9fb7c9" stroke-width="6" stroke-linecap="round"/>
      <path d="M-14 14c4 10 24 10 28 0" fill="none" stroke="#9fb7c9" stroke-width="5" stroke-linecap="round"/>
    </g>`;
  return { tile: T, defs, bg: "#253540", body, overlay: grain("g", 0.25) };
}

function voidSentinel(): Design {
  const T = 256;
  const traces = `
    <path d="M0 40H52L72 60H120L136 44H190L206 60H256"/>
    <path d="M0 176H34L50 192H100L118 174H164L180 190H256"/>
    <path d="M40 0V20L56 36V60"/>
    <path d="M40 256V236L24 220V192"/>
    <path d="M216 0V30L232 46V92L214 110V144"/>
    <path d="M216 256V214L200 198V190"/>
    <path d="M136 44V20L152 4V0M152 256V246"/>
    <path d="M100 192V214L84 230V256M84 0V8"/>`;
  const nodes = [
    [52, 40],
    [120, 60],
    [190, 44],
    [100, 192],
    [164, 174],
    [56, 60],
    [232, 92],
    [214, 144],
    [24, 192],
  ]
    .map(([x, y]) => `<circle cx="${x}" cy="${y}" r="4.5"/>`)
    .join("");
  const defs = `
    <linearGradient id="vm" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#262330"/>
      <stop offset=".5" stop-color="#15131c"/>
      <stop offset="1" stop-color="#262330"/>
    </linearGradient>
    <filter id="vg" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="4"/></filter>
    <radialGradient id="core" cx=".5" cy=".5" r=".5">
      <stop offset="0" stop-color="#e2c2ff"/>
      <stop offset=".45" stop-color="#b26bff"/>
      <stop offset="1" stop-color="#b26bff" stop-opacity="0"/>
    </radialGradient>`;
  const body = `
    <rect width="${T}" height="${T}" fill="url(#vm)" opacity=".7"/>
    <path d="M0 0L128 0 0 128zM256 128L256 256 128 256z" fill="#1d1a26" opacity=".7"/>
    <g fill="none" stroke="#9b4dff" stroke-width="7" stroke-linejoin="round" filter="url(#vg)" opacity=".8">${traces}</g>
    <g fill="none" stroke="#c48bff" stroke-width="2.5" stroke-linejoin="round">${traces}</g>
    <g fill="#e9d2ff">${nodes}</g>
    <g transform="translate(128 118)">
      <circle r="44" fill="url(#core)" opacity=".55"/>
      <path d="M0-34L28 0 0 34-28 0z" fill="#1b1724" stroke="#c48bff" stroke-width="4"/>
      <path d="M0-20L16 0 0 20-16 0z" fill="none" stroke="#7d3fd6" stroke-width="2"/>
      <circle r="7" fill="#f0e0ff"/>
    </g>`;
  return { tile: T, defs, bg: "#121019", body, overlay: grain("g", 0.25) };
}

function neonFrontline(): Design {
  const T = 256;
  const colors: [string, string][] = [
    ["#ff3fd2", "#ffc2f2"],
    ["#8a5cff", "#d8ccff"],
    ["#36e6ff", "#c9f9ff"],
    ["#8a5cff", "#d8ccff"],
  ];
  let glow = "";
  let core = "";
  colors.forEach(([g, c], row) => {
    const y = row * 64 + 32;
    const off = (row % 2) * 32;
    for (let k = -1; k < 4; k++) {
      const x = k * 64 + off + 14;
      const d = `M${x} ${y - 18}L${x + 26} ${y}L${x} ${y + 18}`;
      glow += `<path d="${d}" stroke="${g}"/>`;
      core += `<path d="${d}" stroke="${c}"/>`;
    }
  });
  const defs = `
    <filter id="nf" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="5"/></filter>
    <pattern id="scan" width="8" height="8" patternUnits="userSpaceOnUse">
      <rect width="8" height="2" fill="#ffffff" opacity=".035"/>
    </pattern>`;
  const body = `
    <path d="M0 0H${T}M0 128H${T}" stroke="#ff3fd2" stroke-width="2" opacity=".35"/>
    <path d="M0 64H${T}M0 192H${T}" stroke="#36e6ff" stroke-width="1.5" opacity=".2"/>
    <g fill="none" stroke-width="10" stroke-linejoin="round" stroke-linecap="round" filter="url(#nf)">${glow}</g>
    <g fill="none" stroke-width="10" stroke-linejoin="round" stroke-linecap="round" opacity=".55">${glow}</g>
    <g fill="none" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round">${core}</g>`;
  return {
    tile: T,
    defs,
    bg: "#08060f",
    body,
    overlay: `<rect width="${SIZE}" height="${SIZE}" fill="url(#scan)"/>`,
  };
}

function obsidianCrown(): Design {
  const T = 256;
  const cell = 64;
  const n = T / cell;
  const rand = rng(59);
  // Jittered lattice, periodic in the tile: point (i mod n, j mod n).
  const jit: [number, number][] = [];
  for (let k = 0; k < n * n; k++) {
    jit.push([(rand() - 0.5) * 34, (rand() - 0.5) * 34]);
  }
  const P = (i: number, j: number): [number, number] => {
    const [dx, dy] = jit[(((j % n) + n) % n) * n + (((i % n) + n) % n)];
    return [i * cell + dx, j * cell + dy];
  };
  const shades = [
    "#1d1a24",
    "#16131c",
    "#24202d",
    "#100e15",
    "#2b2635",
    "#1a1721",
  ];
  let tris = "";
  let veins = "";
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const a = P(i, j);
      const b = P(i + 1, j);
      const c = P(i, j + 1);
      const d = P(i + 1, j + 1);
      const s1 = shades[Math.floor(rand() * shades.length)];
      const s2 = shades[Math.floor(rand() * shades.length)];
      const tri = (p: [number, number][], fill: string) =>
        `<path d="M${p.map(([x, y]) => `${f(x)} ${f(y)}`).join("L")}Z" fill="${fill}"/>`;
      tris += tri([a, b, d], s1) + tri([a, d, c], s2);
      if (rand() < 0.45) {
        veins += `M${f(a[0])} ${f(a[1])}L${f(d[0])} ${f(d[1])}`;
      }
      if (rand() < 0.3) {
        veins += `M${f(a[0])} ${f(a[1])}L${f(b[0])} ${f(b[1])}`;
      }
    }
  }
  const defs = `
    <linearGradient id="og" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#ffd27a"/>
      <stop offset=".5" stop-color="#e7a6ff"/>
      <stop offset="1" stop-color="#ffd27a"/>
    </linearGradient>
    <filter id="ob" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="2.5"/></filter>`;
  const crown = (x: number, y: number, sc: number) => `
    <g transform="translate(${x} ${y}) scale(${sc})">
      <path d="M-30 18l-6-34 16 14 14-26 14 26 16-14-6 34z" fill="#e7a6ff" opacity=".35" filter="url(#ob)"/>
      <path d="M-30 18l-6-34 16 14 14-26 14 26 16-14-6 34z" fill="#16131c" stroke="url(#og)" stroke-width="4" stroke-linejoin="round"/>
      <rect x="-30" y="21" width="60" height="8" rx="2" fill="url(#og)"/>
      <circle cx="0" cy="-2" r="4" fill="#e7a6ff"/>
    </g>`;
  const body = `
    ${tris}
    <path d="${veins}" fill="none" stroke="#e7a6ff" stroke-width="5" opacity=".25" filter="url(#ob)"/>
    <path d="${veins}" fill="none" stroke="url(#og)" stroke-width="1.5" opacity=".7"/>
    ${crown(128, 128, 1)}${crown(0, 0, 0.6)}`;
  return { tile: T, defs, bg: "#121016", body, overlay: grain("g", 0.2) };
}

function plasmaRift(): Design {
  const T = 512;
  const rand = rng(71);
  let clouds = "";
  for (let i = 0; i < 9; i++) {
    clouds += `<circle cx="${f(rand() * T)}" cy="${f(rand() * T)}" r="${f(70 + rand() * 90)}" fill="${rand() < 0.5 ? "#5b1a8f" : "#2e0d55"}" opacity="${f(0.35 + rand() * 0.3)}"/>`;
  }
  // Main bolts run edge to edge and leave at the same point they enter, so
  // they continue unbroken into the next repeat.
  let bolts = "";
  const starts: [number, number, number, number][] = [
    [140, 0, 140, T],
    [360, 0, 360, T],
    [0, 280, T, 280],
  ];
  for (const [x0, y0, x1, y1] of starts) {
    bolts += crack(rand, x0, y0, x1, y1, 14, 60);
  }
  let branches = "";
  for (let i = 0; i < 10; i++) {
    const x = rand() * T;
    const y = rand() * T;
    branches += crack(
      rand,
      x,
      y,
      x + (rand() - 0.5) * 120,
      y + (rand() - 0.5) * 120,
      5,
      26,
    );
  }
  let motes = "";
  for (let i = 0; i < 60; i++) {
    motes += `<circle cx="${f(rand() * T)}" cy="${f(rand() * T)}" r="${f(1 + rand() * 2.4)}" opacity="${f(0.4 + rand() * 0.6)}"/>`;
  }
  const defs = `
    <filter id="soft" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="36"/></filter>
    <filter id="pg" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="7"/></filter>`;
  const body = `
    <g filter="url(#soft)">${clouds}</g>
    <path d="${bolts}" fill="none" stroke="#c447ff" stroke-width="20" stroke-linejoin="round" filter="url(#pg)" opacity=".9"/>
    <path d="${branches}" fill="none" stroke="#c447ff" stroke-width="9" stroke-linejoin="round" filter="url(#pg)" opacity=".7"/>
    <path d="${bolts}" fill="none" stroke="#f0a8ff" stroke-width="6" stroke-linejoin="round"/>
    <path d="${branches}" fill="none" stroke="#e18bff" stroke-width="2.5" stroke-linejoin="round"/>
    <path d="${bolts}" fill="none" stroke="#fff4ff" stroke-width="2" stroke-linejoin="round"/>
    <g fill="#f6d2ff">${motes}</g>`;
  return { tile: T, defs, bg: "#12051f", body, overlay: grain("g", 0.2) };
}

function sovereignAurum(): Design {
  const T = 256;
  // Diamond lattice (lines x+y and x-y every 128 px); a quilted, embossed
  // gold cushion in each diamond, crowns and radiant stars alternating.
  const centers: [number, number, "crown" | "star"][] = [
    [64, 0, "crown"],
    [192, 0, "crown"],
    [0, 64, "star"],
    [128, 64, "star"],
    [256, 64, "star"],
    [64, 128, "crown"],
    [192, 128, "crown"],
    [0, 192, "star"],
    [128, 192, "star"],
    [256, 192, "star"],
    [64, 256, "crown"],
    [192, 256, "crown"],
  ];
  const cushions = centers
    .map(
      ([x, y]) =>
        `<path d="M${x} ${y - 62}L${x + 62} ${y}L${x} ${y + 62}L${x - 62} ${y}Z" fill="url(#cushion)"/>`,
    )
    .join("");
  const crown = (x: number, y: number) => `
    <g transform="translate(${x} ${y})">
      <path d="M-24 14l-5-28 13 11 16-22 16 22 13-11-5 28z" fill="#5a3a05" transform="translate(1.5 2)"/>
      <path d="M-24 14l-5-28 13 11 16-22 16 22 13-11-5 28z" fill="url(#gold)" stroke="#7a5208" stroke-width="2" stroke-linejoin="round"/>
      <rect x="-25" y="16" width="50" height="7" rx="2" fill="url(#gold)" stroke="#7a5208" stroke-width="1.5"/>
      <circle cx="0" cy="-27" r="3.5" fill="#fff4c2"/>
      <circle cx="-29" cy="-16" r="2.5" fill="#fff4c2"/>
      <circle cx="29" cy="-16" r="2.5" fill="#fff4c2"/>
      <circle cx="0" cy="4" r="3.5" fill="#b3122e" stroke="#fff0a8" stroke-width="1"/>
    </g>`;
  const radiant = (x: number, y: number) => `
    <g transform="translate(${x} ${y})">
      <path d="${star(1.5, 2, 26, 7, 8)}" fill="#5a3a05"/>
      <path d="${star(0, 0, 26, 7, 8)}" fill="url(#gold)" stroke="#7a5208" stroke-width="1.5" stroke-linejoin="round"/>
      <circle r="6" fill="#fff6d0"/>
    </g>`;
  const motifs = centers
    .map(([x, y, k]) => (k === "crown" ? crown(x, y) : radiant(x, y)))
    .join("");
  // Lattice lines: dark groove + highlight edge (embossed).
  let lattice = "";
  for (let k = -1; k <= 3; k++) {
    const c = k * 128;
    lattice += `M${c} 0L${c + T} ${T}M${c} 0L${c - T} ${T}`;
  }
  const sparkles = [
    [100, 40],
    [30, 120],
    [226, 100],
    [160, 236],
    [96, 170],
  ]
    .map(
      ([x, y]) =>
        `<path d="${star(x, y, 9, 1.6, 4)}" fill="#fffbe6"/><circle cx="${x}" cy="${y}" r="2.2" fill="#ffffff"/>`,
    )
    .join("");
  const defs = `
    <radialGradient id="cushion" cx=".42" cy=".38" r=".62">
      <stop offset="0" stop-color="#ffe58a"/>
      <stop offset=".45" stop-color="#f2be3c"/>
      <stop offset=".85" stop-color="#c98d16"/>
      <stop offset="1" stop-color="#a26c0c"/>
    </radialGradient>
    <linearGradient id="gold" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#fffbe0"/>
      <stop offset=".3" stop-color="#ffe17a"/>
      <stop offset=".65" stop-color="#e3a21a"/>
      <stop offset="1" stop-color="#fff0a8"/>
    </linearGradient>`;
  const body = `
    ${cushions}
    <path d="${lattice}" stroke="#6b4505" stroke-width="5"/>
    <path d="${lattice}" stroke="#fff2b8" stroke-width="1.5" transform="translate(0 2.5)" opacity=".85"/>
    ${motifs}
    ${sparkles}`;
  return { tile: T, defs, bg: "#b98516", body, overlay: grain("g", 0.22) };
}

// --- ranked progression rewards ---------------------------------------------------

function trenchLine(): Design {
  const T = 256;
  const rand = rng(83);
  const layers: [string, number, number][] = [
    ["#6f553c", 9, 30],
    ["#4a3626", 9, 24],
  ];
  let body = "";
  for (const [color, count, size] of layers) {
    let d = "";
    for (let i = 0; i < count; i++) {
      d += blob(rand, rand() * T, rand() * T, size * (0.7 + rand() * 0.6), 1.6);
    }
    body += `<path d="${d}" fill="${color}"/>`;
  }
  // Zigzag trenches, period 64 so they continue into the next repeat.
  const zig = (y: number) => {
    let d = `M-64 ${y}`;
    for (let x = -32; x <= T + 64; x += 32) {
      d += `L${x} ${y + ((x / 32) % 2 === 0 ? 0 : -22)}`;
    }
    return d;
  };
  for (const y of [104, 232]) {
    body += `<path d="${zig(y)}" fill="none" stroke="#2b1e13" stroke-width="20" stroke-linejoin="round"/>`;
    body += `<path d="${zig(y - 11)}" fill="none" stroke="#8a6a49" stroke-width="3" stroke-linejoin="round"/>`;
    // Sandbags along the parapet.
    for (let x = 0; x < T; x += 22) {
      body += `<rect x="${x}" y="${y + 14}" width="20" height="9" rx="4.5" fill="#b9a06e" stroke="#6b5434" stroke-width="1.5"/>`;
    }
  }
  // Barbed wire.
  for (const y of [40, 168]) {
    body += `<path d="M0 ${y}H${T}" stroke="#cfc6b0" stroke-width="1.6"/>`;
    for (let x = 8; x < T; x += 32) {
      body += `<path d="M${x - 4} ${y - 4}l8 8M${x + 4} ${y - 4}l-8 8" stroke="#cfc6b0" stroke-width="1.6"/>`;
    }
  }
  return { tile: T, bg: "#5a4330", body, overlay: grain("g", 0.35) };
}

function nightVision(): Design {
  const T = 256;
  const rand = rng(97);
  let grid = "";
  for (let k = 0; k < T; k += 32) grid += `M${k} 0V${T}M0 ${k}H${T}`;
  let blips = "";
  for (let i = 0; i < 14; i++) {
    blips += `<circle cx="${f(rand() * T)}" cy="${f(rand() * T)}" r="${f(1.2 + rand() * 1.8)}"/>`;
  }
  const reticle = (x: number, y: number, r: number) => `
    <g transform="translate(${x} ${y})">
      <circle r="${r}" fill="none" stroke="#5dff86" stroke-width="7" filter="url(#nvg)" opacity=".55"/>
      <circle r="${r}" fill="none" stroke="#a4ffb8" stroke-width="2.5"/>
      <path d="M0 ${-r - 14}V${-r + 10}M0 ${r - 10}V${r + 14}M${-r - 14} 0H${-r + 10}M${r - 10} 0H${r + 14}" stroke="#a4ffb8" stroke-width="2.5"/>
      <circle r="3.5" fill="#d6ffe0"/>
    </g>`;
  const defs = `
    <filter id="nvg" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="4"/></filter>
    <pattern id="scan" width="4" height="4" patternUnits="userSpaceOnUse">
      <rect width="4" height="1.2" fill="#7dff9b" opacity=".07"/>
    </pattern>`;
  const body = `
    <path d="${grid}" stroke="#1d5f33" stroke-width="1.5"/>
    <path d="M0 0H${T}M0 0V${T}" stroke="#2c8a4b" stroke-width="2"/>
    ${reticle(128, 128, 34)}
    ${reticle(0, 0, 16)}
    <g fill="#7dff9b" opacity=".8">${blips}</g>
    <g fill="#7dff9b" font-family="monospace" font-size="13" opacity=".75">
      <text x="148" y="60">NV-2</text><text x="40" y="214">+04</text>
    </g>`;
  return {
    tile: T,
    defs,
    bg: "#06180c",
    body,
    overlay: `<rect width="${SIZE}" height="${SIZE}" fill="url(#scan)"/>${grain("g", 0.25)}`,
  };
}

function hazardChevron(): Design {
  const T = 256;
  // Diagonal stripes in two bands, 32 px apart along x so they wrap.
  const band = (y: number, h: number) => {
    let d = "";
    for (let k = -3; k <= T / 32 + 1; k++) {
      const x = k * 32;
      d += `M${x} ${y}h16l${h} ${h}h-16z`;
    }
    return `<rect x="0" y="${y}" width="${T}" height="${h}" fill="#16140f"/><path d="${d}" fill="#f5c400"/>
      <path d="M0 ${y}H${T}M0 ${y + h}H${T}" stroke="#0c0b08" stroke-width="4"/>`;
  };
  const chevron = (x: number, y: number) => `
    <g transform="translate(${x} ${y})" stroke="#0c0b08" stroke-width="3" stroke-linejoin="round">
      <path d="M-34 14l34-24 34 24v-16L0-26-34-2z" fill="#f5c400"/>
      <path d="M-34 34l34-24 34 24v-12L0-2-34 22z" fill="#f5c400" opacity=".7"/>
    </g>`;
  const bolts = [
    [40, 64],
    [216, 64],
    [104, 192],
    [152, 192],
  ]
    .map(([x, y]) => `<circle cx="${x}" cy="${y}" r="4" fill="#8a8370"/>`)
    .join("");
  const body = `
    ${band(0, 36)}${band(128, 36)}
    ${chevron(128, 76)}${chevron(0, 204)}${chevron(256, 204)}
    ${bolts}`;
  return { tile: T, bg: "#24221c", body, overlay: grain("g", 0.3) };
}

function marinePixel(): Design {
  const T = 256;
  const rand = rng(109);
  const colors = ["#16233d", "#24406b", "#3b6aa3", "#0d1628"];
  let body = "";
  for (let y = 0; y < T; y += 32) {
    for (let x = 0; x < T; x += 32) {
      body += `<rect x="${x}" y="${y}" width="32" height="32" fill="${colors[Math.floor(rand() * colors.length)]}"/>`;
    }
  }
  for (let y = 0; y < T; y += 16) {
    for (let x = 0; x < T; x += 16) {
      if (rand() < 0.45) {
        body += `<rect x="${x}" y="${y}" width="16" height="16" fill="${colors[Math.floor(rand() * colors.length)]}"/>`;
      }
    }
  }
  const anchor = (x: number, y: number) => `
    <g transform="translate(${x} ${y})" fill="none" stroke="#9cc4ef" stroke-linecap="round" opacity=".9">
      <circle r="26" fill="#0d1628" fill-opacity=".85" stroke-width="3"/>
      <path d="M0-12v26M-12 4c3 10 21 10 24 0M-7-8h14" stroke-width="3.5"/>
      <circle cy="-15" r="3" stroke-width="2.5"/>
    </g>`;
  body += anchor(128, 128);
  return { tile: T, bg: "#1b2d4d", body, overlay: grain("g", 0.2) };
}

function radarSweep(): Design {
  const T = 256;
  const rand = rng(127);
  let blips = "";
  for (let i = 0; i < 10; i++) {
    const r = 2 + rand() * 2.5;
    blips += `<circle cx="${f(rand() * T)}" cy="${f(rand() * T)}" r="${f(r)}" fill="#a8fff1"/><circle cx="${f(rand() * T)}" cy="${f(rand() * T)}" r="1.4" fill="#5ef2dc" opacity=".6"/>`;
  }
  const scope = (x: number, y: number) => `
    <g transform="translate(${x} ${y})" fill="none">
      <circle r="34" stroke="#1fa39a" stroke-width="2"/>
      <circle r="68" stroke="#1fa39a" stroke-width="2"/>
      <circle r="102" stroke="#178f87" stroke-width="1.5" opacity=".7"/>
      <path d="M0 0L100 0A100 100 0 0 0 70.7-70.7z" fill="url(#beam)" stroke="none"/>
      <path d="M0 0H100" stroke="#a8fff1" stroke-width="2.5"/>
      <circle r="4" fill="#a8fff1" stroke="none"/>
    </g>`;
  const defs = `
    <linearGradient id="beam" x1="0" y1="1" x2=".5" y2="0">
      <stop offset="0" stop-color="#5ef2dc" stop-opacity=".55"/>
      <stop offset="1" stop-color="#5ef2dc" stop-opacity="0"/>
    </linearGradient>`;
  const body = `
    <path d="M0 128H${T}M128 0V${T}" stroke="#12605c" stroke-width="1.5"/>
    ${scope(128, 128)}
    <g opacity=".55">${scope(0, 0)}</g>
    ${blips}`;
  return { tile: T, defs, bg: "#052224", body, overlay: grain("g", 0.22) };
}

function infernoVanguard(): Design {
  const T = 512;
  const rand = rng(131);
  let clouds = "";
  for (let i = 0; i < 10; i++) {
    clouds += `<circle cx="${f(rand() * T)}" cy="${f(rand() * T)}" r="${f(60 + rand() * 90)}" fill="${rand() < 0.5 ? "#7a1406" : "#3a0906"}" opacity="${f(0.35 + rand() * 0.35)}"/>`;
  }
  // Lava seams run edge to edge and leave where they enter (seamless).
  let seams = "";
  const lines: [number, number, number, number][] = [
    [90, 0, 90, T],
    [330, 0, 330, T],
    [0, 150, T, 150],
    [0, 400, T, 400],
  ];
  for (const [x0, y0, x1, y1] of lines)
    seams += crack(rand, x0, y0, x1, y1, 12, 46);
  let branches = "";
  for (let i = 0; i < 12; i++) {
    const x = rand() * T;
    const y = rand() * T;
    branches += crack(
      rand,
      x,
      y,
      x + (rand() - 0.5) * 110,
      y + (rand() - 0.5) * 110,
      5,
      22,
    );
  }
  let embers = "";
  for (let i = 0; i < 70; i++) {
    embers += `<circle cx="${f(rand() * T)}" cy="${f(rand() * T)}" r="${f(1 + rand() * 2.6)}" opacity="${f(0.45 + rand() * 0.55)}"/>`;
  }
  const crest = (x: number, y: number, sc: number) => `
    <g transform="translate(${x} ${y}) scale(${sc})">
      <path d="M0-58c14 18 40 30 40 62 0 26-18 42-40 52-22-10-40-26-40-52 0-32 26-44 40-62z" fill="url(#fire)" filter="url(#ig)" opacity=".85"/>
      <path d="M0-40l34 17v26c0 22-14 36-34 44-20-8-34-22-34-44v-26z" fill="url(#plate)" stroke="#ff4d2e" stroke-width="4"/>
      <path d="M-22 18l22-16 22 16v-12L0-10-22 6z" fill="url(#fire)"/>
      <path d="M-22-2l22-16 22 16v-11L0-29-22-13z" fill="url(#fire)" opacity=".8"/>
    </g>`;
  const defs = `
    <filter id="soft" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="34"/></filter>
    <filter id="ig" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="7"/></filter>
    <linearGradient id="fire" x1="0" y1="1" x2="0" y2="0">
      <stop offset="0" stop-color="#ff2d2d"/>
      <stop offset=".55" stop-color="#ff6a1f"/>
      <stop offset="1" stop-color="#ffd2a1"/>
    </linearGradient>
    <linearGradient id="plate" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#3a0d0a"/>
      <stop offset="1" stop-color="#160505"/>
    </linearGradient>`;
  const body = `
    <g filter="url(#soft)">${clouds}</g>
    <path d="${seams}" fill="none" stroke="#ff3b1f" stroke-width="20" stroke-linejoin="round" filter="url(#ig)" opacity=".9"/>
    <path d="${branches}" fill="none" stroke="#ff3b1f" stroke-width="9" stroke-linejoin="round" filter="url(#ig)" opacity=".75"/>
    <path d="${seams}" fill="none" stroke="#ff8a3d" stroke-width="6" stroke-linejoin="round"/>
    <path d="${branches}" fill="none" stroke="#ff7a2e" stroke-width="2.5" stroke-linejoin="round"/>
    <path d="${seams}" fill="none" stroke="#fff0d6" stroke-width="1.8" stroke-linejoin="round"/>
    <g fill="#ffb27a">${embers}</g>
    ${crest(210, 275, 1)}${crest(460, 40, 0.7)}`;
  return { tile: T, defs, bg: "#1a0705", body, overlay: grain("g", 0.2) };
}

const DESIGNS: Record<TestSkinId, () => Design> = {
  field_olive: fieldOlive,
  arctic_grid: arcticGrid,
  desert_ops: desertOps,
  harbor_steel: harborSteel,
  void_sentinel: voidSentinel,
  neon_frontline: neonFrontline,
  obsidian_crown: obsidianCrown,
  plasma_rift: plasmaRift,
  sovereign_aurum: sovereignAurum,
  trench_line: trenchLine,
  night_vision: nightVision,
  hazard_chevron: hazardChevron,
  marine_pixel: marinePixel,
  radar_sweep: radarSweep,
  inferno_vanguard: infernoVanguard,
};

// --- main ----------------------------------------------------------------------

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "resources/images/skins/test");
mkdirSync(outDir, { recursive: true });

const args = process.argv.slice(2);
const keepSvg = args.includes("--svg");
const only = args.filter((a) => !a.startsWith("--"));
const ids = TEST_SKIN_IDS.filter(
  (id) => only.length === 0 || only.includes(id),
);

const browser = await webkit.launch();
try {
  const page = await browser.newPage({
    viewport: { width: SIZE, height: SIZE },
    deviceScaleFactor: 1,
  });
  for (const id of ids) {
    const svgText = compose(id, DESIGNS[id]());
    if (keepSvg) writeFileSync(join(outDir, `${id}.svg`), svgText);
    await page.setContent(
      `<!doctype html><html><body style="margin:0;background:#000">${svgText}</body></html>`,
    );
    const png = await page.locator("svg").first().screenshot({ type: "png" });
    writeFileSync(join(outDir, `${id}.png`), png);
    console.log(`wrote resources/images/skins/test/${id}.png`);
  }
} finally {
  await browser.close();
}
