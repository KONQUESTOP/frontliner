import { PARTY_SLOT_COLORS } from "@openfront/shared/party/PartySchemas";
import {
  PARTY_CHANGED_EVENT,
  partySize,
  type PartyView,
} from "../party/PartyState";

// <home-backdrop>: the front page's living war map, behind the menu
// (index.html, #hex-grid). A dark ocean with a handful of islands, drawn on
// a coarse grid in the game's own top-down look: nations fill their islands
// with coloured territory and glowing borders, push into each other along
// land fronts (flashing cells), and send transport ships across the water
// that land and open a beachhead on another coast. Warships patrol with
// V-shaped wakes and shell enemy transports and shores; once in a while a
// missile arcs across and lands with a soft flash. The water moves: depth
// shading, swell lines rolling in toward the coasts, a faint tactical grid
// and radar pulses from the capitals. After a while the map fades out and a
// new one is drawn. When the player is in a party, four of the nations wear
// the party's slot colours.
//
// Cheap on purpose: one cell per CELL_PX CSS px simulated on the CPU into an
// ImageData, scaled up crisp (plus a soft bloom: border cells on a second
// grid-sized canvas, halved and scaled back up smoothed and screened over the
// map in the same canvas; no CSS filter or blend layer to recomposite every
// frame), ships and shots drawn as a few vector shapes, at most 30 fps. Paused while the tab is hidden, in game
// (body.in-game) and on low effects (it keeps playing behind inline pages:
// owner's choice)
// (html[data-fx=low]); a single still frame under reduced motion. Plain 2D
// canvas, no WebGL, no image assets.

const CELL_PX = 7;
const MAX_DPR = 1.5;
const FRAME_MS = 1000 / 30;
const NATIONS_MIN = 5;
const NATIONS_MAX = 6;
/** Frames before the map fades and a new one is drawn. */
const ROUND_FRAMES = 30 * 95;
const FADE_FRAMES = 30 * 1.6;
/** Simulated frames before the first paint, so it opens mid-war. */
const WARMUP_FRAMES = 360;
const STILL_FRAMES = 420;
/** Longest stretch of warm-up per task, so it never blocks a frame. */
const WARM_SLICE_MS = 8;
const LAND_SHARE = 0.34;
const MAX_DEPTH = 40;
const TRAIL_LEN = 26;

const VIVID = [
  "#22d3ee",
  "#a78bfa",
  "#f472b6",
  "#fb923c",
  "#4ade80",
  "#facc15",
  "#60a5fa",
  "#f87171",
  "#2dd4bf",
  "#e879f9",
];

const WATER = 0;
const FREE = 1;
/** Owner codes: 0 water, 1 free land, 2 + n nation n. */
const NATION0 = 2;

type RGB = [number, number, number];

