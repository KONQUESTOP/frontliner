import { renderNumber } from "@openfront/engine-lib/Format";
import { html, LitElement, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import { setBootcampDone } from "../../../BootCampFlags";
import { gamePortal } from "../../../GamePortal";
import { textDirection, translateText } from "../../../Utils";
import "./RookIcon";

export interface BootCampStats {
  /** From Deploy to the win, in ms. */
  timeMs: number;
  /** Tiles held at the win. */
  tiles: number;
  rivals: number;
}

export type BootCampNext = "play" | "menu" | "replay";

const PARTICLES = 18;
const SHORT_HEIGHT = 520;

/**
 * "Stripes earned": Boot Camp's end card, in the home page's neon look
 * (navy glass, cyan border) with a CSS particle burst. On show it marks
 * Boot Camp done (fl_bootcamp_done=1) and tells the portal it's a happy
 * moment. Phase 1's reward is the local "Recruit" badge on the card.
 */
@customElement("boot-camp-end")
export class BootCampEnd extends LitElement {
  @property({ attribute: false }) stats: BootCampStats | null = null;
  @property({ attribute: false }) onNext: (choice: BootCampNext) => void =
    () => {};

  private marked = false;

  createRenderRoot() {
    return this;
  }

  updated() {
    if (this.stats === null || this.marked) return;
    this.marked = true;
    // Never throws: blocked storage (private mode, a portal iframe) still
    // shows the card.
    setBootcampDone();
    void gamePortal.happytime();
  }

  private time(ms: number): string {
    const s = Math.max(0, Math.round(ms / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  }

  render() {
    const st = this.stats;
    if (st === null) return nothing;
    // Short screens (a landscape phone, an 821x462 portal frame): no
    // particles or body line, tighter spacing, so it all fits.
    const short = window.innerHeight < SHORT_HEIGHT;
    const stat = (label: string, value: string) =>
      html`<div
        class="flex-1 rounded-lg border border-sky-300/25 bg-sky-300/5 px-2 py-2 text-center"
      >
        <div
          class="font-mono text-[10px] uppercase tracking-[0.14em] text-sky-300/80"
        >
          ${label}
        </div>
        <div class="mt-1 text-lg sm:text-xl font-extrabold tabular-nums">
          ${value}
        </div>
      </div>`;
    return html`
      <style>
        @keyframes bc-burst {
          0% {
            opacity: 1;
            transform: rotate(var(--a)) translateY(0) scale(1);
          }
          100% {
            opacity: 0;
            transform: rotate(var(--a)) translateY(var(--d)) scale(0.4);
          }
        }
        @keyframes bc-end-in {
          from {
            opacity: 0;
            transform: scale(0.94);
          }
        }
        .bc-particle {
          animation: bc-burst 1.3s cubic-bezier(0.2, 0.7, 0.3, 1) forwards;
        }
        .bc-end-in {
          animation: bc-end-in 0.35s ease-out;
        }
        @media (prefers-reduced-motion: reduce) {
          .bc-particle {
            display: none;
          }
          .bc-end-in {
            animation: none;
          }
        }
      </style>
      <div
        class="fixed inset-0 z-[1002] flex justify-center overflow-y-auto bg-[rgb(2_6_16/0.72)] ${
          short ? "p-2" : "p-4"
        }"
      >
        <div
          data-bc-end
          dir=${textDirection()}
          class="bc-end-in relative my-auto w-[min(92vw,460px)] rounded-2xl border border-[rgb(125_211_252)] bg-[rgb(8_14_30/0.85)] ${
            short ? "px-4 py-3" : "px-5 py-5"
          } text-white shadow-[0_0_40px_rgb(34_225_255/0.3)] backdrop-blur-md"
        >
          <div
            class="pointer-events-none absolute top-10 left-1/2 size-0 ${
              short ? "hidden" : ""
            }"
            aria-hidden="true"
          >
            ${Array.from(
              { length: PARTICLES },
              (_, i) =>
                html`<i
                  class="bc-particle absolute block size-1.5 rounded-full ${
                    i % 3 === 0
                      ? "bg-amber-300"
                      : i % 3 === 1
                        ? "bg-[#22e1ff]"
                        : "bg-white"
                  }"
                  style="--a: ${(360 / PARTICLES) * i}deg; --d: -${
                    70 + (i % 4) * 22
                  }px"
                ></i>`,
            )}
          </div>
          <div class="flex flex-col items-center text-center">
            <rook-icon .size=${short ? 28 : 48}></rook-icon>
            <span
              data-bc-badge
              class="mt-2 rounded-full border border-amber-300/70 bg-amber-300/15 px-3 py-0.5 font-mono text-[11px] font-bold uppercase tracking-[0.16em] text-amber-200"
              >★ ${translateText("ftut.won.badge")}</span
            >
            <h2
              class="m-0 mt-2 text-2xl sm:text-3xl font-extrabold tracking-tight text-white"
            >
              ${translateText("ftut.won.title")}
            </h2>
            ${
              short
                ? nothing
                : html`<p
                    class="mt-2 mb-0 text-sm sm:text-base text-sky-100/90"
                  >
                    ${translateText("ftut.won.body")}
                  </p>`
            }
          </div>
          <div class="${short ? "mt-2" : "mt-4"} flex gap-2">
            ${stat(translateText("ftut.won.stat_time"), this.time(st.timeMs))}
            ${stat(translateText("ftut.won.stat_land"), renderNumber(st.tiles))}
            ${stat(translateText("ftut.won.stat_rivals"), String(st.rivals))}
          </div>
          <div class="${short ? "mt-2" : "mt-4"} flex flex-col gap-2">
            <button
              type="button"
              data-bc-next="play"
              class="min-h-11 rounded-xl bg-[#22e1ff] px-4 py-3 text-base sm:text-lg font-extrabold uppercase tracking-wider text-[#04121f] shadow-[0_0_18px_rgb(34_225_255/0.45)] hover:bg-cyan-200"
              @click=${() => this.onNext("play")}
            >
              ${translateText("ftut.won.play")}
            </button>
            <div class="flex gap-2">
              <button
                type="button"
                data-bc-next="menu"
                class="min-h-11 flex-1 rounded-xl border border-sky-300/40 bg-white/5 px-3 py-2 text-sm font-bold text-white hover:bg-white/10"
                @click=${() => this.onNext("menu")}
              >
                ${translateText("ftut.won.menu")}
              </button>
              <button
                type="button"
                data-bc-next="replay"
                class="min-h-11 flex-1 rounded-xl border border-sky-300/40 bg-white/5 px-3 py-2 text-sm font-bold text-white hover:bg-white/10"
                @click=${() => this.onNext("replay")}
              >
                ${translateText("ftut.won.replay")}
              </button>
            </div>
          </div>
          <div
            data-bc-credit
            class="mt-3 text-center font-mono text-[10px] tracking-wider text-sky-200/50"
          >
            ${translateText("ftut.credit")}
          </div>
        </div>
      </div>
    `;
  }
}
