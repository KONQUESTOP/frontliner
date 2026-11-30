import {
  EFFECT_BLAST_COLORS,
  NUKE_BLAST_COLORS,
} from "@openfront/shared/FrontlinerEffects";
import { css, html, LitElement, nothing, svg } from "lit";
import { customElement, property } from "lit/decorators.js";
import {
  DEFAULT_PLAYER_COLOR,
  GAME_LAND_COLOR,
  skinBorderColor,
  skinLook,
} from "../battlepass/SkinFill";
import { EFFECTS_TIER_CHANGED_EVENT, isLowEffects } from "../EffectsQuality";
import { translateText } from "../Utils";
import {
  BLAST_MS,
  type BlastLook,
  blastCanvasScale,
  blastLook,
  drawBlast,
} from "./BlastCanvas";
import { type TerritoryShape, territoryShape } from "./TerritoryShapes";

// The Inventory's centrepiece: a slab of territory shaped like New Zealand's
// North Island (traced from the game's own map, NorthIsland.ts), wearing the
// look the player has on (or is previewing), drawn as the game draws it: the
// skin's fill from the game's own territory shader (<skin-fill>, SkinFill.ts)
// at the map's texture scale, over the game's land colour, in the player's
// colour; the local player's one-tile border (the legendary's molten line,
// its glow band and two lava lights running round the coast, as the
// renderer's legendary glow pass draws them); and the name label with flag
// and crown at the spot the game would put it.
//
// It is plain DOM and CSS 3D: the top face, a stack of island-shaped layers
// below it for the side wall, a soft shadow and a shallow-water halo, all
// masked by the island outline. Drag (mouse, touch) or hold the arrow keys
// to tilt it up to ~35 degrees; let go and a spring brings it back to the
// straight-down bird's-eye view. At rest it is exactly top-down and nothing
// runs: the animation frame loop only runs while it moves, and stops when the
// tab is hidden.
//
// Low effects (EffectsQuality.ts) and prefers-reduced-motion: the tilt
// follows the pointer directly (no inertia), the snap back is a short ease
// (none under reduced motion), the side wall has fewer layers, and the
// legendary's glow stops breathing. Its two running lights are off on low
// effects, as in game, and stand still under reduced motion.

export type BombKind = "atom" | "hydrogen";

// Blast colours per effect (core, rim), shared with the game's explosions
// (FrontlinerEffects.ts); NUKE_BLAST_COLORS without an effect.

/** A bomb pointing down (nose at the bottom), as a CSS background. */
function bombArt(
  body: string,
  band: string,
  fin: string,
  mark: string,
): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 64"><path d="M9 6 L4 0 L12 3 Z M23 6 L28 0 L20 3 Z" fill="${fin}"/><path d="M16 2 C9 2 7 10 7 22 V42 C7 52 11 60 16 63 C21 60 25 52 25 42 V22 C25 10 23 2 16 2 Z" fill="${body}" stroke="#0b0f17" stroke-width="1.5"/><rect x="7" y="18" width="18" height="5" fill="${band}"/><rect x="7" y="27" width="18" height="2" fill="${band}" opacity=".7"/>${mark}<path d="M11 10 C11 6 14 4 16 4" fill="none" stroke="#fff" stroke-opacity=".45" stroke-width="2" stroke-linecap="round"/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}
const RADIATION = `<circle cx="16" cy="40" r="5.5" fill="#facc15"/><circle cx="16" cy="40" r="1.6" fill="#111"/><path d="M16 40 L13 35.3 A5.4 5.4 0 0 1 19 35.3 Z M16 40 L21.4 40.8 A5.4 5.4 0 0 1 18.4 45.2 Z M16 40 L13.6 45.2 A5.4 5.4 0 0 1 10.6 40.8 Z" fill="#111"/>`;
const ATOM_BOMB_ART = bombArt("#5b6472", "#ef4444", "#3b4250", RADIATION);
const HYDROGEN_BOMB_ART = bombArt(
  "#2f3b52",
  "#facc15",
  "#1f2737",
  `${RADIATION}<rect x="7" y="50" width="18" height="3" fill="#facc15"/>`,
);

const MAX_TILT = 35;
/** Degrees of tilt per pixel dragged (before the soft clamp). */
const DRAG_GAIN = 0.28;
/** Degrees the arrow keys tilt to. */
const KEY_TILT = 24;

/** A territory as a mask image (black = inside). */
function islandMask(s: TerritoryShape): string {
  return `url("data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${s.w} ${s.h}" preserveAspectRatio="none"><path d="${s.path}" fill="#000"/></svg>`,
  )}")`;
}

/**
 * Map tiles along the shape's 1000-unit side. The skin is drawn at the game's
 * scale for that many tiles (4 texture px per tile, one 1024 px period every
 * 256 tiles), so the island reads like a mid-sized territory in game: Molten
 * Core's plates (~11 tiles) and the patterns' stripes and chevrons come out
 * the size they are on the map at a medium zoom.
 */
const TILES_PER_1000 = 160;
/** One map tile in path units. */
const TILE_UNITS = 1000 / TILES_PER_1000;

/** The legendary glow band (render-settings legendaryGlow.color). */
const GLOW = "rgb(255 82 10)";
/** lava(t) of the light shader (small-player-glow/lava.frag.glsl). */
const LAVA_HOT = "#fff7d1";
const LAVA_ORANGE = "#ff6b08";
const LAVA_RED = "#db1a00";
/** legendaryGlow.lights.speed is 0.8 rad/s: one lap in 2π / 0.8 s. */
const LAP_MS = Math.round(((2 * Math.PI) / 0.8) * 1000);