function hexRgb(hex: string): RGB {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function shuffle<T>(a: T[]): T[] {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function rgba(c: RGB, a: number): string {
  return `rgb(${c[0]} ${c[1]} ${c[2]} / ${a.toFixed(3)})`;
}

interface Nation {
  color: RGB;
  /** Cells claimed per frame while growing (fractional carried). */
  rate: number;
  carry: number;
  frontier: number[];
  capital: number;
  size: number;
  /** Radar pulse phase offset, in frames. */
  phase: number;
}

interface Raid {
  attacker: number;
  /** Owner code being taken (a nation, or FREE for a beachhead). */
  victim: number;
  queue: number[];
  left: number;
}

interface Pt {
  x: number;
  y: number;
}

interface Ship {
  war: boolean;
  nation: number;
  /** Waypoints, in cell units (cell centres). */
  pts: Pt[];
  seg: number;
  x: number;
  y: number;
  heading: number;
  speed: number;
  trail: { x: number; y: number; h: number }[];
  /** Transport: the land cell it lands on. */
  landing: number;
  /** Warship: frames until it may fire again. */
  cool: number;
  /** Frames since spawn, for fading in. */
  age: number;
  sunk: boolean;
}

interface Shell {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  t: number;
  dur: number;
  color: RGB;
  ship: Ship | null;
  cell: number;
}

interface Missile {
  nation: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  arc: number;
  t: number;
  dur: number;
  cell: number;
}

interface Boom {
  x: number;
  y: number;
  t: number;
  dur: number;
  r: number;
  color: RGB;
  /** A big soft flash (missile) rather than a small ring. */
  big: boolean;
}

const ElementBase: typeof HTMLElement =
  typeof HTMLElement === "undefined"
    ? (class {} as unknown as typeof HTMLElement)
    : HTMLElement;

export class HomeBackdrop extends ElementBase {
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private off: HTMLCanvasElement | null = null;
  private offCtx: CanvasRenderingContext2D | null = null;
  /** The glow at half the grid's resolution: scaled up, it reads as a blur. */
  private bloom: HTMLCanvasElement | null = null;
  private bloomCtx: CanvasRenderingContext2D | null = null;
  private glowOff: HTMLCanvasElement | null = null;
  private glowOffCtx: CanvasRenderingContext2D | null = null;
  private img: ImageData | null = null;
  private glowImg: ImageData | null = null;

  private w = 0;
  private h = 0;
  /** Device px per CSS px. */
  private scale = 1;
  private owner = new Uint8Array(0);
  /** Water: cells to the nearest land (1 = shore), capped. Land: 0. */
  private depth = new Uint8Array(0);
  /** 0..1 flash per cell, decays every frame. */
  private flash = new Float32Array(0);
  /** Static per-cell shade jitter, so land isn't flat. */
  private grain = new Uint8Array(0);
  /** Water cells next to land (where ships launch and land). */
  private shore: number[] = [];
  private nations: Nation[] = [];
  private raids: Raid[] = [];
  private ships: Ship[] = [];
  private shells: Shell[] = [];
  private missiles: Missile[] = [];
  private booms: Boom[] = [];
  private landCells = 0;
  private fade = 0;
  private fadeIn = 0;
  private frame = 0;
  private partyColors: readonly string[] | null = null;

  // BFS scratch, reused between searches.
  private prev = new Int32Array(0);
  private seen = new Uint32Array(0);
  private stamp = 0;
  private queueBuf = new Int32Array(0);
  // Per-frame wave tables.
  private waveX = new Float32Array(0);
  private waveY = new Float32Array(0);
  private waveD = new Float32Array(0);

  private raf = 0;
  private lastTick = 0;
  /** Warm-up frames still to simulate before the round is shown. */
  private warmLeft = 0;
  private warmTimer: ReturnType<typeof setTimeout> | null = null;
  private setupTimer: ReturnType<typeof setTimeout> | null = null;
  private resizeTimer: ReturnType<typeof setTimeout> | null = null;
  /** The grid no longer matches the box (resized while off screen). */
  private stale = false;
  private observers: MutationObserver[] = [];
  /**
   * Re-grids when this element's box changes, not only on window resize:
   * in dev the stylesheet can land after the element connects, when it is
   * still an inline box a canvas tall, and a grid sized from that drew each
   * cell as a tall vertical band.
   */
  private sizeObserver: ResizeObserver | null = null;
  private reducedMotion: MediaQueryList | null = null;

  connectedCallback(): void {
    if (this.canvas === null) {
      this.bloom = document.createElement("canvas");
      this.bloomCtx = this.bloom.getContext("2d");
      this.canvas = document.createElement("canvas");
      this.canvas.className = "home-backdrop-canvas";
      this.canvas.setAttribute("aria-hidden", "true");
      this.ctx = this.canvas.getContext("2d");
      this.appendChild(this.canvas);
      this.off = document.createElement("canvas");
      this.offCtx = this.off.getContext("2d");
      this.glowOff = document.createElement("canvas");
      this.glowOffCtx = this.glowOff.getContext("2d");
    }
    window.addEventListener("resize", this.onResize);
    document.addEventListener("visibilitychange", this.sync);
    document.addEventListener(PARTY_CHANGED_EVENT, this.onParty);
    const body = new MutationObserver(this.sync);
    body.observe(document.body, {
      attributes: true,
      attributeFilter: ["class"],
    });
    const root = new MutationObserver(this.sync);
    root.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-fx"],
    });
    this.observers = [body, root];
    if (typeof ResizeObserver !== "undefined") {
      this.sizeObserver = new ResizeObserver(() => this.onResize());
      this.sizeObserver.observe(this);
    }
    this.partyColors = partySize() >= 2 ? PARTY_SLOT_COLORS : null;
    this.reducedMotion = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    );
    this.reducedMotion?.addEventListener?.("change", this.onMotionPref);
    // Built in a task of its own, after the one that connects the page: the
    // menu's first frame shouldn't wait on the map.
    this.stale = true;
    this.setupTimer ??= setTimeout(() => {
      this.setupTimer = null;
      if (!this.isConnected) return;
      if (this.stale) this.setup();
      this.sync();
    }, 0);
  }

  disconnectedCallback(): void {
    window.removeEventListener("resize", this.onResize);
    document.removeEventListener("visibilitychange", this.sync);
    document.removeEventListener(PARTY_CHANGED_EVENT, this.onParty);
    for (const o of this.observers) o.disconnect();
    this.observers = [];
    this.sizeObserver?.disconnect();
    this.sizeObserver = null;
    this.reducedMotion?.removeEventListener?.("change", this.onMotionPref);
    this.stop();
    this.cancelWarm();
    if (this.setupTimer !== null) clearTimeout(this.setupTimer);
    this.setupTimer = null;
    if (this.resizeTimer !== null) clearTimeout(this.resizeTimer);
  }

  // ---- Lifecycle ---------------------------------------------------------

  private still(): boolean {
    return this.reducedMotion?.matches === true;
  }

  private lowFx(): boolean {
    return document.documentElement.dataset.fx === "low";
  }

  private paused(): boolean {
    const cls = document.body.classList;
    return document.hidden || cls.contains("in-game") || this.lowFx();
  }

  /**
   * Stops or starts the loop. A pause keeps the last frame on the canvas, so
   * it doesn't repaint (body's class changes often in game); a grid change
   * that came in while hidden or in game is applied on the way back.
   */
  private sync = (): void => {
    if (this.still() || this.paused()) {
      this.stop();
      if (this.stale && !this.offscreen()) this.setup();
      return;
    }
    if (this.stale) this.setup();
    this.run();
  };

  /** Not on screen at all: no point re-gridding now. */
  private offscreen(): boolean {
    return document.hidden || document.body.classList.contains("in-game");
  }

  private onMotionPref = (): void => {
    this.setup();
    this.sync();
  };

  private onResize = (): void => {
    if (this.resizeTimer !== null) clearTimeout(this.resizeTimer);
    this.resizeTimer = setTimeout(() => {
      this.resizeTimer = null;
      const { cw, ch } = this.gridSize();
      if (cw !== this.w || ch !== this.h) {
        if (this.offscreen()) this.stale = true;
        else this.setup();
      } else this.sizeCanvas();
    }, 200);
  };

  private onParty = (e: Event): void => {
    const v = (e as CustomEvent<PartyView | null>).detail;
    const next = v !== null && v.size >= 2 ? PARTY_SLOT_COLORS : null;
    if (next === this.partyColors) return;
    this.partyColors = next;
    this.recolor();
    if (this.still() || this.paused()) this.draw();
  };

  private run(): void {
    if (this.raf !== 0) return;
    const loop = (t: number) => {
      this.raf = requestAnimationFrame(loop);
      if (t - this.lastTick < FRAME_MS - 2) return;
      if (this.warmLeft > 0) return;
      this.lastTick = t;
      this.step();
      this.draw();
    };
    this.raf = requestAnimationFrame(loop);
  }

  private stop(): void {
    if (this.raf !== 0) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  // ---- World -------------------------------------------------------------

  private cssSize(): { vw: number; vh: number } {
    const rect = this.getBoundingClientRect();
    return {
      vw: rect.width || window.innerWidth,
      vh: rect.height || window.innerHeight,
    };
  }

  private gridSize(): { cw: number; ch: number } {
    const { vw, vh } = this.cssSize();
    return {
      cw: Math.max(8, Math.ceil(vw / CELL_PX)),
      ch: Math.max(8, Math.ceil(vh / CELL_PX)),
    };
  }

  private sizeCanvas(): void {
    const c = this.canvas;
    if (c === null) return;
    const dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1);
    const { vw, vh } = this.cssSize();
    const pw = Math.max(1, Math.round(vw * dpr));
    const ph = Math.max(1, Math.round(vh * dpr));
    if (c.width !== pw) c.width = pw;
    if (c.height !== ph) c.height = ph;
    this.scale = pw / vw;
    this.draw();
  }

  private setup(): void {
    this.stale = false;
    const { cw, ch } = this.gridSize();
    this.w = cw;
    this.h = ch;
    const n = cw * ch;
    this.owner = new Uint8Array(n);
    this.depth = new Uint8Array(n);
    this.flash = new Float32Array(n);
    this.grain = new Uint8Array(n);
    this.prev = new Int32Array(n);
    this.seen = new Uint32Array(n);
    this.queueBuf = new Int32Array(n);
    this.stamp = 0;
    this.waveX = new Float32Array(cw);
    this.waveY = new Float32Array(ch);
    this.waveD = new Float32Array(cw + ch);
    if (this.off && this.bloom && this.glowOff) {
      this.off.width = cw;
      this.off.height = ch;
      this.glowOff.width = cw;
      this.glowOff.height = ch;
      this.bloom.width = Math.ceil(cw / 2);
      this.bloom.height = Math.ceil(ch / 2);
      this.img = this.offCtx?.createImageData(cw, ch) ?? null;
      this.glowImg = this.glowOffCtx?.createImageData(cw, ch) ?? null;
    }
    this.newRound();
    this.sizeCanvas();
  }

  /** A fresh map: islands from smoothed noise, then nations and fleets. */
  private newRound(): void {
    const { w, h } = this;
    const n = w * h;
    const owner = this.owner;
    // Value noise: a coarse random lattice, bilinearly smoothed, three
    // octaves.
    const field = new Float32Array(n);
    for (const [step, amp] of [
      [17, 1],
      [7, 0.42],
      [3, 0.16],
    ] as const) {
      const gw = Math.ceil(w / step) + 2;
      const gh = Math.ceil(h / step) + 2;
      const lattice = new Float32Array(gw * gh);
      for (let i = 0; i < lattice.length; i++) lattice[i] = Math.random();
      for (let y = 0; y < h; y++) {
        const fy = y / step;
        const y0 = Math.floor(fy);
        const ty = fy - y0;
        const sy = ty * ty * (3 - 2 * ty);
        for (let x = 0; x < w; x++) {
          const fx = x / step;
          const x0 = Math.floor(fx);
          const tx = fx - x0;
          const sx = tx * tx * (3 - 2 * tx);
          const a = lattice[y0 * gw + x0];
          const b = lattice[y0 * gw + x0 + 1];
          const c = lattice[(y0 + 1) * gw + x0];
          const d = lattice[(y0 + 1) * gw + x0 + 1];
          field[y * w + x] +=
            amp * (a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy);
        }
      }
    }
    // Open sea in the middle, around the squad: sink the land there.
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const dx = (x / w - 0.5) / 0.26;
        const dy = (y / h - 0.54) / 0.3;
        field[y * w + x] -= 0.75 * Math.exp(-(dx * dx + dy * dy));
      }
    }
    const sorted = Float32Array.from(field).sort();
    const cut = sorted[Math.floor(n * (1 - LAND_SHARE))];
    for (let i = 0; i < n; i++) {
      const x = i % w;
      const y = (i / w) | 0;
      const edge = Math.min(x, y, w - 1 - x, h - 1 - y);
      owner[i] = field[i] > cut && edge > 0 ? FREE : WATER;
      this.grain[i] = (Math.random() * 255) | 0;
    }

    // Islands: flood fill; specks under a dozen cells sink.
    const islandOf = new Int32Array(n).fill(-1);
    const islands: number[][] = [];
    for (let i = 0; i < n; i++) {
      if (owner[i] !== FREE || islandOf[i] >= 0) continue;
      const cells: number[] = [];
      const stack = [i];
      islandOf[i] = islands.length;
      while (stack.length > 0) {
        const c = stack.pop()!;
        cells.push(c);
        for (const nb of this.neighbours4(c)) {
          if (owner[nb] === FREE && islandOf[nb] < 0) {
            islandOf[nb] = islands.length;
            stack.push(nb);
          }
        }
      }
      if (cells.length < 12) {
        for (const c of cells) owner[c] = WATER;
        continue;
      }
      islands.push(cells);
    }
    this.landCells = islands.reduce((s, c) => s + c.length, 0);
    this.computeDepth();

    this.flash.fill(0);
    this.raids = [];
    this.ships = [];
    this.shells = [];
    this.missiles = [];
    this.booms = [];
    this.fade = 0;
    this.fadeIn = 0;
    this.frame = 0;

    // Capitals: spread out over the land (best of a few random tries
    // each), inland and clear of the screen edges, so big islands can hold
    // two nations that share a front.
    const count =
      NATIONS_MIN + Math.floor(Math.random() * (NATIONS_MAX - NATIONS_MIN + 1));
    const palette = shuffle([...VIVID]);
    const landList: number[] = [];
    for (const cells of islands) {
      for (const c of cells) {
        const x = c % w;
        const y = (c / w) | 0;
        if (Math.min(x, y, w - 1 - x, h - 1 - y) >= 6) landList.push(c);
      }
    }
    this.nations = [];
    const capitals: number[] = [];
    for (let k = 0; k < count && landList.length > 0; k++) {
      let best = -1;
      let bestD = -1;
      for (let t = 0; t < 50; t++) {
        const c = landList[(Math.random() * landList.length) | 0];
        if (owner[c] !== FREE) continue;
        let d = Infinity;
        for (const o of capitals) {
          const dx = (o % w) - (c % w);
          const dy = ((o / w) | 0) - ((c / w) | 0);
          d = Math.min(d, dx * dx + dy * dy);
        }
        // Inland rather than on the beach.
        d = Math.min(d, 4000) * (0.4 + this.inland(c) * 0.15);
        if (d > bestD) {
          bestD = d;
          best = c;
        }
      }
      if (best < 0) continue;
      capitals.push(best);
      const nation: Nation = {
        color: hexRgb(palette[k % palette.length]),
        // Scaled to the map, so a big screen fills in about as fast.
        rate: (0.8 + Math.random() * 1.4) * Math.max(1, this.landCells / 3500),
        carry: 0,
        frontier: [],
        capital: best,
        size: 0,
        phase: (Math.random() * 90) | 0,
      };
      this.nations.push(nation);
      this.claim(best, this.nations.length - 1);
    }
    this.recolor();

    // Fleets: warships scaled to the screen, round-robin over nations.
    const warships = Math.max(2, Math.min(7, Math.round((w * h) / 4200)));
    for (let k = 0; k < warships && this.nations.length > 0; k++) {
      this.spawnWarship(k % this.nations.length);
    }

    // The warm-up runs in short slices (warmSlice), not here: in one go it
    // was a 40-250 ms task in front of the menu's first frame. Until it is
    // done the loop neither steps nor draws, so the canvas stays on the dark
    // fill (or the faded-out last round), which is what a fade-in starts
    // from anyway.
    this.warmLeft = this.still() || this.lowFx() ? STILL_FRAMES : WARMUP_FRAMES;
    this.scheduleWarm();
  }

  private scheduleWarm(): void {
    if (this.warmTimer !== null || this.warmLeft <= 0) return;
    this.warmTimer = setTimeout(this.warmSlice, 0);
  }

  private cancelWarm(): void {
    if (this.warmTimer !== null) clearTimeout(this.warmTimer);
    this.warmTimer = null;
  }

  private warmSlice = (): void => {
    this.warmTimer = null;
    const until = performance.now() + WARM_SLICE_MS;
    while (this.warmLeft > 0 && performance.now() < until) {
      this.warmLeft--;
      this.step();
    }
    if (this.warmLeft > 0) {
      this.scheduleWarm();
      return;
    }
    // Open on the finished frame, not on a fade-in (the warm-up ran it).
    this.fadeIn = this.still() || this.lowFx() ? 1 : 0;
    this.draw();
  };

  /** How far a land cell is from the sea, roughly (0..4). */
  private inland(c: number): number {
    const { w, h, owner } = this;
    const x = c % w;
    const y = (c / w) | 0;
    let k = 0;
    for (let r = 1; r <= 4; r++) {
      if (
        x - r < 0 ||
        y - r < 0 ||
        x + r >= w ||
        y + r >= h ||
        owner[c - r] === WATER ||
        owner[c + r] === WATER ||
        owner[c - r * w] === WATER ||
        owner[c + r * w] === WATER
      ) {
        break;
      }
      k = r;
    }
    return k;
  }

  private neighbours4(c: number): number[] {
    const { w, h } = this;
    const x = c % w;
    const y = (c / w) | 0;
    const out: number[] = [];
    if (x > 0) out.push(c - 1);
    if (x < w - 1) out.push(c + 1);
    if (y > 0) out.push(c - w);
    if (y < h - 1) out.push(c + w);
    return out;
  }

  /** Distance to land over water (multi-source BFS), and the shore list. */
  private computeDepth(): void {
    const { w, h, owner, depth } = this;
    const n = w * h;
    const q = this.queueBuf;
    let head = 0;
    let tail = 0;
    depth.fill(0);
    for (let i = 0; i < n; i++) {
      if (owner[i] !== WATER) {
        depth[i] = 0;
        q[tail++] = i;
      } else depth[i] = 255;
    }
    while (head < tail) {
      const c = q[head++];
      const d = depth[c];
      if (d >= MAX_DEPTH) continue;
      const x = c % w;
      const y = (c / w) | 0;
      if (x > 0 && depth[c - 1] === 255) {
        depth[c - 1] = d + 1;
        q[tail++] = c - 1;
      }
      if (x < w - 1 && depth[c + 1] === 255) {
        depth[c + 1] = d + 1;
        q[tail++] = c + 1;
      }
      if (y > 0 && depth[c - w] === 255) {
        depth[c - w] = d + 1;
        q[tail++] = c - w;
      }
      if (y < h - 1 && depth[c + w] === 255) {
        depth[c + w] = d + 1;
        q[tail++] = c + w;
      }
    }
    this.shore = [];
    for (let i = 0; i < n; i++) {
      if (depth[i] === 255) depth[i] = MAX_DEPTH;
      if (owner[i] === WATER && depth[i] === 1) this.shore.push(i);
    }
  }

  /** Party colours on the first four nations (others keep theirs). */
  private recolor(): void {
    const party = this.partyColors;
    if (party === null) return;
    for (let k = 0; k < Math.min(party.length, this.nations.length); k++) {
      this.nations[k].color = hexRgb(party[k]);
    }
  }

  private claim(cell: number, nation: number): void {
    const prev = this.owner[cell];
    if (prev >= NATION0) this.nations[prev - NATION0].size--;
    this.owner[cell] = NATION0 + nation;
    const nat = this.nations[nation];
    nat.size++;
    for (const nb of this.neighbours4(cell)) {
      if (this.owner[nb] === FREE) nat.frontier.push(nb);
    }
  }

  /** Back to free land (a missile strike); neighbours may regrow it. */
  private unclaim(cell: number): void {
    const prev = this.owner[cell];
    if (prev < NATION0) return;
    this.nations[prev - NATION0].size--;
    this.owner[cell] = FREE;
    for (const nb of this.neighbours4(cell)) {
      const o = this.owner[nb];
      if (o >= NATION0 && o !== prev)
        this.nations[o - NATION0].frontier.push(cell);
    }
  }

  private grow(): void {
    const owner = this.owner;
    for (let k = 0; k < this.nations.length; k++) {
      const nat = this.nations[k];
      nat.carry += nat.rate;
      while (nat.carry >= 1 && nat.frontier.length > 0) {
        // Random frontier pick (swap-remove): ragged, organic borders.
        const j = (Math.random() * nat.frontier.length) | 0;
        const cell = nat.frontier[j];
        nat.frontier[j] = nat.frontier[nat.frontier.length - 1];
        nat.frontier.pop();
        if (owner[cell] !== FREE) continue;
        this.claim(cell, k);
        nat.carry -= 1;
      }
      if (nat.frontier.length === 0) nat.carry = 0;
    }
  }

  /** Starts a raid: a nation pushes into a neighbour from a shared border. */
  private startRaid(): void {
    const owner = this.owner;
    const n = this.w * this.h;
    for (let t = 0; t < 80; t++) {
      const c = (Math.random() * n) | 0;
      const a = owner[c];
      if (a < NATION0) continue;
      for (const nb of this.neighbours4(c)) {
        const b = owner[nb];
        if (b >= NATION0 && b !== a) {
          // Bigger nations raid harder.
          const size = this.nations[a - NATION0].size;
          const left =
            16 + Math.min(80, (size / 40) | 0) + ((Math.random() * 30) | 0);
          this.raids.push({
            attacker: a - NATION0,
            victim: b,
            queue: [nb],
            left,
          });
          this.flash[c] = 1;
          return;
        }
      }
    }
  }

  private advanceRaids(): void {
    const owner = this.owner;
    const next: Raid[] = [];
    for (const r of this.raids) {
      const code = NATION0 + r.attacker;
      // A few cells per frame, breadth first from the breach.
      let budget = 2 + ((Math.random() * 3) | 0);
      while (budget > 0 && r.left > 0 && r.queue.length > 0) {
        const j = (Math.random() * Math.min(r.queue.length, 6)) | 0;
        const cell = r.queue.splice(j, 1)[0];
        const o = owner[cell];
        if (o !== r.victim || o === code) continue;
        // Never wipe out a nation's capital.
        if (o >= NATION0 && cell === this.nations[o - NATION0].capital) {
          continue;
        }
        this.claim(cell, r.attacker);
        this.flash[cell] = 1;
        budget--;
        r.left--;
        for (const nb of this.neighbours4(cell)) {
          if (owner[nb] === r.victim) r.queue.push(nb);
        }
      }
      if (r.left > 0 && r.queue.length > 0) next.push(r);
    }
    this.raids = next;
  }

  // ---- Ships -------------------------------------------------------------

  /**
   * Breadth-first search over water (8-way) from `start` to the first cell
   * `goal` accepts; the cell path, or null.
   */
  private searchWater(
    start: number,
    goal: (c: number) => boolean,
  ): number[] | null {
    const { w, h, owner, prev, seen, queueBuf: q } = this;
    this.stamp++;
    const s = this.stamp;
    let head = 0;
    let tail = 0;
    q[tail++] = start;
    seen[start] = s;
    prev[start] = -1;
    while (head < tail) {
      const c = q[head++];
      if (c !== start && goal(c)) {
        const path: number[] = [];
        for (let p = c; p !== -1; p = prev[p]) path.push(p);
        return path.reverse();
      }
      const x = c % w;
      const y = (c / w) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if ((dx === 0 && dy === 0) || nx < 0 || nx >= w) continue;
          const nb = ny * w + nx;
          if (seen[nb] === s || owner[nb] !== WATER) continue;
          seen[nb] = s;
          prev[nb] = c;
          q[tail++] = nb;
        }
      }
    }
    return null;
  }

  private clearLine(a: Pt, b: Pt): boolean {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const steps = Math.ceil(Math.hypot(dx, dy) * 2);
    for (let i = 1; i < steps; i++) {
      const x = Math.floor(a.x + (dx * i) / steps);
      const y = Math.floor(a.y + (dy * i) / steps);
      if (this.owner[y * this.w + x] !== WATER) return false;
    }
    return true;
  }

  /** A cell path pulled taut into a few straight legs. */
  private smooth(path: number[]): Pt[] {
    const w = this.w;
    const pts = path.map((c) => ({ x: (c % w) + 0.5, y: ((c / w) | 0) + 0.5 }));
    const out: Pt[] = [pts[0]];
    let i = 0;
    while (i < pts.length - 1) {
      let j = Math.min(pts.length - 1, i + 60);
      while (j > i + 1 && !this.clearLine(pts[i], pts[j])) j--;
      out.push(pts[j]);
      i = j;
    }
    return out;
  }

  private randomShoreOf(nation: number): number {
    const code = NATION0 + nation;
    const shore = this.shore;
    if (shore.length === 0) return -1;
    for (let t = 0; t < 120; t++) {
      const c = shore[(Math.random() * shore.length) | 0];
      if (this.neighbours4(c).some((nb) => this.owner[nb] === code)) return c;
    }
    return -1;
  }

  private newShip(war: boolean, nation: number, pts: Pt[]): Ship {
    const a = pts[0];
    const b = pts[1] ?? a;
    return {
      war,
      nation,
      pts,
      seg: 0,
      x: a.x,
      y: a.y,
      heading: Math.atan2(b.y - a.y, b.x - a.x),
      speed: war ? 0.1 + Math.random() * 0.04 : 0.16 + Math.random() * 0.05,
      trail: [],
      landing: -1,
      cool: 60 + ((Math.random() * 120) | 0),
      age: 0,
      sunk: false,
    };
  }

  /** A patrol leg: somewhere in open water, not hugging the beach. */
  private patrol(from: number): Pt[] | null {
    const n = this.w * this.h;
    let target = -1;
    for (let t = 0; t < 60; t++) {
      const c = (Math.random() * n) | 0;
      const d = this.depth[c];
      if (this.owner[c] === WATER && d >= 3 && d <= 16) {
        target = c;
        break;
      }
    }
    if (target < 0) return null;
    const path = this.searchWater(from, (c) => c === target);
    return path !== null && path.length > 6 ? this.smooth(path) : null;
  }

  private spawnWarship(nation: number): void {
    let start = this.randomShoreOf(nation);
    if (start < 0 && this.shore.length > 0) {
      start = this.shore[(Math.random() * this.shore.length) | 0];
    }
    if (start < 0) return;
    const pts = this.patrol(start);
    if (pts === null) return;
    const ship = this.newShip(true, nation, pts);
    this.ships.push(ship);
  }

  /** A transport from one of the nation's beaches to someone else's. */
  private launchTransport(nation: number): void {
    const start = this.randomShoreOf(nation);
    if (start < 0) return;
    const code = NATION0 + nation;
    const { w, owner } = this;
    const sx = start % w;
    const sy = (start / w) | 0;
    // Pick a landing far enough away to be worth the trip.
    let landing = -1;
    let dest = -1;
    for (let t = 0; t < 80; t++) {
      const c = this.shore[(Math.random() * this.shore.length) | 0];
      const dx = (c % w) - sx;
      const dy = ((c / w) | 0) - sy;
      if (dx * dx + dy * dy < 14 * 14) continue;
      const land = this.neighbours4(c).find(
        (nb) =>
          owner[nb] !== WATER &&
          owner[nb] !== code &&
          !(
            owner[nb] >= NATION0 &&
            this.nations[owner[nb] - NATION0].capital === nb
          ),
      );
      if (land === undefined) continue;
      dest = c;
      landing = land;
      break;
    }
    if (dest < 0) return;
    const path = this.searchWater(start, (c) => c === dest);
    if (path === null || path.length < 8) return;
    const ship = this.newShip(false, nation, this.smooth(path));
    ship.landing = landing;
    this.ships.push(ship);
  }

  private moveShip(s: Ship): void {
    s.age++;
    let left = s.speed;
    while (left > 0 && s.seg < s.pts.length - 1) {
      const b = s.pts[s.seg + 1];
      const dx = b.x - s.x;
      const dy = b.y - s.y;
      const d = Math.hypot(dx, dy);
      if (d <= left) {
        s.x = b.x;
        s.y = b.y;
        s.seg++;
        left -= d;
      } else {
        s.x += (dx / d) * left;
        s.y += (dy / d) * left;
        left = 0;
      }
    }
    const b = s.pts[Math.min(s.seg + 1, s.pts.length - 1)];
    if (b.x !== s.x || b.y !== s.y) {
      const want = Math.atan2(b.y - s.y, b.x - s.x);
      let diff = want - s.heading;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      s.heading += diff * 0.12;
    }
    if (this.frame % 2 === 0) {
      s.trail.unshift({ x: s.x, y: s.y, h: s.heading });
      if (s.trail.length > TRAIL_LEN) s.trail.pop();
    }
  }

  private arrive(s: Ship): void {
    if (!s.war) {
      s.sunk = true;
      const cell = s.landing;
      const o = this.owner[cell];
      const code = NATION0 + s.nation;
      if (o === WATER || o === code || this.nations[s.nation].size === 0) {
        return;
      }
      if (o >= NATION0 && this.nations[o - NATION0].capital === cell) return;
      this.claim(cell, s.nation);
      this.flash[cell] = 1;
      this.raids.push({
        attacker: s.nation,
        victim: o,
        queue: this.neighbours4(cell).filter((nb) => this.owner[nb] === o),
        left: 26 + ((Math.random() * 30) | 0),
      });
      this.booms.push({
        x: (cell % this.w) + 0.5,
        y: ((cell / this.w) | 0) + 0.5,
        t: 0,
        dur: 34,
        r: 4,
        color: this.nations[s.nation].color,
        big: false,
      });
      return;
    }
    const at = Math.floor(s.y) * this.w + Math.floor(s.x);
    const pts = this.patrol(at);
    if (pts === null) {
      s.cool = Math.max(s.cool, 20);
      return;
    }
    s.pts = pts;
    s.seg = 0;
  }

  /** A warship shells an enemy transport in range, or else a hostile shore. */
  private fire(s: Ship): void {
    const range = 20;
    const color = this.nations[s.nation].color;
    let best: Ship | null = null;
    let bestD = range * range;
    for (const o of this.ships) {
      if (o.war || o.sunk || o.nation === s.nation) continue;
      const d = (o.x - s.x) ** 2 + (o.y - s.y) ** 2;
      if (d < bestD) {
        bestD = d;
        best = o;
      }
    }
    if (best !== null) {
      this.shells.push({
        x0: s.x,
        y0: s.y,
        x1: best.x,
        y1: best.y,
        t: 0,
        dur: 16,
        color,
        ship: best,
        cell: -1,
      });
      return;
    }
    const { w } = this;
    for (let t = 0; t < 30; t++) {
      const c = this.shore[(Math.random() * this.shore.length) | 0];
      const cx = (c % w) + 0.5;
      const cy = ((c / w) | 0) + 0.5;
      if ((cx - s.x) ** 2 + (cy - s.y) ** 2 > range * range) continue;
      const land = this.neighbours4(c).find(
        (nb) =>
          this.owner[nb] >= NATION0 && this.owner[nb] !== NATION0 + s.nation,
      );
      if (land === undefined) continue;
      this.shells.push({
        x0: s.x,
        y0: s.y,
        x1: (land % w) + 0.5,
        y1: ((land / w) | 0) + 0.5,
        t: 0,
        dur: 18,
        color,
        ship: null,
        cell: land,
      });
      return;
    }
  }

  private launchMissile(): void {
    const alive = this.nations
      .map((nat, k) => k)
      .filter((k) => this.nations[k].size > 30);
    if (alive.length < 2) return;
    const from = alive[(Math.random() * alive.length) | 0];
    const { w, owner } = this;
    const n = w * this.h;
    for (let t = 0; t < 60; t++) {
      const c = (Math.random() * n) | 0;
      const o = owner[c];
      if (o < NATION0 || o === NATION0 + from) continue;
      const cap = this.nations[from].capital;
      const x0 = (cap % w) + 0.5;
      const y0 = ((cap / w) | 0) + 0.5;
      const x1 = (c % w) + 0.5;
      const y1 = ((c / w) | 0) + 0.5;
      const dist = Math.hypot(x1 - x0, y1 - y0);
      if (dist < 25) continue;
      this.missiles.push({
        nation: from,
        x0,
        y0,
        x1,
        y1,
        arc: 6 + dist * 0.3,
        t: 0,
        dur: Math.round(50 + dist * 0.6),
        cell: c,
      });
      return;
    }
  }

  private impactMissile(m: Missile): void {
    const { w, h } = this;
    const cx = m.cell % w;
    const cy = (m.cell / w) | 0;
    const R = 3.6;
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= w || y >= h) continue;
        const d = Math.hypot(dx, dy);
        if (d > R + Math.random() * 0.8) continue;
        const c = y * w + x;
        const o = this.owner[c];
        if (o === WATER) continue;
        this.flash[c] = 1;
        if (
          o >= NATION0 &&
          o !== NATION0 + m.nation &&
          this.nations[o - NATION0].capital !== c
        ) {
          this.unclaim(c);
        }
      }
    }
    this.booms.push({
      x: m.x1,
      y: m.y1,
      t: 0,
      dur: 60,
      r: 11,
      color: [255, 214, 170],
      big: true,
    });
  }

  private step(): void {
    this.frame++;
    if (this.fadeIn < 1) this.fadeIn = Math.min(1, this.fadeIn + 1 / 45);
    if (this.fade > 0) {
      this.fade++;
      if (this.fade > FADE_FRAMES) this.newRound();
      return;
    }
    this.grow();
    if (this.raids.length < 5 && this.frame > 40 && Math.random() < 0.06) {
      this.startRaid();
    }
    this.advanceRaids();

    // Ships.
    const transports = this.ships.filter((s) => !s.war).length;
    const maxTransports = Math.max(
      2,
      Math.min(5, Math.round((this.w * this.h) / 6000)),
    );
    if (
      transports < maxTransports &&
      this.frame > 20 &&
      Math.random() < 0.05 &&
      this.nations.length > 0
    ) {
      const k = (Math.random() * this.nations.length) | 0;
      if (this.nations[k].size > 0) this.launchTransport(k);
    }
    for (const s of this.ships) {
      if (s.sunk) continue;
      if (this.nations[s.nation].size === 0) {
        s.sunk = true;
        continue;
      }
      this.moveShip(s);
      if (s.seg >= s.pts.length - 1) this.arrive(s);
      if (s.war && --s.cool <= 0) {
        s.cool = 70 + ((Math.random() * 150) | 0);
        this.fire(s);
      }
    }
    this.ships = this.ships.filter((s) => !s.sunk);

    // Shots.
    for (const sh of this.shells) {
      sh.t++;
      if (sh.ship !== null && !sh.ship.sunk) {
        sh.x1 = sh.ship.x;
        sh.y1 = sh.ship.y;
      }
      if (sh.t < sh.dur) continue;
      if (sh.ship !== null && !sh.ship.sunk && Math.random() < 0.55) {
        sh.ship.sunk = true;
        this.booms.push({
          x: sh.x1,
          y: sh.y1,
          t: 0,
          dur: 30,
          r: 3.2,
          color: [255, 190, 120],
          big: false,
        });
      } else {
        if (sh.cell >= 0) this.flash[sh.cell] = 1;
        this.booms.push({
          x: sh.x1,
          y: sh.y1,
          t: 0,
          dur: 18,
          r: 1.8,
          color: [255, 230, 200],
          big: false,
        });
      }
    }
    this.shells = this.shells.filter((sh) => sh.t < sh.dur);
    this.ships = this.ships.filter((s) => !s.sunk);

    if (
      this.missiles.length === 0 &&
      this.frame > 200 &&
      Math.random() < 1 / (30 * 16)
    ) {
      this.launchMissile();
    }
    for (const m of this.missiles) {
      m.t++;
      if (m.t === m.dur) this.impactMissile(m);
    }
    this.missiles = this.missiles.filter((m) => m.t < m.dur);
    for (const b of this.booms) b.t++;
    this.booms = this.booms.filter((b) => b.t < b.dur);

    // Keep the fleets up.
    const warships =
      this.ships.length - this.ships.filter((s) => !s.war).length;
    const wantWar = Math.max(
      2,
      Math.min(7, Math.round((this.w * this.h) / 4200)),
    );
    if (warships < wantWar && Math.random() < 0.01 && this.nations.length > 0) {
      const alive = this.nations
        .map((nat, k) => k)
        .filter((k) => this.nations[k].size > 0);
      if (alive.length > 0) {
        this.spawnWarship(alive[(Math.random() * alive.length) | 0]);
      }
    }

    if (this.frame > ROUND_FRAMES) this.fade = 1;
    const f = this.flash;
    for (let i = 0; i < f.length; i++) {
      if (f[i] > 0) f[i] = Math.max(0, f[i] - 0.04);
    }
  }

  // ---- Paint -------------------------------------------------------------

  private paintCells(): void {
    const img = this.img;
    const glow = this.glowImg;
    if (img === null || glow === null) return;
    const { w, h, owner, flash, grain, depth } = this;
    const px = img.data;
    const gp = glow.data;
    const t = this.frame;
    const wx = this.waveX;
    const wy = this.waveY;
    const wd = this.waveD;
    for (let x = 0; x < w; x++) wx[x] = Math.sin(x * 0.19 + t * 0.05);
    for (let y = 0; y < h; y++) wy[y] = Math.sin(y * 0.23 - t * 0.04);
    for (let k = 0; k < w + h; k++) wd[k] = Math.sin(k * 0.12 + t * 0.033);
    for (let i = 0, p = 0; i < owner.length; i++, p += 4) {
      const o = owner[i];
      const x = i % w;
      const y = (i / w) | 0;
      gp[p + 3] = 0;
      if (o === WATER) {
        const d = depth[i];
        // Shallow teal near the coast, deep navy out at sea.
        const s = Math.min(1, (d - 1) / 13);
        let r = 16 + (5 - 16) * s;
        let g = 74 + (22 - 74) * s;
        let b = 96 + (48 - 96) * s;
        // Caustic shimmer.
        const m = (wx[x] * wy[y] + wd[x + y]) * 0.5;
        const shim = m * (4 + 3 * (1 - s));
        r += shim * 0.4;
        g += shim;
        b += shim * 1.2;
        // Swell lines rolling in toward the coast.
        if (d <= 10) {
          const ph = d * 0.5 + t * 0.03;
          const f = ph - Math.floor(ph);
          if (f < 0.14) {
            const k = (1 - f / 0.14) * (1 - d / 11) * 0.5;
            r += 40 * k;
            g += 110 * k;
            b += 120 * k;
          }
        }
        // Surf on the beach.
        if (d === 1) {
          const k = 0.25 + 0.15 * wd[x + y];
          r += 60 * k;
          g += 120 * k;
          b += 120 * k;
        }
        // Faint tactical grid.
        if (x % 16 === 0 || y % 16 === 0) {
          r += 5;
          g += 11;
          b += 16;
        }
        px[p] = r;
        px[p + 1] = g;
        px[p + 2] = b;
        px[p + 3] = 255;
        continue;
      }
      const gr = grain[i] / 255;
      const coast =
        (x > 0 && owner[i - 1] === WATER) ||
        (x < w - 1 && owner[i + 1] === WATER) ||
        (y > 0 && owner[i - w] === WATER) ||
        (y < h - 1 && owner[i + w] === WATER);
      // Bare land: dark moss, a lighter sand line on the coast.
      let lr = coast ? 112 : 46 + gr * 12;
      let lg = coast ? 116 : 64 + gr * 12;
      let lb = coast ? 92 : 52 + gr * 10;
      const fl = flash[i];
      if (o === FREE) {
        px[p] = lr + fl * (255 - lr);
        px[p + 1] = lg + fl * (255 - lg);
        px[p + 2] = lb + fl * (255 - lb);
        px[p + 3] = 255;
        continue;
      }
      const [cr, cg, cb] = this.nations[o - NATION0].color;
      const border =
        (x > 0 && owner[i - 1] !== o) ||
        (x < w - 1 && owner[i + 1] !== o) ||
        (y > 0 && owner[i - w] !== o) ||
        (y < h - 1 && owner[i + w] !== o);
      if (border) {
        // Bright border, toward white.
        const k = 0.25 + fl * 0.6;
        lr = cr + (255 - cr) * k;
        lg = cg + (255 - cg) * k;
        lb = cb + (255 - cb) * k;
        gp[p] = lr;
        gp[p + 1] = lg;
        gp[p + 2] = lb;
        gp[p + 3] = 255;
      } else {
        // Territory: the nation's colour washed over the land.
        const k = 0.5 + gr * 0.08;
        lr = lr * (1 - k) + cr * k;
        lg = lg * (1 - k) + cg * k;
        lb = lb * (1 - k) + cb * k;
        lr += fl * (255 - lr);
        lg += fl * (255 - lg);
        lb += fl * (255 - lb);
        if (fl > 0.05) {
          gp[p] = 255;
          gp[p + 1] = 255;
          gp[p + 2] = 255;
          gp[p + 3] = fl * 255;
        }
      }
      px[p] = lr;
      px[p + 1] = lg;
      px[p + 2] = lb;
      px[p + 3] = 255;
    }
    // Capitals: a bright core.
    const pulse = 0.5 + 0.5 * Math.sin(t / 9);
    for (const nat of this.nations) {
      if (nat.size === 0) continue;
      const p = nat.capital * 4;
      px[p] = 255;
      px[p + 1] = 255;
      px[p + 2] = 255;
      gp[p] = 255;
      gp[p + 1] = 255;
      gp[p + 2] = 255;
      gp[p + 3] = 150 + pulse * 105;
    }
  }

  private draw(): void {
    const ctx = this.ctx;
    const canvas = this.canvas;
    const off = this.off;
    if (!ctx || !canvas || !off || !this.offCtx || !this.img) return;
    this.paintCells();
    this.offCtx.putImageData(this.img, 0, 0);
    const alpha =
      this.fadeIn *
      (this.fade > 0 ? Math.max(0, 1 - this.fade / FADE_FRAMES) : 1);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#04070f";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const cell = CELL_PX * this.scale;
    const mw = this.w * cell;
    const mh = this.h * cell;
    ctx.globalAlpha = alpha;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(off, 0, 0, mw, mh);

    // Glow: the border cells scaled up smoothed (a tight halo) and from half
    // resolution (a wide one), screened over the map.
    const glow = this.glowOff;
    if (
      glow &&
      this.glowOffCtx &&
      this.glowImg &&
      this.bloom &&
      this.bloomCtx
    ) {
      this.glowOffCtx.putImageData(this.glowImg, 0, 0);
      const b = this.bloomCtx;
      b.clearRect(0, 0, this.bloom.width, this.bloom.height);
      b.imageSmoothingEnabled = true;
      b.drawImage(glow, 0, 0, this.bloom.width, this.bloom.height);
      ctx.imageSmoothingEnabled = true;
      ctx.globalCompositeOperation = "screen";
      ctx.globalAlpha = alpha * 0.45;
      ctx.drawImage(glow, 0, 0, mw, mh);
      ctx.globalAlpha = alpha * 0.7;
      ctx.drawImage(this.bloom, 0, 0, mw, mh);
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = alpha;
    }

    this.drawRadar(ctx, cell);
    for (const s of this.ships) this.drawWake(ctx, s, cell);
    for (const s of this.ships) this.drawShip(ctx, s, cell);
    this.drawShots(ctx, cell);
    ctx.globalAlpha = 1;
    ctx.shadowBlur = 0;
  }

  private drawRadar(ctx: CanvasRenderingContext2D, cell: number): void {
    const a = ctx.globalAlpha;
    ctx.lineWidth = Math.max(1, cell * 0.16);
    for (const nat of this.nations) {
      if (nat.size === 0) continue;
      const ripple = ((this.frame + nat.phase) % 90) / 90;
      const cx = ((nat.capital % this.w) + 0.5) * cell;
      const cy = (((nat.capital / this.w) | 0) + 0.5) * cell;
      ctx.globalAlpha = a * (1 - ripple) * 0.7;
      ctx.strokeStyle = rgba(nat.color, 1);
      ctx.beginPath();
      ctx.arc(cx, cy, cell * (0.8 + ripple * 6), 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = a;
  }

  private drawWake(ctx: CanvasRenderingContext2D, s: Ship, cell: number): void {
    const tr = s.trail;
    if (tr.length < 2) return;
    const a = ctx.globalAlpha;
    const fadeIn = Math.min(1, s.age / 20);
    ctx.lineWidth = Math.max(1, cell * 0.14);
    ctx.lineCap = "round";
    const spread = s.war ? 0.16 : 0.12;
    const prev = { lx: 0, ly: 0, rx: 0, ry: 0, cx: 0, cy: 0 };
    for (let i = 0; i < tr.length; i++) {
      const p = tr[i];
      const nx = -Math.sin(p.h);
      const ny = Math.cos(p.h);
      const off = 0.25 + i * spread;
      const cx = p.x * cell;
      const cy = p.y * cell;
      const lx = cx + nx * off * cell;
      const ly = cy + ny * off * cell;
      const rx = cx - nx * off * cell;
      const ry = cy - ny * off * cell;
      if (i > 0) {
        const k = 1 - i / tr.length;
        ctx.globalAlpha = a * fadeIn * k * 0.6;
        ctx.strokeStyle = "rgb(200 240 255)";
        ctx.beginPath();
        ctx.moveTo(prev.lx, prev.ly);
        ctx.lineTo(lx, ly);
        ctx.moveTo(prev.rx, prev.ry);
        ctx.lineTo(rx, ry);
        ctx.stroke();
        // Churned water straight behind.
        ctx.globalAlpha = a * fadeIn * k * 0.25;
        ctx.beginPath();
        ctx.moveTo(prev.cx, prev.cy);
        ctx.lineTo(cx, cy);
        ctx.stroke();
      }
      prev.lx = lx;
      prev.ly = ly;
      prev.rx = rx;
      prev.ry = ry;
      prev.cx = cx;
      prev.cy = cy;
    }
    ctx.globalAlpha = a;
  }

  private drawShip(ctx: CanvasRenderingContext2D, s: Ship, cell: number): void {
    const a = ctx.globalAlpha;
    const color = this.nations[s.nation].color;
    ctx.save();
    ctx.globalAlpha = a * Math.min(1, s.age / 20);
    ctx.translate(s.x * cell, s.y * cell);
    ctx.rotate(s.heading);
    const L = (s.war ? 1.9 : 1.3) * cell;
    const W = (s.war ? 0.5 : 0.6) * cell;
    ctx.shadowColor = rgba(color, 0.9);
    ctx.shadowBlur = cell * 0.9;
    ctx.fillStyle = rgba(color, 1);
    ctx.strokeStyle = "rgb(255 255 255 / 0.85)";
    ctx.lineWidth = Math.max(1, cell * 0.12);
    ctx.beginPath();
    if (s.war) {
      // Long hull with a pointed bow.
      ctx.moveTo(L, 0);
      ctx.lineTo(L * 0.35, -W);
      ctx.lineTo(-L * 0.85, -W * 0.85);
      ctx.lineTo(-L, 0);
      ctx.lineTo(-L * 0.85, W * 0.85);
      ctx.lineTo(L * 0.35, W);
    } else {
      // Stubby transport.
      ctx.moveTo(L, 0);
      ctx.lineTo(L * 0.45, -W);
      ctx.lineTo(-L, -W);
      ctx.lineTo(-L, W);
      ctx.lineTo(L * 0.45, W);
    }
    ctx.closePath();
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.stroke();
    ctx.fillStyle = "rgb(255 255 255 / 0.9)";
    if (s.war) {
      // Turrets.
      ctx.beginPath();
      ctx.arc(L * 0.4, 0, W * 0.38, 0, Math.PI * 2);
      ctx.arc(-L * 0.45, 0, W * 0.38, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.fillRect(-L * 0.6, -W * 0.4, L * 0.8, W * 0.8);
    }
    ctx.restore();
  }

  private drawShots(ctx: CanvasRenderingContext2D, cell: number): void {
    const a = ctx.globalAlpha;
    ctx.lineCap = "round";
    for (const sh of this.shells) {
      const k = sh.t / sh.dur;
      const k0 = Math.max(0, k - 0.25);
      const lift = (q: number) => -Math.sin(q * Math.PI) * 1.5;
      const x = (sh.x0 + (sh.x1 - sh.x0) * k) * cell;
      const y = (sh.y0 + (sh.y1 - sh.y0) * k + lift(k)) * cell;
      const x0 = (sh.x0 + (sh.x1 - sh.x0) * k0) * cell;
      const y0 = (sh.y0 + (sh.y1 - sh.y0) * k0 + lift(k0)) * cell;
      ctx.globalAlpha = a * 0.8;
      ctx.strokeStyle = "rgb(255 236 200)";
      ctx.lineWidth = Math.max(1, cell * 0.16);
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x, y);
      ctx.stroke();
    }
    for (const m of this.missiles) {
      const pos = (q: number) => ({
        x: (m.x0 + (m.x1 - m.x0) * q) * cell,
        y: (m.y0 + (m.y1 - m.y0) * q - 4 * m.arc * q * (1 - q)) * cell,
      });
      const k = m.t / m.dur;
      const color = this.nations[m.nation].color;
      // Smoke trail behind the head.
      ctx.lineWidth = Math.max(1, cell * 0.2);
      for (let i = 0; i < 12; i++) {
        const q1 = Math.max(0, k - i * 0.025);
        const q0 = Math.max(0, k - (i + 1) * 0.025);
        if (q1 <= 0) break;
        const p1 = pos(q1);
        const p0 = pos(q0);
        ctx.globalAlpha = a * (1 - i / 12) * 0.6;
        ctx.strokeStyle = i === 0 ? "rgb(255 255 255)" : rgba(color, 1);
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.stroke();
      }
      const head = pos(k);
      ctx.globalAlpha = a;
      ctx.fillStyle = "rgb(255 255 255)";
      ctx.beginPath();
      ctx.arc(head.x, head.y, cell * 0.28, 0, Math.PI * 2);
      ctx.fill();
      // Target marker, blinking.
      if (Math.floor(m.t / 6) % 2 === 0) {
        ctx.globalAlpha = a * 0.6;
        ctx.strokeStyle = rgba(color, 1);
        ctx.lineWidth = Math.max(1, cell * 0.12);
        const tx = m.x1 * cell;
        const ty = m.y1 * cell;
        ctx.beginPath();
        ctx.arc(tx, ty, cell * 2.2, 0, Math.PI * 2);
        ctx.moveTo(tx - cell * 3, ty);
        ctx.lineTo(tx + cell * 3, ty);
        ctx.moveTo(tx, ty - cell * 3);
        ctx.lineTo(tx, ty + cell * 3);
        ctx.stroke();
      }
    }
    for (const b of this.booms) {
      const k = b.t / b.dur;
      const x = b.x * cell;
      const y = b.y * cell;
      if (b.big) {
        const r = cell * b.r * (0.3 + 0.7 * Math.sqrt(k));
        const g = ctx.createRadialGradient(x, y, 0, x, y, r);
        g.addColorStop(0, rgba(b.color, 0.55 * (1 - k)));
        g.addColorStop(0.5, rgba(b.color, 0.22 * (1 - k)));
        g.addColorStop(1, rgba(b.color, 0));
        ctx.globalAlpha = a;
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = a * (1 - k) * 0.85;
      ctx.strokeStyle = rgba(b.color, 1);
      ctx.lineWidth = Math.max(1, cell * 0.16);
      ctx.beginPath();
      ctx.arc(x, y, cell * b.r * (0.2 + k), 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = a;
  }
}

if (
  typeof customElements !== "undefined" &&
  customElements.get("home-backdrop") === undefined
) {
  customElements.define("home-backdrop", HomeBackdrop);
}

declare global {
  interface HTMLElementTagNameMap {
    "home-backdrop": HomeBackdrop;
  }
}
