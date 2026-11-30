import { assetUrl } from "@openfront/shared/AssetUrls";
import { catalogSkin } from "@openfront/shared/FrontlinerCatalog";
import { testSkinUrl } from "@openfront/shared/TestSkins";
import defaultTheme from "../render/gl/default-theme.json";
import renderSettings from "../render/gl/render-settings.json";
import { LEGENDARY_BORDER_COLOR } from "./DevTestSkins";

// A skin's territory fill exactly as the game draws it, for the menus (the
// Inventory's island and every skin card). The game's territory shader
// (render/gl/shaders/map-overlay/territory.frag.glsl) is run here once per
// skin and player colour on the CPU, over one period of the texture (1024 px
// = 256 map tiles), and the result is then tiled with a canvas pattern at
// whatever scale the menu wants:
//
//   tiled (common, rare, epic)  rgb = mix(player, skin.rgb, skin.a), drawn at
//                               mix(territoryAlpha, tiledSkinAlpha, skin.a)
//                               over the land
//   molten (the legendary)      the lava veins hot, the plates dark basalt
//                               tinted with the player colour, embers from
//                               the shader's noise (frozen at time 0),
//                               drawn at tiledSkinAlpha over the land
//   no skin                     the player colour at territoryAlpha
//
// then the shader's saturation step, over a light neutral land. Keep this in
// step with territory.frag.glsl.

/** One texture period, in map tiles (1024 px at 4 px per tile). */
export const SKIN_PERIOD_TILES = 256;
/**
 * The land under the territory. In game it varies with the map (snow, plains,
 * desert, the satellite maps' textures); the previews use the game's own
 * neutral land, the snow of its mountains (render-settings
 * terrain.mountainColor, lifted by half the tile's height as
 * ColorUtils.encodeTerrainTile does, here a mid-mountain tile), so the player
 * colour keeps its hue and brightness as it does over that terrain.
 */
export const GAME_LAND_COLOR: string = mountainLand(
  renderSettings.terrain.mountainColor,
  25,
);

/** encodeTerrainTile's mountain colour at terrain magnitude `magnitude`. */
function mountainLand(base: string, magnitude: number): string {
  const lift = Math.floor(magnitude / 2) / 255;
  return hex(rgb(base).map((v) => v + lift) as RGB);
}

/** The local player's border (Theme.focusedBorderColor). */
export const FOCUSED_BORDER_COLOR: string = defaultTheme.focusedBorderColor;
/**
 * The player colour shown when the viewer's own is unknown: a guest gets a
 * random pastel from the theme's human colours each game, so the previews use
 * one of them (#60a5fa, the theme's sky blue).
 */
export const DEFAULT_PLAYER_COLOR = "#60a5fa";

const TERRITORY_ALPHA = renderSettings.mapOverlay.territoryAlpha;
const TILED_SKIN_ALPHA = Math.max(
  TERRITORY_ALPHA,
  renderSettings.mapOverlay.tiledSkinAlpha,
);
const SATURATION = renderSettings.mapOverlay.territorySaturation;

export type SkinLook = "plain" | "tiled" | "molten";

/** How the game draws a skin (DevTestSkins / WebGLFrameBuilder). */
export function skinLook(id: string | null | undefined): SkinLook {
  const s = catalogSkin(id);
  if (s === undefined) return "plain";
  return s.rarity === "legendary" ? "molten" : "tiled";
}

/** The local player's border colour in game with this skin on. */
export function skinBorderColor(id: string | null | undefined): string {
  return skinLook(id) === "molten"
    ? LEGENDARY_BORDER_COLOR
    : FOCUSED_BORDER_COLOR;
}

type RGB = [number, number, number];