function prefersReducedMotion(): boolean {
  try {
    return matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

/** A soft clamp: linear near zero, easing into ±max. */
function soft(v: number, max: number): number {
  return max * Math.tanh(v / max);
}

@customElement("island-preview")
export class IslandPreview extends LitElement {
  /** The catalog skin on the island; null = the plain player colour. */
  @property({ attribute: false }) skin: string | null = null;
  @property({ attribute: false }) flagUrl: string | null = null;
  @property({ attribute: false }) crownUrl: string | null = null;
  @property({ attribute: false }) effectUrl: string | null = null;
  /**
   * Bumped to play a bomb drop: an atom or hydrogen bomb flies in, lands on
   * the island and detonates in the colours of `dropEffect` (an effect id).
   */
  @property({ attribute: false }) dropSeq = 0;
  /** Which piece of land: a TerritoryShapes id (default North Island). */
  @property({ attribute: false }) territory: string | null = null;
  private shape: TerritoryShape = territoryShape(null);
  @property({ attribute: false }) dropKind: BombKind = "atom";
  @property({ attribute: false }) dropEffect: string | null = null;
  @property({ attribute: false }) name = "";
  @property({ attribute: false }) color = DEFAULT_PLAYER_COLOR;
  /** Showing an item the player has not equipped (shows a "Preview" tag). */
  @property({ attribute: false }) previewing = false;
  /** …and one they do not own yet (the tag gets a padlock). */
  @property({ attribute: false }) previewLocked = false;

  static styles = [
    css`
      :host {
        display: block;
        position: relative;
        min-height: 260px;
      }
      .stage {
        position: absolute;
        inset: 0;
        overflow: hidden;
        border-radius: 16px;
        border: 1px solid rgb(255 255 255 / 0.08);
        background: radial-gradient(
          ellipse 70% 60% at 50% 46%,
          #12304a 0%,
          #0b1a2b 48%,
          #070d17 100%
        );
        cursor: grab;
        touch-action: none;
        user-select: none;
        -webkit-user-select: none;
        container-type: size;
        outline: none;
      }
      .stage:focus-visible {
        box-shadow: inset 0 0 0 2px #38bdf8;
      }
      .stage.dragging {
        cursor: grabbing;
      }
      .grid {
        position: absolute;
        inset: 0;
        background-image:
          linear-gradient(rgb(148 197 255 / 0.07) 1px, transparent 1px),
          linear-gradient(90deg, rgb(148 197 255 / 0.07) 1px, transparent 1px);
        background-size: 36px 36px;
        background-position: center;
        -webkit-mask-image: radial-gradient(
          ellipse 60% 55% at 50% 48%,
          #000 20%,
          transparent 80%
        );
        mask-image: radial-gradient(
          ellipse 60% 55% at 50% 48%,
          #000 20%,
          transparent 80%
        );
        pointer-events: none;
      }
      .scene {
        position: absolute;
        inset: 0;
        display: grid;
        place-items: center;
        perspective: 1100px;
        pointer-events: none;
      }
      .tilt {
        position: relative;
        /* --ar (height / width) and --iw / --ih come from the territory. */
        height: min(84cqh, calc(74cqw * var(--ar)));
        aspect-ratio: var(--iw) / var(--ih);
        --lx: 32%;
        --ly: 22%;
        --spec: 0;
        /* Where a point 1px below the surface lands, in the island's own
           plane (set from the tilt): the side wall and shadow slide out by
           this much per px of depth, and raised things the other way. */
        --wx: 0;
        --wy: 0;
      }
      .tilt.moving {
        will-change: transform;
      }
      .tilt.ease {
        transition: transform 0.24s cubic-bezier(0.2, 0.7, 0.3, 1);
      }
      .layer {
        position: absolute;
        inset: 0;
      }
      .mask {
        -webkit-mask: var(--island) center / 100% 100% no-repeat;
        mask: var(--island) center / 100% 100% no-repeat;
      }
      /* Blur on a wrapper: a mask would clip the blur of its own element. */
      .shadow {
        filter: blur(16px);
      }
      .shadow path {
        fill: rgb(0 0 0 / 0.8);
      }
      .shallow {
        filter: blur(8px);
      }
      .shallow path {
        fill: rgb(90 200 255 / 0.28);
      }
      svg.layer {
        width: 100%;
        height: 100%;
      }
      .top {
        overflow: hidden;
      }
      .fill {
        position: absolute;
        inset: 0;
        display: block;
      }
      /* Light catching the face while it is tilted (none at rest, so the
         colours there are the game's). */
      .spec {
        position: absolute;
        inset: 0;
        background: radial-gradient(
          circle at var(--lx) var(--ly),
          rgb(255 255 255 / var(--spec)) 0%,
          transparent 48%
        );
        pointer-events: none;
      }
      .halo {
        animation: island-breathe 2.1s ease-in-out infinite;
      }
      .still .halo {
        animation: none;
        opacity: 0.8;
      }
      @keyframes island-breathe {
        0%,
        100% {
          opacity: 0.6;
        }
        50% {
          opacity: 1;
        }
      }
      svg.border {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        overflow: visible;
      }
      /* The legendary's two lava lights (lights() animates them). */
      /* Bomb drops (playDrop builds these). */
      .drop-layer {
        position: absolute;
        inset: 0;
        pointer-events: none;
        overflow: visible;
      }
      .drop-layer > div {
        position: absolute;
        transform: translate(-50%, -50%);
      }
      .drop-bomb {
        width: clamp(26px, 7cqh, 44px);
        aspect-ratio: 1;
        background-size: contain;
        background-repeat: no-repeat;
        background-position: center;
        filter: drop-shadow(0 0 5px rgb(255 200 120 / 0.7));
        opacity: 0;
      }
      .drop-bomb.hydrogen {
        width: clamp(34px, 9cqh, 58px);
      }
      .drop-bomb {
        aspect-ratio: 0.5;
      }
      .drop-bomb::after {
        content: "";
        position: absolute;
        left: 50%;
        bottom: 80%;
        width: 4px;
        height: 260%;
        transform: translateX(-50%);
        background: linear-gradient(
          to top,
          rgb(255 230 200 / 0.7),
          transparent
        );
        filter: blur(2px);
        border-radius: 4px;
      }
      .drop-shadow {
        width: 9%;
        aspect-ratio: 1;
        border-radius: 50%;
        background: radial-gradient(circle, rgb(0 0 0 / 0.6), transparent 70%);
        opacity: 0;
      }
      .drop-flash,
      .drop-scorch,
      .drop-ring {
        aspect-ratio: 1;
        border-radius: 50%;
        opacity: 0;
        mix-blend-mode: screen;
      }
      .drop-ring {
        border: 3px solid;
        background: transparent;
      }
      .drop-fireball,
      .drop-smoke,
      .drop-crater {
        aspect-ratio: 1;
        border-radius: 50%;
        opacity: 0;
      }
      .drop-fireball {
        mix-blend-mode: screen;
        filter: blur(0.5px);
      }
      .drop-blast {
        position: absolute;
        aspect-ratio: 1;
        transform: translate(-50%, -50%);
        pointer-events: none;
      }
      .drop-bit {
        width: 6px;
        height: 6px;
        border-radius: 50%;
      }
      .label {
        position: absolute;
        transform: translate(-50%, -50%);
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 0.4cqh;
        color: #fff;
        font-weight: 800;
        text-shadow:
          0 0 3px rgb(0 0 0 / 0.9),
          0 1px 2px rgb(0 0 0 / 0.9);
        white-space: nowrap;
        pointer-events: none;
      }
      .label .crown {
        height: clamp(18px, 6cqh, 40px);
        filter: drop-shadow(0 1px 2px rgb(0 0 0 / 0.7));
      }
      .label .row {
        display: flex;
        align-items: center;
        gap: 0.5em;
        font-size: clamp(12px, 3.1cqh, 22px);
        line-height: 1;
      }
      .label .flag {
        height: 0.95em;
        border-radius: 2px;
        box-shadow: 0 1px 3px rgb(0 0 0 / 0.6);
      }
      .label .troops {
        font-size: clamp(10px, 2.3cqh, 16px);
        opacity: 0.9;
      }
      /* Effects float above the island: they slide against the wall. */
      .effect {
        position: absolute;
        width: clamp(18px, 5.5cqh, 40px);
        aspect-ratio: 1;
        margin: calc(clamp(18px, 5.5cqh, 40px) / -2) 0 0
          calc(clamp(18px, 5.5cqh, 40px) / -2);
        transform: translate(calc(var(--wx) * -40px), calc(var(--wy) * -40px));
      }
      .effect img {
        display: block;
        width: 100%;
        height: 100%;
        filter: drop-shadow(0 0 6px rgb(255 220 150 / 0.8));
        animation: island-bob 2.4s ease-in-out infinite;
      }
      .still .effect img {
        animation: none;
      }
      @keyframes island-bob {
        0%,
        100% {
          transform: translateY(0) scale(1);
          opacity: 0.85;
        }
        50% {
          transform: translateY(-14%) scale(1.12);
          opacity: 1;
        }
      }
      .tag {
        position: absolute;
        top: 12px;
        left: 12px;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 4px 10px;
        border-radius: 999px;
        background: rgb(8 14 26 / 0.82);
        border: 1px solid rgb(255 255 255 / 0.15);
        color: #e2e8f0;
        font:
          800 11px/1.2 system-ui,
          sans-serif;
        letter-spacing: 0.12em;
        text-transform: uppercase;
        pointer-events: none;
      }
      .hint {
        position: absolute;
        bottom: 12px;
        left: 50%;
        transform: translateX(-50%);
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 5px 12px;
        border-radius: 999px;
        background: rgb(8 14 26 / 0.6);
        color: rgb(226 232 240 / 0.75);
        font:
          600 12px/1.2 system-ui,
          sans-serif;
        white-space: nowrap;
        pointer-events: none;
        transition: opacity 0.25s;
      }
      .dragging .hint {
        opacity: 0;
      }
    `,
  ];

  // ---- Tilt state (degrees; x = rotateX, y = rotateY) ---------------------
  private rx = 0;
  private ry = 0;
  private vx = 0;
  private vy = 0;
  private tx = 0;
  private ty = 0;
  private held = false;
  private raf = 0;
  private last = 0;
  private pointerId: number | null = null;
  private startX = 0;
  private startY = 0;
  private keys = new Set<string>();
  private tiltEl: HTMLElement | null = null;

  private onTier = () => this.requestUpdate();
  private onVisibility = () => {
    if (document.hidden) this.rest();
  };

  connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener(EFFECTS_TIER_CHANGED_EVENT, this.onTier);
    document.addEventListener("visibilitychange", this.onVisibility);
    window.addEventListener("blur", this.onBlur);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener(EFFECTS_TIER_CHANGED_EVENT, this.onTier);
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("blur", this.onBlur);
    this.rest();
    cancelAnimationFrame(this.blastRaf);
    for (const a of this.lightAnims) a.cancel();
    this.lightAnims = [];
  }

  protected firstUpdated(): void {
    this.tiltEl = this.renderRoot.querySelector(".tilt");
    this.apply();
  }

  protected updated(changed: Map<string, unknown>): void {
    this.lights();
    if (changed.has("dropSeq") && this.dropSeq > 0) this.playDrop();
  }

  private dropTimer: ReturnType<typeof setTimeout> | undefined;

  /**
   * One bomb drop, built and torn down imperatively in .drop-layer (inside
   * the tilt, so it leans with the island). Full: the bomb flies in from the
   * upper right with a smoke trail while its shadow grows on the ground,
   * then a flash, the fireball in the effect's colours, a smoke ring, a
   * crater and a short shake, with the effect's own in-game look on top
   * (BlastCanvas.ts: sparkles, embers or energy rings, a second ring for
   * hydrogen); the plain bomb gets plain rings and debris. Low effects /
   * reduced motion: just the blast, no flight, the effect as one fading
   * frame.
   */
  private playDrop(): void {
    const layer = this.renderRoot.querySelector<HTMLElement>(".drop-layer");
    if (!layer || typeof layer.animate !== "function") return;
    clearTimeout(this.dropTimer);
    cancelAnimationFrame(this.blastRaf);
    layer.replaceChildren();
    const hydrogen = this.dropKind === "hydrogen";
    const [core, rim] =
      (this.dropEffect === null
        ? undefined
        : EFFECT_BLAST_COLORS[this.dropEffect]) ?? NUKE_BLAST_COLORS;
    const shape = this.shape;
    const x = (shape.label.x / shape.w) * 100;
    const y = (shape.label.y / shape.h) * 100 - 12;
    const still = isLowEffects() || prefersReducedMotion();
    const blast = hydrogen ? 46 : 30; // % of the island's width
    const el = (cls: string, style = ""): HTMLElement => {
      const d = document.createElement("div");
      d.className = cls;
      d.setAttribute("style", `left:${x}%;top:${y}%;${style}`);
      layer.appendChild(d);
      return d;
    };
    const flight = still ? 0 : 950;

    if (!still) {
      // Shadow on the ground, growing as the bomb comes down.
      el("drop-shadow").animate(
        [
          { transform: "translate(-50%,-50%) scale(0.2)", opacity: 0 },
          { transform: "translate(-50%,-50%) scale(1)", opacity: 0.55 },
        ],
        { duration: flight, easing: "ease-in", fill: "forwards" },
      );
      const bomb = el(
        `drop-bomb ${hydrogen ? "hydrogen" : ""}`,
        `background-image:${hydrogen ? HYDROGEN_BOMB_ART : ATOM_BOMB_ART}`,
      );
      // From the upper right, nose first, falling steeper as it comes in.
      bomb.animate(
        [
          {
            transform:
              "translate(-50%,-50%) translate(220%, -520%) rotate(-125deg) scale(1.9)",
            opacity: 0,
          },
          { opacity: 1, offset: 0.15 },
          {
            transform:
              "translate(-50%,-50%) translate(90%, -230%) rotate(-150deg) scale(1.4)",
            offset: 0.6,
          },
          {
            transform:
              "translate(-50%,-50%) translate(0, 0) rotate(-175deg) scale(1)",
            opacity: 1,
          },
        ],
        {
          duration: flight,
          easing: "cubic-bezier(.45,0,.9,.55)",
          fill: "forwards",
        },
      );
      bomb.animate([{ opacity: 1 }, { opacity: 0 }], {
        delay: flight - 10,
        duration: 40,
        fill: "forwards",
      });
    }

    // The blast.
    const boom = { delay: flight, fill: "forwards" as const };
    el(
      "drop-flash",
      `width:${blast * 1.6}%;background:radial-gradient(circle, #fff 0%, ${core} 35%, transparent 70%)`,
    ).animate(
      [
        { transform: "translate(-50%,-50%) scale(0.2)", opacity: 1 },
        { transform: "translate(-50%,-50%) scale(1)", opacity: 0 },
      ],
      { ...boom, duration: still ? 500 : 380, easing: "ease-out" },
    );
    el(
      "drop-scorch",
      `width:${blast}%;background:radial-gradient(circle, ${core} 0%, ${rim} 40%, rgb(0 0 0 / 0.35) 62%, transparent 72%)`,
    ).animate(
      [
        { transform: "translate(-50%,-50%) scale(0.3)", opacity: 0.95 },
        {
          transform: "translate(-50%,-50%) scale(1)",
          opacity: 0.8,
          offset: 0.2,
        },
        { transform: "translate(-50%,-50%) scale(1.05)", opacity: 0 },
      ],
      { ...boom, duration: still ? 900 : 2300, easing: "ease-out" },
    );
    // The fireball: white-hot core, the effect's colours, then smoke.
    el(
      "drop-fireball",
      `width:${blast * 0.95}%;background:radial-gradient(circle, #fff 0%, #fff8e0 14%, ${core} 34%, ${rim} 58%, rgb(60 30 20 / 0.55) 74%, transparent 78%)`,
    ).animate(
      [
        { transform: "translate(-50%,-50%) scale(0.15)", opacity: 1 },
        {
          transform: "translate(-50%,-50%) scale(0.85)",
          opacity: 1,
          offset: 0.25,
        },
        {
          transform: "translate(-50%,-50%) scale(1)",
          opacity: 0.9,
          offset: 0.55,
        },
        { transform: "translate(-50%,-50%) scale(1.08)", opacity: 0 },
      ],
      {
        ...boom,
        duration: still ? 800 : hydrogen ? 1700 : 1300,
        easing: "ease-out",
      },
    );
    if (!still) {
      // A dark smoke ring rolling outwards after the fireball.
      el(
        "drop-smoke",
        `width:${blast * 1.25}%;background:radial-gradient(circle, transparent 38%, rgb(40 30 30 / 0.55) 52%, rgb(70 55 50 / 0.35) 62%, transparent 72%)`,
      ).animate(
        [
          { transform: "translate(-50%,-50%) scale(0.3)", opacity: 0 },
          {
            transform: "translate(-50%,-50%) scale(0.7)",
            opacity: 0.9,
            offset: 0.3,
          },
          { transform: "translate(-50%,-50%) scale(1.1)", opacity: 0 },
        ],
        {
          delay: flight + 120,
          duration: hydrogen ? 2200 : 1800,
          easing: "ease-out",
          fill: "forwards",
        },
      );
      // The crater left behind, fading last.
      el(
        "drop-crater",
        `width:${blast * 0.42}%;background:radial-gradient(circle, rgb(20 10 8 / 0.85) 0%, rgb(50 25 15 / 0.6) 45%, transparent 70%)`,
      ).animate(
        [
          { opacity: 0 },
          { opacity: 1, offset: 0.15 },
          { opacity: 1, offset: 0.7 },
          { opacity: 0 },
        ],
        { delay: flight + 150, duration: 2300, fill: "forwards" },
      );
    }
    const look = blastLook(this.dropEffect, hydrogen);
    if (look !== undefined) {
      // The game's front ends at 1.5x the blast radius, far past the
      // fireball; a little less here so it stays on the island.
      const front = blast * (hydrogen ? 2 : 2.3);
      this.playBlast(layer, look, x, y, front, flight, still);
    }
    if (!still) {
      if (look === undefined)
        this.playPlainBlast(el, blast, hydrogen, flight, core, rim);
      // The ground shakes (the whole scene, so the tilt is untouched).
      this.renderRoot
        .querySelector<HTMLElement>(".scene")
        ?.animate(
          [
            { transform: "translate(0,0)" },
            { transform: "translate(-6px,3px)" },
            { transform: "translate(5px,-4px)" },
            { transform: "translate(-3px,2px)" },
            { transform: "translate(0,0)" },
          ],
          { delay: flight, duration: hydrogen ? 420 : 300 },
        );
    }
    this.dropTimer = setTimeout(
      () => layer.replaceChildren(),
      flight + (still ? 1000 : 2500),
    );
  }

  /** The plain bomb (no effect): shockwave rings and debris bits. */
  private playPlainBlast(
    el: (cls: string, style?: string) => HTMLElement,
    blast: number,
    hydrogen: boolean,
    flight: number,
    core: string,
    rim: string,
  ): void {
    const rings = hydrogen ? [0, 160] : [0];
    for (const lag of rings) {
      el(
        "drop-ring",
        `width:${blast * 1.5}%;border-color:${rim};box-shadow:0 0 18px ${core}, inset 0 0 12px ${core}`,
      ).animate(
        [
          { transform: "translate(-50%,-50%) scale(0.1)", opacity: 1 },
          { transform: "translate(-50%,-50%) scale(1)", opacity: 0 },
        ],
        {
          delay: flight + lag,
          duration: 900,
          easing: "cubic-bezier(.2,.7,.3,1)",
          fill: "forwards",
        },
      );
    }
    const bits = hydrogen ? 20 : 14;
    for (let i = 0; i < bits; i++) {
      const a = (i / bits) * Math.PI * 2 + Math.random() * 0.4;
      const r = blast * (0.55 + Math.random() * 0.5);
      el(
        "drop-bit",
        `background:${i % 2 ? core : rim};box-shadow:0 0 6px ${core}`,
      ).animate(
        [
          {
            transform: "translate(-50%,-50%) translate(0,0) scale(1)",
            opacity: 1,
          },
          {
            transform: `translate(-50%,-50%) translate(${(Math.cos(a) * r * 4).toFixed(1)}px, ${(Math.sin(a) * r * 4).toFixed(1)}px) scale(0.3)`,
            opacity: 0,
          },
        ],
        {
          delay: flight,
          duration: 700 + Math.random() * 500,
          easing: "cubic-bezier(.1,.8,.3,1)",
          fill: "forwards",
        },
      );
    }
  }

  private blastRaf = 0;

  /**
   * An effect's blast in its in-game style (BlastCanvas.ts) on a canvas
   * centred on the drop, `diameter` = the front's final width in % of the
   * island. Still (low effects, reduced motion): one frame that fades.
   */
  private playBlast(
    layer: HTMLElement,
    look: BlastLook,
    x: number,
    y: number,
    diameter: number,
    delay: number,
    still: boolean,
  ): void {
    const canvas = document.createElement("canvas");
    canvas.className = "drop-blast";
    canvas.setAttribute(
      "style",
      `left:${x}%;top:${y}%;width:${(diameter * blastCanvasScale()) / 2}%`,
    );
    layer.appendChild(canvas);
    const w = canvas.offsetWidth;
    const ctx = canvas.getContext("2d");
    if (!ctx || w <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(w * dpr);
    ctx.scale(dpr, dpr);
    if (still) {
      drawBlast(ctx, w, look, BLAST_MS * 0.4, 0);
      canvas.animate([{ opacity: 1 }, { opacity: 0 }], {
        delay,
        duration: 900,
        easing: "ease-in",
        fill: "both",
      });
      return;
    }
    let start = 0;
    const frame = (now: number) => {
      if (!canvas.isConnected) return;
      if (start === 0) start = now + delay;
      const ms = now - start;
      if (ms >= 0) drawBlast(ctx, w, look, ms, now / 1000);
      if (ms < BLAST_MS + 400) this.blastRaf = requestAnimationFrame(frame);
    };
    this.blastRaf = requestAnimationFrame(frame);
  }

  private lightAnims: Animation[] = [];

  /**
   * The legendary's two lava lights: each a short dash running round the
   * coast, half a lap apart, with two fading trails behind it (data-light =
   * the trail's length as a share of half a lap). Measured in real path
   * units: WebKit gets pathLength-scaled dashes wrong. Still (low effects,
   * reduced motion): the lights stand where they are.
   */
  private lights(): void {
    for (const a of this.lightAnims) a.cancel();
    this.lightAnims = [];
    const paths = [
      ...this.renderRoot.querySelectorAll<SVGPathElement>("path[data-light]"),
    ];
    if (paths.length === 0) return;
    const total = paths[0].getTotalLength();
    if (!(total > 0)) return;
    const half = total / 2;
    const still = isLowEffects() || prefersReducedMotion();
    for (const p of paths) {
      const share = Number(p.dataset.light ?? 0);
      const dash = Math.max(total * 0.0012, half * share);
      p.setAttribute("stroke-dasharray", `${dash} ${half - dash}`);
      // The trail ends where its light is.
      const start = dash - total * 0.0012;
      p.setAttribute("stroke-dashoffset", String(start));
      if (still || typeof p.animate !== "function") continue;
      this.lightAnims.push(
        p.animate(
          [{ strokeDashoffset: start }, { strokeDashoffset: start - total }],
          { duration: LAP_MS, iterations: Infinity, easing: "linear" },
        ),
      );
    }
  }

  /** Low effects or reduced motion: no inertia, no spring. */
  private simple(): boolean {
    return isLowEffects() || prefersReducedMotion();
  }

  // ---- Input ---------------------------------------------------------------

  private onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 || this.pointerId !== null) return;
    this.pointerId = e.pointerId;
    this.startX = e.clientX;
    this.startY = e.clientY;
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    this.grab();
  };

  private onPointerMove = (e: PointerEvent) => {
    if (e.pointerId !== this.pointerId) return;
    this.aim(
      soft(-(e.clientY - this.startY) * DRAG_GAIN, MAX_TILT),
      soft((e.clientX - this.startX) * DRAG_GAIN, MAX_TILT),
    );
  };

  private onPointerUp = (e: PointerEvent) => {
    if (e.pointerId !== this.pointerId) return;
    this.pointerId = null;
    this.letGo();
  };

  private onBlur = () => {
    this.keys.clear();
    if (this.pointerId !== null) {
      this.pointerId = null;
      this.letGo();
    } else if (this.held) this.letGo();
  };

  private onKeyDown = (e: KeyboardEvent) => {
    if (!e.key.startsWith("Arrow")) return;
    e.preventDefault();
    if (this.keys.has(e.key)) return;
    this.keys.add(e.key);
    this.keyAim();
  };

  private onKeyUp = (e: KeyboardEvent) => {
    if (!this.keys.delete(e.key)) return;
    if (this.keys.size === 0) this.letGo();
    else this.keyAim();
  };

  private keyAim() {
    if (!this.held) this.grab();
    const k = this.keys;
    const x =
      (k.has("ArrowUp") ? KEY_TILT : 0) - (k.has("ArrowDown") ? KEY_TILT : 0);
    const y =
      (k.has("ArrowRight") ? KEY_TILT : 0) -
      (k.has("ArrowLeft") ? KEY_TILT : 0);
    this.aim(x, y);
  }

  // ---- Motion --------------------------------------------------------------

  private grab() {
    this.held = true;
    this.tiltEl?.classList.remove("ease");
    this.tiltEl?.classList.add("moving");
    this.renderRoot.querySelector(".stage")?.classList.add("dragging");
  }

  private aim(x: number, y: number) {
    this.tx = x;
    this.ty = y;
    if (this.simple()) {
      this.rx = x;
      this.ry = y;
      this.apply();
    } else {
      this.kick();
    }
  }

  private letGo() {
    this.held = false;
    this.tx = 0;
    this.ty = 0;
    this.renderRoot.querySelector(".stage")?.classList.remove("dragging");
    if (this.simple()) {
      if (!prefersReducedMotion()) this.tiltEl?.classList.add("ease");
      this.rx = this.ry = 0;
      this.vx = this.vy = 0;
      this.apply();
      this.tiltEl?.classList.remove("moving");
    } else {
      this.kick();
    }
  }

  /** Straight back to bird's eye, no animation (tab hidden, removed). */
  private rest() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.held = false;
    this.pointerId = null;
    this.keys.clear();
    this.rx = this.ry = this.vx = this.vy = this.tx = this.ty = 0;
    this.renderRoot?.querySelector(".stage")?.classList.remove("dragging");
    this.tiltEl?.classList.remove("moving", "ease");
    this.apply();
  }

  private kick() {
    if (this.raf || document.hidden) return;
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.step);
  }

  private step = (now: number) => {
    let dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    // While held: a stiff, near-critically damped follow (a little weight);
    // released: a softer spring with a small overshoot, back to zero.
    const k = this.held ? 260 : 150;
    const c = this.held ? 30 : 17;
    while (dt > 0) {
      const h = Math.min(dt, 1 / 120);
      dt -= h;
      this.vx += (k * (this.tx - this.rx) - c * this.vx) * h;
      this.vy += (k * (this.ty - this.ry) - c * this.vy) * h;
      this.rx += this.vx * h;
      this.ry += this.vy * h;
    }
    const settled =
      !this.held &&
      Math.abs(this.rx) < 0.02 &&
      Math.abs(this.ry) < 0.02 &&
      Math.abs(this.vx) < 0.05 &&
      Math.abs(this.vy) < 0.05;
    if (settled) {
      this.rx = this.ry = this.vx = this.vy = 0;
      this.raf = 0;
      this.tiltEl?.classList.remove("moving");
      this.apply();
      return;
    }
    this.apply();
    this.raf = requestAnimationFrame(this.step);
  };

  private apply() {
    const el = this.tiltEl;
    if (!el) return;
    const { rx, ry } = this;
    el.style.transform =
      rx === 0 && ry === 0
        ? "none"
        : `rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg)`;
    // The highlight slides across the face as it turns towards the light
    // (upper left), and brightens with the tilt.
    const amount = Math.min(1, Math.hypot(rx, ry) / MAX_TILT);
    el.style.setProperty("--lx", `${32 - ry * 1.4}%`);
    el.style.setProperty("--ly", `${22 + rx * 1.4}%`);
    el.style.setProperty("--spec", (amount * 0.22).toFixed(3));
    const rad = Math.PI / 180;
    el.style.setProperty("--wx", (-Math.tan(ry * rad)).toFixed(4));
    el.style.setProperty("--wy", Math.tan(rx * rad).toFixed(4));
  }

  // ---- Rendering -----------------------------------------------------------

  private renderWalls(base: string, legendary: boolean) {
    const low = isLowEffects();
    const n = low ? 7 : 18;
    const step = low ? 6 : 2.4;
    // The cliff under the territory: the land in the player's tint (the
    // legendary's under its basalt).
    const edge = legendary
      ? `color-mix(in srgb, ${base} 25%, #3a1a10)`
      : `color-mix(in srgb, ${base} 55%, ${GAME_LAND_COLOR})`;
    const layers = [];
    for (let i = n; i >= 1; i--) {
      // Lit near the top edge, falling into shadow towards the sea.
      const lit = Math.round(50 - (i / n) * 36);
      layers.push(
        // Plain SVG shapes: WebKit does not paint a CSS mask on a layer
        // pushed back in 3D.
        html`<svg
          class="layer slab"
          viewBox="0 0 ${this.shape.w} ${this.shape.h}"
          preserveAspectRatio="none"
          aria-hidden="true"
          style="transform:translate(calc(var(--wx) * ${(i * step).toFixed(1)}px), calc(var(--wy) * ${(i * step).toFixed(1)}px))"
        >
          <path
            d=${this.shape.path}
            style="fill:color-mix(in srgb, ${edge} ${lit}%, #04070d)"
          />
        </svg>`,
      );
    }
    return { layers, depth: n * step };
  }

  render() {
    const still = isLowEffects() || prefersReducedMotion();
    const legendary = skinLook(this.skin) === "molten";
    const player = this.color;
    const { layers, depth } = this.renderWalls(player, legendary);
    const borderColor = skinBorderColor(this.skin);
    const shape = (this.shape = territoryShape(this.territory));
    const ex = (shape.label.x / shape.w) * 100;
    const ey = (shape.label.y / shape.h) * 100;
    return html`<div
      class="stage ${still ? "still" : ""}"
      tabindex="0"
      role="img"
      aria-label=${translateText("inventory.island_aria")}
      @pointerdown=${this.onPointerDown}
      @pointermove=${this.onPointerMove}
      @pointerup=${this.onPointerUp}
      @pointercancel=${this.onPointerUp}
      @lostpointercapture=${this.onPointerUp}
      @keydown=${this.onKeyDown}
      @keyup=${this.onKeyUp}
      @blur=${this.onBlur}
    >
      <div class="grid"></div>
      <div
        class="scene"
        style="--ar:${shape.h / shape.w};--iw:${shape.w};--ih:${shape.h};--island:${islandMask(shape)}"
      >
        <div class="tilt">
          <div
            class="layer shadow"
            style="transform:translate(calc(3% + var(--wx) * ${(depth + 30).toFixed(0)}px), calc(4% + var(--wy) * ${(depth + 30).toFixed(0)}px))"
          >
            ${islandShape(shape)}
          </div>
          <div
            class="layer shallow"
            style="transform:translate(calc(var(--wx) * ${depth.toFixed(0)}px), calc(var(--wy) * ${depth.toFixed(0)}px)) scale(1.04)"
          >
            ${islandShape(shape)}
          </div>
          ${layers}
          <div class="layer mask top">
            <skin-fill
              class="fill"
              .skin=${this.skin}
              .base=${player}
              .tiles=${(shape.w * TILES_PER_1000) / 1000}
            ></skin-fill>
            <div class="spec"></div>
          </div>
          ${this.renderBorder(borderColor, legendary)}
          <div class="drop-layer" aria-hidden="true"></div>
          ${
            this.effectUrl
              ? [
                  [ex - 22, ey - 30],
                  [ex + 24, ey - 18],
                  [ex - 30, ey + 4],
                ].map(
                  ([x, y], i) =>
                    html`<span class="effect" style="left:${x}%;top:${y}%"
                      ><img
                        src=${this.effectUrl ?? ""}
                        alt=""
                        draggable="false"
                        style="animation-delay:${i * -0.8}s"
                    /></span>`,
                )
              : nothing
          }
          <div class="label" style="left:${ex}%;top:${ey}%">
            ${
              this.crownUrl
                ? html`<img
                    class="crown"
                    src=${this.crownUrl}
                    alt=""
                    draggable="false"
                  />`
                : nothing
            }
            <div class="row">
              ${
                this.flagUrl
                  ? html`<img
                      class="flag"
                      src=${this.flagUrl}
                      alt=""
                      draggable="false"
                    />`
                  : nothing
              }
              <span>${this.name}</span>
            </div>
            <span class="troops">125K</span>
          </div>
        </div>
      </div>
      ${
        this.previewing
          ? html`<span class="tag" data-island-preview-tag
              >${this.previewLocked ? LOCK : nothing}${translateText(
                "inventory.preview_tag",
              )}</span
            >`
          : nothing
      }
      <span class="hint"
        >${DRAG_ICON}${translateText("inventory.drag_to_tilt")}</span
      >
    </div>`;
  }

  /**
   * The territory border, one map tile wide inside the coast (a stroke two
   * tiles wide, clipped to the island), in the colour the game gives the
   * local player. The legendary adds the renderer's legendary glow pass: a
   * thin molten band just inside the border, breathing, and (not on
   * low effects, as in game) two lava lights half a lap apart with cooling
   * trails, one lap every 2π / lights.speed seconds. The band is stacked
   * strokes, not a blur: WebKit let a blurred band bleed outside the clip,
   * a glow off the coast the game does not draw.
   */
  private renderBorder(color: string, legendary: boolean) {
    const t = TILE_UNITS;
    const lights = legendary && !isLowEffects();
    return svg`<svg class="border" viewBox="0 0 ${this.shape.w} ${this.shape.h}" preserveAspectRatio="none" aria-hidden="true">
      <defs><clipPath id="inside"><path d=${this.shape.path} /></clipPath><filter id="halo" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation=${(t * 0.5).toFixed(1)} /></filter></defs>
      ${
        legendary
          ? svg`<g class="halo" clip-path="url(#inside)" fill="none" stroke=${GLOW} stroke-linejoin="round">${[3.5, 2.6, 1.7].map((k) => svg`<path d=${this.shape.path} stroke-opacity="0.2" stroke-width=${(t * k).toFixed(1)} />`)}</g>`
          : nothing
      }
      <path d=${this.shape.path} fill="none" stroke=${color} stroke-width=${(t * 2).toFixed(1)} stroke-linejoin="round" clip-path="url(#inside)" />
      ${
        lights
          ? svg`<g clip-path="url(#inside)">
              <path data-light="0.24" d=${this.shape.path} fill="none" stroke=${LAVA_RED} stroke-opacity="0.45" stroke-width=${(t * 3).toFixed(1)} stroke-linecap="round" />
              <path data-light="0.09" d=${this.shape.path} fill="none" stroke=${LAVA_ORANGE} stroke-opacity="0.8" stroke-width=${(t * 4).toFixed(1)} stroke-linecap="round" filter="url(#halo)" />
              <path data-light="0" d=${this.shape.path} fill="none" stroke=${LAVA_ORANGE} stroke-width=${(t * 7).toFixed(1)} stroke-linecap="round" filter="url(#halo)" />
              <path data-light="0" d=${this.shape.path} fill="none" stroke=${LAVA_HOT} stroke-width=${(t * 3.5).toFixed(1)} stroke-linecap="round" />
            </g>`
          : nothing
      }
    </svg>`;
  }
}

