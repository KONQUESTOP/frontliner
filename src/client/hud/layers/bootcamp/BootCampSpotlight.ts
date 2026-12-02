import { html, LitElement, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import { textDirection } from "../../../Utils";
import type { Point, Rect } from "../../BootCamp";

/** How far a centred pill's middle stays from the screen's edges, in px. */
const PILL_EDGE_PX = 64;
/** Largest dim hole around a HUD element, in px. */
const HUD_HOLE_MAX_PX = 120;

/** A circle on screen, in px. */
export interface ScreenCircle {
  x: number;
  y: number;
  r: number;
}

/** Where things sit this frame; BootCampOverlay passes it from its rAF loop. */
export interface SpotlightFrame {
  /** The map marker (ring and pill), or null. */
  ring: ScreenCircle | null;
  /** The HUD element outlined on its own rect, or null. */
  outline: Rect | null;
  /** One screen point per rival name pill (null hides that pill). */
  rivals: readonly (Point | null)[];
  /** Amber boxes on sprites (port, warship), with their side in px. */
  boxes: readonly Point[];
  boxPx: number;
  /** Where the low-troops chip points: the top middle of the troop bar. */
  lowTroopsAt: Point | null;
}

/**
 * Boot Camp's spotlight: a 55% dim with a soft round hole over the target
 * (a CSS radial-gradient mask whose centre comes from CSS variables, so
 * following the camera never re-renders or relayouts), the cyan ring and
 * amber pill, the idle hand, the HUD outline, the rival name pills, the
 * "Incoming!" banner and the low-troops chip. pointer-events: none
 * throughout: the map and HUD under it stay usable.
 */
@customElement("boot-camp-spotlight")
export class BootCampSpotlight extends LitElement {
  /** "full": dim everything (briefing); "hole": dim around the target. */
  @property({ attribute: false }) dim: "none" | "hole" | "full" = "none";
  @property({ attribute: false }) pill: string | null = null;
  @property({ attribute: false }) idleHand = false;
  /** Idle re-pause: the ring pulses harder for a moment. */
  @property({ attribute: false }) pulse = false;
  @property({ attribute: false }) rivalNames: readonly {
    text: string;
    color: string;
  }[] = [];
  @property({ attribute: false }) boxCount = 0;
  @property({ attribute: false }) banner: string | null = null;
  @property({ attribute: false }) lowTroops: string | null = null;

  private last: SpotlightFrame | null = null;

  createRenderRoot() {
    return this;
  }

  /** Moves everything to this frame's positions, without a Lit render. */
  frame(f: SpotlightFrame) {
    this.last = f;
    const st = this.style;
    const hole =
      f.outline !== null
        ? {
            x: (f.outline.left + f.outline.right) / 2,
            y: (f.outline.top + f.outline.bottom) / 2,
            // Capped: a wide slider keeps its ends dimmed but outlined.
            r: Math.min(
              HUD_HOLE_MAX_PX,
              Math.max(
                f.outline.right - f.outline.left,
                f.outline.bottom - f.outline.top,
              ) /
                2 +
                10,
            ),
          }
        : f.ring;
    st.setProperty("--bc-x", `${hole?.x ?? -9999}px`);
    st.setProperty("--bc-y", `${hole?.y ?? -9999}px`);
    st.setProperty("--bc-r", `${hole?.r ?? 0}px`);

    const ring = this.querySelector<HTMLElement>("[data-bc-ring]");
    if (ring) {
      ring.style.display = f.ring === null ? "none" : "";
      if (f.ring !== null) {
        const r = f.ring.r;
        ring.style.transform = `translate(${f.ring.x - r}px, ${f.ring.y - r}px)`;
        ring.style.width = ring.style.height = `${r * 2}px`;
      }
    }
    const pill = this.querySelector<HTMLElement>("[data-bc-pill]");
    if (pill) {
      const at = f.ring ?? (hole && { ...hole, r: hole.r - 6 });
      pill.style.display = at === null ? "none" : "";
      if (at && f.outline !== null) {
        // Above a HUD element.
        // Kept on screen: the phone build bar hugs the right edge.
        const x = Math.min(
          Math.max(at.x, PILL_EDGE_PX),
          window.innerWidth - PILL_EDGE_PX,
        );
        pill.style.transform = `translate(${x}px, ${f.outline.top - 10}px) translate(-50%, -100%)`;
      } else if (at) {
        // Beside the map target, on the side with room.
        const right = at.x + at.r + 160 < window.innerWidth;
        const x = right ? at.x + at.r + 8 : at.x - at.r - 8;
        pill.style.transform = `translate(${x}px, ${at.y}px) translate(${
          right ? "0" : "-100%"
        }, -50%)`;
      }
    }
    const hand = this.querySelector<HTMLElement>("[data-bc-hand]");
    if (hand && hole) {
      hand.style.transform = `translate(${hole.x + Math.min(hole.r, 40) * 0.35}px, ${
        hole.y + Math.min(hole.r, 40) * 0.35
      }px)`;
    }
    const outline = this.querySelector<HTMLElement>("[data-bc-outline]");
    if (outline) {
      const o = f.outline;
      outline.style.display = o === null ? "none" : "";
      if (o !== null) {
        outline.style.transform = `translate(${o.left - 4}px, ${o.top - 4}px)`;
        outline.style.width = `${o.right - o.left + 8}px`;
        outline.style.height = `${o.bottom - o.top + 8}px`;
      }
    }
    // Rival name pills keep clear of the ring, the amber pill and the card.
    const avoid: DOMRect[] = [];
    const pillEl = this.querySelector<HTMLElement>("[data-bc-pill]");
    if (pillEl && pillEl.style.display !== "none") {
      avoid.push(pillEl.getBoundingClientRect());
    }
    if (f.ring !== null) {
      const r = f.ring;
      avoid.push(new DOMRect(r.x - r.r, r.y - r.r, r.r * 2, r.r * 2));
    }
    const card = document.querySelector("[data-bc-card]");
    const cardRect = card?.getBoundingClientRect() ?? null;
    this.querySelectorAll<HTMLElement>("[data-bc-rival]").forEach((el, i) => {
      const p = f.rivals[i] ?? null;
      el.style.display = p === null ? "none" : "";
      if (p === null) return;
      // Its territory is off screen: a pill at the edge would point at ours.
      if (
        p.x < 0 ||
        p.y < 0 ||
        p.x > window.innerWidth ||
        p.y > window.innerHeight
      ) {
        el.style.display = "none";
        return;
      }
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      const hit = (x: number, y: number) =>
        avoid.find(
          (a) =>
            x - w / 2 < a.right &&
            a.left < x + w / 2 &&
            y - h / 2 < a.bottom &&
            a.top < y + h / 2,
        );
      // Kept on screen; hidden rather than moved off the territory, where
      // it would only repeat the map's own name label.
      const x = Math.min(
        Math.max(p.x, w / 2 + 4),
        window.innerWidth - w / 2 - 4,
      );
      const y = p.y;
      const top = y - h / 2;
      const underCard =
        cardRect !== null &&
        cardRect.width > 0 &&
        x - w / 2 < cardRect.right &&
        cardRect.left < x + w / 2 &&
        top < cardRect.bottom &&
        cardRect.top < y + h / 2;
      if (
        hit(x, y) !== undefined ||
        underCard ||
        top < 0 ||
        y + h / 2 > window.innerHeight
      ) {
        el.style.display = "none";
        return;
      }
      el.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
    });
    this.querySelectorAll<HTMLElement>("[data-bc-box]").forEach((el, i) => {
      const p = f.boxes[i];
      el.style.display = p === undefined ? "none" : "";
      if (p !== undefined) {
        const s = f.boxPx;
        el.style.transform = `translate(${p.x - s / 2}px, ${p.y - s / 2}px)`;
        el.style.width = el.style.height = `${s}px`;
      }
    });
    const chip = this.querySelector<HTMLElement>("[data-bc-low-troops]");
    if (chip) {
      const p = f.lowTroopsAt;
      chip.style.display = p === null ? "none" : "";
      if (p !== null) {
        chip.style.transform = `translate(${p.x}px, ${p.y - 8}px) translate(-50%, -100%)`;
      }
    }
  }

  updated() {
    // New elements (a pill, the hand) start where the last frame put things.
    if (this.last !== null) this.frame(this.last);
  }

  render() {
    const dim = this.dim;
    return html`
      <style>
        boot-camp-spotlight {
          --bc-x: -9999px;
          --bc-y: -9999px;
          --bc-r: 0px;
        }
        .bc-dim {
          position: fixed;
          inset: 0;
          background: rgb(0 0 0 / 0.55);
          transition: opacity 0.25s ease-out;
        }
        .bc-dim-hole {
          -webkit-mask-image: radial-gradient(
            circle at var(--bc-x) var(--bc-y),
            transparent calc(var(--bc-r) * 1.15),
            #000 calc(var(--bc-r) * 1.15 + 48px)
          );
          mask-image: radial-gradient(
            circle at var(--bc-x) var(--bc-y),
            transparent calc(var(--bc-r) * 1.15),
            #000 calc(var(--bc-r) * 1.15 + 48px)
          );
        }
        @keyframes bc-ring {
          0%,
          100% {
            box-shadow:
              0 0 0 0 rgb(34 225 255 / 0.55),
              inset 0 0 12px rgb(34 225 255 / 0.35);
          }
          50% {
            box-shadow:
              0 0 0 10px rgb(34 225 255 / 0),
              inset 0 0 18px rgb(34 225 255 / 0.5);
          }
        }
        @keyframes bc-ring-pulse {
          0%,
          100% {
            scale: 1;
          }
          50% {
            scale: 1.18;
          }
        }
        @keyframes bc-tap {
          0%,
          100% {
            translate: 0 0;
            scale: 1;
          }
          45% {
            translate: -4px -4px;
            scale: 0.92;
          }
        }
        @keyframes bc-outline {
          0%,
          100% {
            box-shadow: 0 0 0 0 rgb(251 191 36 / 0.6);
          }
          50% {
            box-shadow: 0 0 0 6px rgb(251 191 36 / 0);
          }
        }
        @keyframes bc-vignette {
          0% {
            opacity: 0;
          }
          20% {
            opacity: 1;
          }
          100% {
            opacity: 0;
          }
        }
        @keyframes bc-banner {
          0% {
            opacity: 0;
            transform: translate(-50%, -8px);
          }
          12%,
          85% {
            opacity: 1;
            transform: translate(-50%, 0);
          }
          100% {
            opacity: 0;
          }
        }
        .bc-ring {
          animation: bc-ring 1.4s ease-in-out infinite;
        }
        .bc-ring-pulse {
          animation:
            bc-ring 1.4s ease-in-out infinite,
            bc-ring-pulse 0.5s ease-in-out 3;
        }
        .bc-hand svg {
          animation: bc-tap 1.1s ease-in-out infinite;
        }
        .bc-outline {
          animation: bc-outline 1.2s ease-in-out infinite;
        }
        .bc-vignette {
          background: radial-gradient(
            ellipse at center,
            transparent 45%,
            rgb(220 38 38 / 0.55) 100%
          );
          animation: bc-vignette 1.5s ease-out forwards;
        }
        .bc-banner {
          animation: bc-banner 1.5s ease-out forwards;
        }
        @media (prefers-reduced-motion: reduce) {
          .bc-ring,
          .bc-ring-pulse,
          .bc-hand svg,
          .bc-outline {
            animation: none;
          }
        }
      </style>
      <div
        class="fixed inset-0 z-[899] pointer-events-none overflow-hidden"
        dir=${textDirection()}
        aria-hidden="true"
      >
        <div
          class="bc-dim ${dim === "hole" ? "bc-dim-hole" : ""}"
          style="opacity: ${dim === "none" ? 0 : 1}"
        ></div>
        ${this.rivalNames.map(
          (r) =>
            html`<div
              data-bc-rival
              class="absolute top-0 left-0 whitespace-nowrap rounded-full border-2 px-3 py-1 text-sm sm:text-base font-extrabold text-white shadow-lg"
              style="display: none; background: ${r.color}cc; border-color: ${r.color}"
            >
              ${r.text}
            </div>`,
        )}
        ${Array.from(
          { length: this.boxCount },
          () =>
            html`<div
              data-bc-box
              class="absolute top-0 left-0 rounded-sm border-2 border-amber-400 shadow-[0_0_8px_rgb(251_191_36/0.6)]"
              style="display: none"
            ></div>`,
        )}
        <div
          data-bc-ring
          class="absolute top-0 left-0 rounded-full border-[3px] border-[#22e1ff] ${
            this.pulse ? "bc-ring-pulse" : "bc-ring"
          }"
          style="display: none"
        ></div>
        <div
          data-bc-outline
          class="bc-outline absolute top-0 left-0 rounded-lg border-2 border-amber-400"
          style="display: none"
        ></div>
        ${
          this.pill !== null
            ? html`<div
                data-bc-pill
                class="absolute top-0 left-0 whitespace-nowrap rounded-full bg-amber-400 px-3 py-1 text-sm font-extrabold uppercase tracking-wide text-[#1a1203] shadow-[0_2px_10px_rgb(0_0_0/0.5)]"
                style="display: none"
              >
                ${this.pill}
              </div>`
            : nothing
        }
        ${
          this.idleHand
            ? html`<div data-bc-hand class="bc-hand absolute top-0 left-0">
                ${HAND}
              </div>`
            : nothing
        }
        ${
          this.banner !== null
            ? html`<div class="bc-vignette fixed inset-0"></div>
                <div
                  data-bc-incoming
                  class="bc-banner fixed top-[38%] left-1/2 rounded-lg border-2 border-amber-300 bg-amber-400 px-5 py-2 text-base sm:text-xl font-extrabold uppercase tracking-wide text-[#1a1203] shadow-[0_0_30px_rgb(220_38_38/0.6)]"
                >
                  ${this.banner}
                </div>`
            : nothing
        }
        ${
          this.lowTroops !== null
            ? html`<div
                data-bc-low-troops
                class="absolute top-0 left-0 whitespace-nowrap rounded-md bg-red-600 px-2.5 py-1 text-xs sm:text-sm font-bold text-white shadow-lg"
                style="display: none"
              >
                ${this.lowTroops}
              </div>`
            : nothing
        }
      </div>
    `;
  }
}

/** An original pointing hand, drawn for Boot Camp (tap gesture). */
const HAND = html`<svg
  width="40"
  height="46"
  viewBox="0 0 40 46"
  aria-hidden="true"
  class="drop-shadow-[0_2px_4px_rgb(0_0_0/0.7)]"
>
  <path
    d="M12 4.5c0-2 1.6-3.5 3.5-3.5S19 2.5 19 4.5V18l2-.6c1.8-.5 3.6.6 4 2.4l.2.9 1.6-.4c1.8-.4 3.5.7 3.9 2.4l.2.8 1-.2c1.8-.3 3.5.9 3.8 2.7l.8 5.6c.6 4.4-1 8.8-4.4 11.7L30 45H14l-1.2-2.7C11.5 39.5 9 37 6.4 35.1l-3-2.2c-1.6-1.2-2-3.4-1-5.1 1-1.6 3.1-2.2 4.8-1.3L12 29Z"
    fill="#f8fafc"
    stroke="#0a1426"
    stroke-width="2"
    stroke-linejoin="round"
  />
  <path
    d="M19 18v8M25.2 20.7V27M31 23.4V28"
    stroke="#0a1426"
    stroke-width="1.6"
    stroke-linecap="round"
  />
</svg>`;