function rgb(hex: string): RGB {
  const h = hex.replace("#", "");
  const full =
    h.length === 3
      ? h
          .split("")
          .map((c) => c + c)
          .join("")
      : h.slice(0, 6);
  const n = parseInt(full, 16);
  if (!Number.isFinite(n)) return [0.5, 0.5, 0.5];
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function hex(c: RGB): string {
  return `#${c
    .map((v) =>
      Math.round(Math.min(1, Math.max(0, v)) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

function saturate(c: RGB): RGB {
  if (SATURATION === 1) return c;
  const l = c[0] * 0.299 + c[1] * 0.587 + c[2] * 0.114;
  return [
    l + (c[0] - l) * SATURATION,
    l + (c[1] - l) * SATURATION,
    l + (c[2] - l) * SATURATION,
  ];
}

/** The plain territory (no skin) as one opaque colour over the land. */
export function plainFillColor(player: string): string {
  const p = saturate(rgb(player));
  const land = rgb(GAME_LAND_COLOR);
  const a = TERRITORY_ALPHA;
  return hex([
    land[0] + (p[0] - land[0]) * a,
    land[1] + (p[1] - land[1]) * a,
    land[2] + (p[2] - land[2]) * a,
  ]);
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

function fract(x: number): number {
  return x - Math.floor(x);
}

/** territory.frag.glsl hash21. */
function hash21(x: number, y: number): number {
  x = fract(x * 123.34);
  y = fract(y * 456.21);
  const d = x * (x + 45.32) + y * (y + 45.32);
  return fract((x + d) * (y + d));
}

/**
 * territory.frag.glsl vnoise, with the lattice wrapped every `period` cells
 * so one texture period tiles without a seam.
 */
function vnoise(x: number, y: number, period: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const x0 = ((ix % period) + period) % period;
  const y0 = ((iy % period) + period) % period;
  const x1 = (x0 + 1) % period;
  const y1 = (y0 + 1) % period;
  const a = hash21(x0, y0);
  const b = hash21(x1, y0);
  const c = hash21(x0, y1);
  const d = hash21(x1, y1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

// The shader's two ember noise frequencies (0.11 and 0.31 per tile), rounded
// to whole cells per texture period.
const EMBER_CELLS_1 = Math.round(0.11 * SKIN_PERIOD_TILES);
const EMBER_CELLS_2 = Math.round(0.31 * SKIN_PERIOD_TILES);

const textures = new Map<string, Promise<ImageData | null>>();

/** The skin texture's straight-alpha pixels at `size` x `size`. */
function loadTexture(url: string, size: number): Promise<ImageData | null> {
  const key = `${url}@${size}`;
  let p = textures.get(key);
  if (p === undefined) {
    p = new Promise<ImageData | null>((resolve) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.decoding = "async";
      img.onload = () => {
        try {
          const c = document.createElement("canvas");
          c.width = c.height = size;
          const ctx = c.getContext("2d", { willReadFrequently: true });
          if (ctx === null) return resolve(null);
          ctx.imageSmoothingQuality = "high";
          ctx.drawImage(img, 0, 0, size, size);
          resolve(ctx.getImageData(0, 0, size, size));
        } catch {
          resolve(null); // A tainted canvas (no CORS): fall back.
        }
      };
      img.onerror = () => resolve(null);
      img.src = url;
    });
    textures.set(key, p);
    // Keep a handful (a 1024 texture is 4 MB).
    if (textures.size > 24) {
      const first = textures.keys().next().value;
      if (first !== undefined) textures.delete(first);
    }
  }
  return p;
}

/**
 * Runs the shader over one texture period: `src` is the texture's straight
 * RGBA (size x size), the result the opaque colours over the land. Pure.
 */
export function bakePixels(
  src: Uint8ClampedArray,
  size: number,
  look: Exclude<SkinLook, "plain">,
  player: string,
  land: string = GAME_LAND_COLOR,
): Uint8ClampedArray<ArrayBuffer> {
  const dst = new Uint8ClampedArray(size * size * 4);
  const [pr, pg, pb] = rgb(player);
  const [lr, lg, lb] = rgb(land);
  const molten = look === "molten";
  const tilesPerPx = SKIN_PERIOD_TILES / size;
  for (let y = 0; y < size; y++) {
    const ty = (y + 0.5) * tilesPerPx;
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const sr = src[i] / 255;
      const sg = src[i + 1] / 255;
      const sb = src[i + 2] / 255;
      const sa = src[i + 3] / 255;
      let r: number;
      let g: number;
      let b: number;
      let a: number;
      if (molten) {
        const tx = (x + 0.5) * tilesPerPx;
        const lava =
          smoothstep(0.22, 0.62, sr - 0.5 * sb) * smoothstep(0.25, 0.6, sa);
        const n =
          vnoise(
            (tx * EMBER_CELLS_1) / SKIN_PERIOD_TILES,
            (ty * EMBER_CELLS_1) / SKIN_PERIOD_TILES,
            EMBER_CELLS_1,
          ) *
            0.65 +
          vnoise(
            (tx * EMBER_CELLS_2) / SKIN_PERIOD_TILES,
            (ty * EMBER_CELLS_2) / SKIN_PERIOD_TILES,
            EMBER_CELLS_2,
          ) *
            0.35;
        const heat = 0.62 + 0.5 * n;
        const ember = smoothstep(0.55, 0.95, n) * 0.35;
        const br = pr * 0.3 + sr * 0.32 + 0.55 * ember;
        const bg = pg * 0.3 + sg * 0.32 + 0.12 * ember;
        const bb = pb * 0.3 + sb * 0.32;
        r = br + (Math.min(1, sr * heat) - br) * lava;
        g = bg + (Math.min(1, sg * heat) - bg) * lava;
        b = bb + (Math.min(1, sb * heat) - bb) * lava;
        a = TILED_SKIN_ALPHA;
      } else {
        r = pr + (sr - pr) * sa;
        g = pg + (sg - pg) * sa;
        b = pb + (sb - pb) * sa;
        a = TERRITORY_ALPHA + (TILED_SKIN_ALPHA - TERRITORY_ALPHA) * sa;
      }
      if (SATURATION !== 1) {
        const l = r * 0.299 + g * 0.587 + b * 0.114;
        r = l + (r - l) * SATURATION;
        g = l + (g - l) * SATURATION;
        b = l + (b - l) * SATURATION;
      }
      dst[i] = (lr + (r - lr) * a) * 255;
      dst[i + 1] = (lg + (g - lg) * a) * 255;
      dst[i + 2] = (lb + (b - lb) * a) * 255;
      dst[i + 3] = 255;
    }
  }
  return dst;
}

const bakes = new Map<string, Promise<HTMLCanvasElement | null>>();

/**
 * One texture period of the skin as the game draws it for `player`, as an
 * opaque `size` x `size` canvas to tile; null when the texture can't be read.
 */
export function bakeSkin(
  id: string,
  player: string,
  size: 512 | 1024,
): Promise<HTMLCanvasElement | null> {
  const look = skinLook(id);
  if (look === "plain") return Promise.resolve(null);
  const key = `${id}|${player}|${size}`;
  let p = bakes.get(key);
  if (p === undefined) {
    p = loadTexture(assetUrl(testSkinUrl(id)), size).then((tex) => {
      if (tex === null) return null;
      const c = document.createElement("canvas");
      c.width = c.height = size;
      const ctx = c.getContext("2d");
      if (ctx === null) return null;
      const px = bakePixels(tex.data, size, look, player);
      ctx.putImageData(new ImageData(px, size, size), 0, 0);
      return c;
    });
    bakes.set(key, p);
    if (bakes.size > 40) {
      const first = bakes.keys().next().value;
      if (first !== undefined) bakes.delete(first);
    }
  }
  return p;
}

// Node (tests, SSR) has no DOM: the class still loads, it is just never used.
const ElementBase: typeof HTMLElement =
  typeof HTMLElement === "undefined"
    ? (class {} as unknown as typeof HTMLElement)
    : HTMLElement;

/**
 * `<skin-fill>`: fills its box (position it, e.g. absolute and inset 0) with
 * a skin's territory as the game draws it. Set `skin` (null = the plain
 * player colour), `base` (the player colour) and the scale: `tiles` (map
 * tiles across the element's width) or `scale` (CSS px per texture period,
 * 256 tiles). Repaints on resize; the bake is cached per skin and colour.
 */
export class SkinFill extends ElementBase {
  private _skin: string | null = null;
  private _base = DEFAULT_PLAYER_COLOR;
  private _tiles = 0;
  private _scale = 512;
  private canvas: HTMLCanvasElement | null = null;
  private observer: ResizeObserver | null = null;
  private queued = false;
  private paintSeq = 0;

  get skin(): string | null {
    return this._skin;
  }
  set skin(v: string | null) {
    if (v === this._skin) return;
    this._skin = v;
    this.queue();
  }
  get base(): string {
    return this._base;
  }
  set base(v: string) {
    if (v === this._base) return;
    this._base = v;
    this.queue();
  }
  get tiles(): number {
    return this._tiles;
  }
  set tiles(v: number) {
    if (v === this._tiles) return;
    this._tiles = v;
    this.queue();
  }
  get scale(): number {
    return this._scale;
  }
  set scale(v: number) {
    if (v === this._scale) return;
    this._scale = v;
    this.queue();
  }

  connectedCallback(): void {
    if (this.canvas === null) {
      this.canvas = document.createElement("canvas");
      this.canvas.setAttribute("aria-hidden", "true");
      this.canvas.style.cssText =
        "position:absolute;inset:0;width:100%;height:100%;display:block";
      this.appendChild(this.canvas);
    }
    if (typeof ResizeObserver !== "undefined") {
      this.observer = new ResizeObserver(() => this.queue());
      this.observer.observe(this);
    }
    this.queue();
  }

  disconnectedCallback(): void {
    this.observer?.disconnect();
    this.observer = null;
  }

  private queue(): void {
    if (this.queued || !this.isConnected) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      this.paint();
    });
  }

  private paint(): void {
    const canvas = this.canvas;
    if (canvas === null || !this.isConnected) return;
    const w = this.clientWidth;
    const h = this.clientHeight;
    if (w === 0 || h === 0) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cw = Math.max(1, Math.round(w * dpr));
    const ch = Math.max(1, Math.round(h * dpr));
    if (canvas.width !== cw) canvas.width = cw;
    if (canvas.height !== ch) canvas.height = ch;
    const ctx = canvas.getContext("2d");
    if (ctx === null) return;
    const seq = ++this.paintSeq;
    // CSS px per texture period.
    const period =
      this._tiles > 0 ? (w / this._tiles) * SKIN_PERIOD_TILES : this._scale;
    const periodPx = period * dpr;
    const id = this._skin;
    const base = this._base;
    // The plain colour first: the territory without a skin, and what shows
    // while a skin's texture loads.
    ctx.fillStyle = plainFillColor(base);
    ctx.fillRect(0, 0, cw, ch);
    if (skinLook(id) === "plain" || id === null) return;
    const size = periodPx <= 560 ? 512 : 1024;
    void bakeSkin(id, base, size).then((baked) => {
      if (seq !== this.paintSeq || baked === null) return;
      const pattern = ctx.createPattern(baked, "repeat");
      if (pattern === null) return;
      const k = periodPx / size;
      pattern.setTransform(new DOMMatrix([k, 0, 0, k, 0, 0]));
      ctx.imageSmoothingEnabled = true;
      ctx.fillStyle = pattern;
      ctx.fillRect(0, 0, cw, ch);
    });
  }
}

if (
  typeof customElements !== "undefined" &&
  customElements.get("skin-fill") === undefined
) {
  customElements.define("skin-fill", SkinFill);
}

declare global {
  interface HTMLElementTagNameMap {
    "skin-fill": SkinFill;
  }
}