/** A territory as a plain filled shape (fill set by CSS). */
function islandShape(s: TerritoryShape) {
  return html`<svg
    class="layer"
    viewBox="0 0 ${s.w} ${s.h}"
    preserveAspectRatio="none"
    aria-hidden="true"
  >
    <path d=${s.path} />
  </svg>`;
}

const LOCK = html`<svg
  viewBox="0 0 16 16"
  width="11"
  height="11"
  aria-hidden="true"
>
  <path
    d="M4.5 7V5.2a3.5 3.5 0 0 1 7 0V7"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
    stroke-linecap="round"
  />
  <rect x="3" y="7" width="10" height="7.5" rx="1.6" fill="currentColor" />
</svg>`;

const DRAG_ICON = html`<svg
  viewBox="0 0 16 16"
  width="13"
  height="13"
  aria-hidden="true"
  fill="none"
  stroke="currentColor"
  stroke-width="1.5"
  stroke-linecap="round"
  stroke-linejoin="round"
>
  <path d="M8 1.5v13M1.5 8h13M8 1.5 6 3.5M8 1.5l2 2M8 14.5l-2-2M8 14.5l2-2" />
  <path d="M1.5 8l2-2M1.5 8l2 2M14.5 8l-2-2M14.5 8l-2 2" />
</svg>`;

declare global {
  interface HTMLElementTagNameMap {
    "island-preview": IslandPreview;
  }
}
