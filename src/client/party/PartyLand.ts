import { EFFECT_BLAST_COLORS } from "@openfront/shared/FrontlinerEffects";
import {
  PARTY_SLOT_COLORS,
  PARTY_SLOT_SHAPES,
  partyLandOrNull,
} from "@openfront/shared/party/PartySchemas";
import { html, LitElement, nothing, svg, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { isLowEffects } from "../EffectsQuality";
import {
  BLAST_MS,
  blastCanvasScale,
  blastLook,
  drawBlast,
} from "../inventory/BlastCanvas";
import { ATOM_BOMB_ART, DEFAULT_BLAST_LOOK } from "../inventory/BombArt";
import {
  extraEquipped,
  LAND_BOMB_EVENT,
  type LandBombDetail,
} from "../inventory/Loadout";
import { territoryShape } from "../inventory/TerritoryShapes";
import { playCue } from "../sound/CuePlayer";
import { translateText } from "../Utils";
import { bakeSlabSkin, drawSlab } from "./LandSlab";

// One party member standing on the party screen: a piece of land (a real
// island's coastline: the member's chosen land, else their slot's default)
// as a thick 3D slab leaning back on its glowing platform, gently floating
// over a soft contact shadow of its own outline. The slab element is the top
// face's plane, leaning with a CSS 3D transform set here; the solid itself
// (cliff walls, then the top face in the member's skin as the game draws it,
// with relief, light and a bevel) is drawn on a canvas through that same
// transform (LandSlab.ts), so it swings in perspective with the tilt and the
// bomb effects (in the plane) land on it. An empty slot
// is the same coastline as a dashed hologram. Paint only; PartyPanel.ts puts
// the name and the controls around it. Styles: styles.css, "Party screen",
// and the 3D look in styles/home/scene.css.
//
// `interactive` (your own land only): drag it to tilt the slab in 3D (a
// spring brings it back), the arrow keys tilt it too, and a tap (or Enter /
// Space, or the `party-land-bomb` document event from the locker) drops a
// bomb on it in your equipped effect: the bomb falls in, the effect's blast
// (BlastCanvas.ts) rings out over the land, the land shakes, a flash and a
// scorched crater fade. Low effects or reduced motion: the tilt follows the
// pointer with no spring and the bomb is a flash and a crater only.
// `preview`: the locker is previewing a hovered item on it (LockerPreview.ts).

const masks = new Map<string, string>();

/** Top-face textures already baked, by `skin|colour` (null: plain look). */
const bakedTops = new Map<string, HTMLCanvasElement | null>();

/** The coastline as a CSS mask image (cached per shape). */
function shapeMask(id: string): string {
  let m = masks.get(id);
  if (m === undefined) {
    const s = territoryShape(id);
    const doc = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${s.w} ${s.h}"><path d="${s.path}"/></svg>`;
    m = `url("data:image/svg+xml,${encodeURIComponent(doc)}")`;
    masks.set(id, m);
  }
  return m;
}

/** Wall height, as a share of the land's longer side on screen. */
const DEPTH = 0.085;
/**
 * The slab's lean: rotateX at rest (plus the drag tilt), the perspective
 * distance and the drop onto the platform as multiples of the land's width,
 * and the pivot (share of the slab box). Set inline by `apply()` (not CSS) so
 * the walls canvas always draws through the very transform the top face has.
 */
const BASE_RX = 50;
const PERSPECTIVE = 3.2;
const LIFT = 0.08;
const ORIGIN_X = 0.5;
const ORIGIN_Y = 0.58;

/** CSS px per skin texture period on the top face (as SkinFill draws it). */
const SKIN_PERIOD = 384;

/** Degrees of drag tilt at most, and per pixel dragged (soft clamp). */
const MAX_TILT = 30;
const DRAG_GAIN = 0.3;
const KEY_TILT = 22;
/** A press that moves less than this and lets go sooner is a tap. */
const TAP_PX = 6;
const TAP_MS = 350;
/** The bomb's fall, and how long the whole drop keeps the land busy. */
const FALL_MS = 450;
const DROP_MS = FALL_MS + 2600;
/** Length of the bomb-whistle cue (scripts/frontliner/sfx/war.mjs). */
const WHISTLE_SEC = 1.6;
/** The blast front's final radius, as a share of the slab's width. */
const BLAST_RADIUS = 0.6;
const HINT_KEY = "fl.landHintSeen";

function prefersReducedMotion(): boolean {
  try {
    return matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

/** Low effects or reduced motion: no spring, no fall, no shake. */
function still(): boolean {
  return isLowEffects() || prefersReducedMotion();
}

function soft(v: number, max: number): number {
  return max * Math.tanh(v / max);
}

function hintSeen(): boolean {
  try {
    return localStorage.getItem(HINT_KEY) === "1";
  } catch {
    return true;
  }
}

@customElement("party-land")
export class PartyLand extends LitElement {
  /** Slot index 0-3 (`index`; `slot` is taken by HTMLElement): picks the colour and the default coastline. */
  @property({ type: Number }) index = 0;
  /** Bare skin id, or null for the plain slot colour. */
  @property({ attribute: false }) skin: string | null = null;
  /** Chosen land (PARTY_LAND_IDS); null or unknown = the slot's default. */
  @property({ attribute: false }) land: string | null = null;
  @property({ type: Boolean }) empty = false;
  @property({ type: Boolean }) offline = false;
  @property({ type: Boolean }) local = false;
  @property({ type: Boolean }) leader = false;
  @property({ type: Boolean }) ready = false;
  /** Your own land: drag to tilt, tap to drop a bomb. */
  @property({ type: Boolean }) interactive = false;
  /**
   * The skin / land shown is a locker preview (hovered, not equipped): no
   * swap flash, and a small "Preview" tag.
   */
  @property({ type: Boolean }) preview = false;

  @state() private showHint = false;

  /** Bumped on a skin or land change: replays the swap flash. */
  private swapSeq = 0;
  private flashedSeq = 0;
  private dropping = false;
  private dropTimer: ReturnType<typeof setTimeout> | null = null;
  private impactSoundTimer: ReturnType<typeof setTimeout> | null = null;
  private blastRaf = 0;

  // Tilt state (degrees): current, velocity, target.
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
  private startAt = 0;
  private moved = false;
  private keys = new Set<string>();
  private wallsQueued = false;
  /** The skin's texture for the canvas, and which skin / colour it is. */
  private baked: HTMLCanvasElement | null = null;
  private bakedKey = "";
  private resizer: ResizeObserver | null = null;

  createRenderRoot() {
    return this;
  }

  connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener(LAND_BOMB_EVENT, this.onBombEvent);
    this.showHint = this.interactive && !hintSeen();
    if (typeof ResizeObserver !== "undefined") {
      this.resizer = new ResizeObserver(() => this.queueWalls());
      this.resizer.observe(this);
    }
    this.queueWalls();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener(LAND_BOMB_EVENT, this.onBombEvent);
    if (this.impactSoundTimer !== null) clearTimeout(this.impactSoundTimer);
    this.impactSoundTimer = null;
    this.resizer?.disconnect();
    this.resizer = null;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    cancelAnimationFrame(this.blastRaf);
    if (this.dropTimer !== null) clearTimeout(this.dropTimer);
    this.dropTimer = null;
    this.dropping = false;
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    // A real change flashes; hovering through the locker's previews (and
    // back to what you wear) does not.
    const previewing =
      this.preview || (changed.has("preview") && changed.get("preview"));
    if (
      !previewing &&
      ((changed.has("skin") && changed.get("skin") !== undefined) ||
        (changed.has("land") && changed.get("land") !== undefined))
    ) {
      this.swapSeq++;
    }
    if (changed.has("interactive")) {
      this.showHint = this.interactive && !hintSeen();
      if (!this.interactive) this.rest();
    }
  }

  private shapeId(): string {
    const i = ((this.index % 4) + 4) % 4;
    return (
      (this.empty ? null : partyLandOrNull(this.land)) ?? PARTY_SLOT_SHAPES[i]
    );
  }

  render() {
    const i = ((this.index % 4) + 4) % 4;
    const color = PARTY_SLOT_COLORS[i];
    const shapeId = this.shapeId();
    const shape = territoryShape(shapeId);
    const mask = shapeMask(shapeId);
    const maskStyle = `-webkit-mask-image:${mask};mask-image:${mask}`;
    const coast = svg`<svg
      class="party-land-coast"
      viewBox="0 0 ${shape.w} ${shape.h}"
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
    ><path d=${shape.path} vector-effect="non-scaling-stroke"></path></svg>`;

    const classes = [
      "party-land",
      this.empty ? "is-empty" : "is-member",
      this.offline ? "is-offline" : "",
      this.local ? "is-local" : "",
      this.leader ? "is-leader" : "",
      this.ready ? "is-ready" : "",
      this.interactive ? "is-interactive" : "",
      this.preview ? "is-preview" : "",
    ].join(" ");

    const slab = this.empty
      ? html`<div class="party-land-slab">${coast}</div>`
      : html`<div class="party-land-slab">
          <div class="party-land-top" style=${maskStyle}>
            <span class="party-land-sheen"></span>
          </div>
          ${
            this.swapSeq > 0
              ? html`<span
                  class="party-land-swap"
                  data-seq=${this.swapSeq}
                  style=${maskStyle}
                ></span>`
              : nothing
          }
          ${
            this.interactive
              ? html`<div
                    class="party-land-scar"
                    style=${maskStyle}
                    aria-hidden="true"
                  ></div>
                  <div class="party-land-blast" aria-hidden="true"></div>`
              : nothing
          }
        </div>`;

    const walls = this.empty
      ? nothing
      : html`<canvas class="party-land-canvas" aria-hidden="true"></canvas>`;

    return html`
      <div
        class=${classes}
        style="--slot-color:${color};--slot-i:${i}"
        aria-hidden=${this.interactive ? "false" : "true"}
      >
        <div class="party-land-pedestal"><span></span></div>
        <div class="party-land-shadow">
          ${this.empty ? nothing : html`<span style=${maskStyle}></span>`}
        </div>
        ${
          this.interactive
            ? html`<div
                class="party-land-figure"
                role="button"
                tabindex="0"
                aria-label=${translateText("locker.drop_bomb_hint")}
                title=${translateText("locker.drop_bomb_hint")}
                @pointerdown=${this.onPointerDown}
                @pointermove=${this.onPointerMove}
                @pointerup=${this.onPointerUp}
                @pointercancel=${this.onPointerCancel}
                @lostpointercapture=${this.onPointerCancel}
                @keydown=${this.onKeyDown}
                @keyup=${this.onKeyUp}
                @blur=${this.onBlur}
              >
                ${walls} ${slab}
                <div class="party-land-sky" aria-hidden="true"></div>
              </div>`
            : html`<div class="party-land-figure">${walls} ${slab}</div>`
        }
        ${
          this.showHint
            ? html`<span class="party-land-hint hud-mono" aria-hidden="true"
                >${translateText("locker.drag_hint")}</span
              >`
            : nothing
        }
        ${
          this.preview
            ? html`<span class="party-land-preview-tag hud-mono"
                >${translateText("inventory.preview_tag")}</span
              >`
            : nothing
        }
      </div>
    `;
  }

  protected updated(changed: PropertyValues<this>): void {
    if (
      changed.has("land") ||
      changed.has("skin") ||
      changed.has("index") ||
      changed.has("empty") ||
      changed.has("interactive")
    ) {
      this.queueWalls();
    }
    // Restart the swap flash animation on every skin or land change.
    if (
      (changed.has("skin") || changed.has("land")) &&
      this.swapSeq > 0 &&
      this.swapSeq !== this.flashedSeq
    ) {
      this.flashedSeq = this.swapSeq;
      const el = this.querySelector<HTMLElement>(".party-land-swap");
      if (el) {
        el.classList.remove("run");
        void el.offsetWidth;
        el.classList.add("run");
      }
    }
  }

  // ---- Input ---------------------------------------------------------------

  /**
   * The game's own nuke cues: the tail of the falling whistle over the
   * bomb's short fall, then the atom blast on impact.
   */
  private playDropSounds(fallMs: number): void {
    if (fallMs > 0) {
      playCue("bomb-whistle", Math.max(0, WHISTLE_SEC - fallMs / 1000));
    }
    if (this.impactSoundTimer !== null) clearTimeout(this.impactSoundTimer);
    this.impactSoundTimer = setTimeout(() => {
      this.impactSoundTimer = null;
      playCue("atom-hit");
    }, fallMs);
  }

  private onBombEvent = (e: Event) => {
    if (!this.interactive) return;
    const d = (e as CustomEvent<LandBombDetail | null>).detail;
    const effect =
      d !== null && d !== undefined && d.effect !== undefined
        ? d.effect
        : extraEquipped("effect");
    this.drop(effect);
  };

  private onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 || this.pointerId !== null) return;
    this.pointerId = e.pointerId;
    this.startX = e.clientX;
    this.startY = e.clientY;
    this.startAt = performance.now();
    this.moved = false;
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };

  private onPointerMove = (e: PointerEvent) => {
    if (e.pointerId !== this.pointerId) return;
    const dx = e.clientX - this.startX;
    const dy = e.clientY - this.startY;
    if (!this.moved) {
      if (Math.hypot(dx, dy) < TAP_PX) return;
      this.moved = true;
      this.grab();
      this.hideHint();
    }
    this.aim(soft(-dy * DRAG_GAIN, MAX_TILT), soft(dx * DRAG_GAIN, MAX_TILT));
  };

  private onPointerUp = (e: PointerEvent) => {
    if (e.pointerId !== this.pointerId) return;
    this.pointerId = null;
    const tap = !this.moved && performance.now() - this.startAt < TAP_MS;
    if (this.moved) this.letGo();
    if (tap) this.drop(extraEquipped("effect"));
  };

  private onPointerCancel = (e: PointerEvent) => {
    if (e.pointerId !== this.pointerId) return;
    this.pointerId = null;
    if (this.moved) this.letGo();
  };

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (!e.repeat) this.drop(extraEquipped("effect"));
      return;
    }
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

  private onBlur = () => {
    this.keys.clear();
    if (this.held) this.letGo();
  };

  private keyAim(): void {
    if (!this.held) this.grab();
    this.hideHint();
    const k = this.keys;
    const x =
      (k.has("ArrowUp") ? KEY_TILT : 0) - (k.has("ArrowDown") ? KEY_TILT : 0);
    const y =
      (k.has("ArrowRight") ? KEY_TILT : 0) -
      (k.has("ArrowLeft") ? KEY_TILT : 0);
    this.aim(x, y);
  }

  private hideHint(): void {
    if (!this.showHint) return;
    this.showHint = false;
    try {
      localStorage.setItem(HINT_KEY, "1");
    } catch {
      // No storage: the hint shows again next visit.
    }
  }

  // ---- Tilt ----------------------------------------------------------------

  private slabEl(): HTMLElement | null {
    return this.querySelector<HTMLElement>(".party-land-slab");
  }

  private grab(): void {
    this.held = true;
    this.querySelector(".party-land")?.classList.add("is-tilting");
  }

  private aim(x: number, y: number): void {
    this.tx = x;
    this.ty = y;
    if (still()) {
      this.rx = x;
      this.ry = y;
      this.apply();
    } else {
      this.kick();
    }
  }

  private letGo(): void {
    this.held = false;
    this.tx = 0;
    this.ty = 0;
    if (still()) {
      this.rest();
    } else {
      this.kick();
    }
  }

  /** Straight back to rest, no animation. */
  private rest(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.held = false;
    this.pointerId = null;
    this.keys.clear();
    this.rx = this.ry = this.vx = this.vy = this.tx = this.ty = 0;
    this.querySelector(".party-land")?.classList.remove("is-tilting");
    this.apply();
  }

  private kick(): void {
    if (this.raf || document.hidden) return;
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.step);
  }

  private step = (now: number) => {
    let dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    // Held: a stiff follow with a little weight; released: a softer spring
    // with a small overshoot, back to rest.
    const k = this.held ? 260 : 150;
    const c = this.held ? 30 : 15;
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
    if (settled || !this.isConnected) {
      this.rest();
      return;
    }
    this.apply();
    this.raf = requestAnimationFrame(this.step);
  };

  /** Puts the slab at the current tilt, then redraws its walls. */
  private apply(): void {
    const el = this.slabEl();
    if (!el) return;
    el.style.transformOrigin = `${ORIGIN_X * 100}% ${ORIGIN_Y * 100}%`;
    el.style.transform = this.slabTransform();
    this.paintWalls();
  }

  /** The slab's lean now: translateY, perspective, rotateX, rotateY. */
  private lean(): [number, number, number, number] {
    const measured =
      this.querySelector<HTMLElement>(".party-land")?.clientWidth ?? 0;
    const w = measured > 0 ? measured : 150;
    return [
      Number((w * LIFT).toFixed(2)),
      Number((w * PERSPECTIVE).toFixed(1)),
      Number((BASE_RX + this.rx).toFixed(2)),
      Number(this.ry.toFixed(2)),
    ];
  }

  private slabTransform(): string {
    const [lift, persp, rx, ry] = this.lean();
    return (
      `translateY(${lift}px) perspective(${persp}px) ` +
      `rotateX(${rx}deg) rotateY(${ry}deg)`
    );
  }

  /**
   * The same transform as a matrix, built by hand (not parsed back from the
   * style: not every browser's DOMMatrix parses perspective()).
   */
  private slabMatrix(): DOMMatrixReadOnly {
    const [lift, persp, rx, ry] = this.lean();
    const p = new DOMMatrix();
    p.m34 = -1 / persp;
    return new DOMMatrix()
      .translate(0, lift)
      .multiply(p)
      .rotate(rx, 0, 0)
      .rotate(0, ry, 0);
  }

  // ---- Walls ---------------------------------------------------------------

  private queueWalls(): void {
    if (this.wallsQueued) return;
    this.wallsQueued = true;
    requestAnimationFrame(() => {
      this.wallsQueued = false;
      this.apply();
    });
  }

  /**
   * Loads the skin's texture for the canvas when the skin changed. A texture
   * baked before is used at once (hovering through the locker's skins must
   * not flash the plain colour for a frame); a new one keeps the previous
   * look until it is ready.
   */
  private bakeTop(): void {
    const color = PARTY_SLOT_COLORS[((this.index % 4) + 4) % 4];
    const key = `${this.skin ?? ""}|${color}`;
    if (key === this.bakedKey) return;
    this.bakedKey = key;
    if (this.skin === null) {
      this.baked = null;
      return;
    }
    const known = bakedTops.get(key);
    if (known !== undefined) {
      this.baked = known;
      return;
    }
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    void bakeSlabSkin(this.skin, color, SKIN_PERIOD * dpr).then((c) => {
      bakedTops.set(key, c);
      // A handful is plenty (the bakes themselves stay cached in SkinFill).
      if (bakedTops.size > 12) {
        const first = bakedTops.keys().next().value;
        if (first !== undefined) bakedTops.delete(first);
      }
      if (this.bakedKey !== key) return;
      this.baked = c;
      this.queueWalls();
    });
  }

  /** Redraws the slab (LandSlab.ts) as it leans now. */
  private paintWalls(): void {
    if (!this.isConnected || this.empty) return;
    const canvas = this.querySelector<HTMLCanvasElement>(".party-land-canvas");
    const slab = this.slabEl();
    if (!canvas || !slab) return;
    const cw = canvas.clientWidth;
    const ch = canvas.clientHeight;
    const boxW = slab.offsetWidth;
    const boxH = slab.offsetHeight;
    if (cw === 0 || ch === 0 || boxW === 0 || boxH === 0) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const pw = Math.round(cw * dpr);
    const ph = Math.round(ch * dpr);
    if (canvas.width !== pw) canvas.width = pw;
    if (canvas.height !== ph) canvas.height = ph;
    const ctx = canvas.getContext("2d");
    if (ctx === null) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    const matrix = this.slabMatrix();
    const id = this.shapeId();
    const shape = territoryShape(id);
    const scale = Math.min(boxW / shape.w, boxH / shape.h);
    const i = ((this.index % 4) + 4) % 4;
    this.bakeTop();
    drawSlab(
      ctx,
      id,
      {
        matrix,
        originX: boxW * ORIGIN_X,
        originY: boxH * ORIGIN_Y,
        boxW,
        boxH,
        boxX: slab.offsetLeft - canvas.offsetLeft,
        boxY: slab.offsetTop - canvas.offsetTop,
        depth: DEPTH * Math.max(shape.w, shape.h) * scale,
      },
      {
        color: PARTY_SLOT_COLORS[i],
        skin: this.skin,
        baked: this.baked,
        period: SKIN_PERIOD,
      },
    );
  }

  // ---- Bomb ----------------------------------------------------------------

  /**
   * Drops one bomb on the land in effect `effect`'s look (null: the plain
   * bomb). Ignored while a drop is playing.
   */
  drop(effect: string | null): void {
    if (!this.interactive || this.empty || this.dropping) return;
    const root = this.querySelector<HTMLElement>(".party-land");
    const sky = this.querySelector<HTMLElement>(".party-land-sky");
    const blastLayer = this.querySelector<HTMLElement>(".party-land-blast");
    const scar = this.querySelector<HTMLElement>(".party-land-scar");
    if (!root || !sky || !blastLayer || !scar) return;
    if (typeof root.animate !== "function") return;
    this.hideHint();
    this.dropping = true;
    const calm = still();
    const shape = territoryShape(this.shapeId());
    // The impact point: the island's label spot (well inside the coast).
    const lx = (shape.label.x / shape.w) * 100;
    const ly = (shape.label.y / shape.h) * 100;
    const [core, rim] = (effect === null
      ? undefined
      : EFFECT_BLAST_COLORS[effect]) ?? ["#ffd27a", "#ff5a1f"];
    const fall = calm ? 0 : FALL_MS;
    this.playDropSounds(fall);

    sky.replaceChildren();
    blastLayer.replaceChildren();
    scar.replaceChildren();

    if (!calm) {
      // The bomb falls from above onto the impact point. The figure is not
      // tilted, so find where the point lands on screen: a probe on the
      // slab's top face (it leans in 3D) measured against the sky layer.
      const probe = document.createElement("span");
      probe.style.cssText = `position:absolute;left:${lx}%;top:${ly}%;width:0;height:0`;
      scar.appendChild(probe);
      const pr = probe.getBoundingClientRect();
      const sr = sky.getBoundingClientRect();
      probe.remove();
      const px = sr.width > 0 ? ((pr.left - sr.left) / sr.width) * 100 : lx;
      const py = sr.height > 0 ? ((pr.top - sr.top) / sr.height) * 100 : ly;
      const bomb = document.createElement("div");
      bomb.className = "party-land-bomb";
      bomb.style.left = `${px}%`;
      bomb.style.top = `${py}%`;
      bomb.style.backgroundImage = ATOM_BOMB_ART;
      sky.appendChild(bomb);
      bomb.animate(
        [
          {
            transform:
              "translate(-50%,-100%) translate(40%,-260%) rotate(-160deg) scale(1.25)",
            opacity: 0,
          },
          { opacity: 1, offset: 0.2 },
          {
            transform: "translate(-50%,-100%) translate(0,0) rotate(-178deg)",
            opacity: 1,
          },
        ],
        {
          duration: fall,
          easing: "cubic-bezier(.5,0,.95,.6)",
          fill: "forwards",
        },
      );
      bomb.animate([{ opacity: 1 }, { opacity: 0 }], {
        delay: fall - 10,
        duration: 40,
        fill: "forwards",
      });
    }

    const at = (el: HTMLElement, w: number) => {
      el.style.left = `${lx}%`;
      el.style.top = `${ly}%`;
      el.style.width = `${w}%`;
    };

    // The flash over the land (masked by the coast) and the fireball.
    const flash = document.createElement("div");
    flash.className = "party-land-flash";
    scar.appendChild(flash);
    flash.style.background = `radial-gradient(circle at ${lx}% ${ly}%, #fff 0%, #fff8e0 22%, ${core} 55%, ${rim} 100%)`;
    flash.animate([{ opacity: 0.85 }, { opacity: 0 }], {
      delay: fall,
      duration: calm ? 500 : 650,
      easing: "ease-out",
      fill: "forwards",
    });
    const crater = document.createElement("div");
    crater.className = "party-land-crater";
    at(crater, 30);
    crater.style.background = `radial-gradient(circle, rgb(8 5 4 / .95) 0%, rgb(26 14 9 / .9) 26%, rgb(58 30 16 / .7) 42%, color-mix(in srgb, ${rim} 30%, rgb(40 20 10 / .45)) 52%, transparent 68%)`;
    scar.appendChild(crater);
    crater.animate(
      [
        { opacity: 0, transform: "translate(-50%,-50%) scale(.4)" },
        {
          opacity: 1,
          transform: "translate(-50%,-50%) scale(1)",
          offset: 0.08,
        },
        {
          opacity: 1,
          transform: "translate(-50%,-50%) scale(1)",
          offset: 0.55,
        },
        { opacity: 0, transform: "translate(-50%,-50%) scale(1)" },
      ],
      { delay: fall, duration: 2500, fill: "both" },
    );
    if (!calm) {
      const fire = document.createElement("div");
      fire.className = "party-land-fireball";
      at(fire, 48);
      fire.style.background = `radial-gradient(circle, #fff 0%, #fff8e0 14%, ${core} 34%, ${rim} 58%, rgb(60 30 20 / .5) 72%, transparent 78%)`;
      blastLayer.appendChild(fire);
      fire.animate(
        [
          { transform: "translate(-50%,-50%) scale(.15)", opacity: 1 },
          {
            transform: "translate(-50%,-50%) scale(.9)",
            opacity: 1,
            offset: 0.3,
          },
          { transform: "translate(-50%,-50%) scale(1.1)", opacity: 0 },
        ],
        { delay: fall, duration: 1000, easing: "ease-out", fill: "forwards" },
      );
      // The land shakes (the whole piece; the tilt is untouched).
      root.animate(
        [
          { transform: "translate(0,0)" },
          { transform: "translate(-5px,3px)" },
          { transform: "translate(5px,-3px)" },
          { transform: "translate(-3px,2px)" },
          { transform: "translate(2px,-1px)" },
          { transform: "translate(0,0)" },
        ],
        { delay: fall, duration: 320 },
      );
      this.playBlast(blastLayer, effect, lx, ly, fall);
    }

    if (this.dropTimer !== null) clearTimeout(this.dropTimer);
    this.dropTimer = setTimeout(
      () => {
        this.dropTimer = null;
        this.dropping = false;
        sky.replaceChildren();
        blastLayer.replaceChildren();
        scar.replaceChildren();
      },
      calm ? fall + 2600 : DROP_MS,
    );
  }

  /** The effect's in-game blast (BlastCanvas.ts) on a canvas over the land. */
  private playBlast(
    layer: HTMLElement,
    effect: string | null,
    lx: number,
    ly: number,
    delay: number,
  ): void {
    const look = blastLook(effect, false) ?? DEFAULT_BLAST_LOOK;
    const canvas = document.createElement("canvas");
    canvas.className = "party-land-blast-canvas";
    canvas.style.left = `${lx}%`;
    canvas.style.top = `${ly}%`;
    canvas.style.width = `${BLAST_RADIUS * 100 * blastCanvasScale()}%`;
    layer.appendChild(canvas);
    const w = canvas.offsetWidth;
    const ctx = canvas.getContext("2d");
    if (!ctx || w <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(w * dpr);
    ctx.scale(dpr, dpr);
    let start = 0;
    const frame = (now: number) => {
      if (!canvas.isConnected) return;
      if (start === 0) start = now + delay;
      const ms = now - start;
      if (ms >= 0) drawBlast(ctx, w, look, ms, now / 1000);
      if (ms < BLAST_MS + 400) this.blastRaf = requestAnimationFrame(frame);
    };
    cancelAnimationFrame(this.blastRaf);
    this.blastRaf = requestAnimationFrame(frame);
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "party-land": PartyLand;
  }
}
