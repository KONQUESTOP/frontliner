import { html, LitElement, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import { textDirection, translateText } from "../../../Utils";
import { SEGMENTS } from "../../BootCamp";
import "./RookIcon";

/** What Boot Camp's comms card shows; built by BootCampOverlay. */
export interface CardView {
  mode: "briefing" | "step" | "result" | "regroup";
  title: string;
  body: string;
  /** The game is paused waiting for the player: show the "Paused" header. */
  paused: boolean;
  /** Progress index, 0 (briefing) to SEGMENTS. */
  index: number;
  /** The body is a nudge for a refused action: shake, amber. */
  nudge: boolean;
  /** The step's done line (mode "result"), and a second line under it. */
  result: string | null;
  resultHint: string | null;
  /** The army step's "Max army a → b" chip and its "Set 40%" button. */
  armyChip: string | null;
  armyButton: boolean;
  /** The silo's reload, 0..1, while charging. */
  charge: number | null;
  /** The fast-forward chip's text, while the game runs fast. */
  fast: string | null;
  /** One-line card docked to a corner (screens under 520 px tall). */
  compact: boolean;
  /** The corner the compact card docks to (the target may be under it). */
  side: "left" | "right";
  /** The full card's top, in px: below the top-right HUD when they'd overlap. */
  top: number;
}

const GLASS =
  "bg-[rgb(8_14_30/0.85)] backdrop-blur-md border text-white shadow-[0_8px_32px_rgb(0_0_0/0.45)]";
const BORDER = {
  step: "border-[rgb(125_211_252/0.7)] shadow-[0_0_18px_rgb(34_225_255/0.25)]",
  result: "border-emerald-400 shadow-[0_0_22px_rgb(52_211_153/0.45)]",
  regroup: "border-amber-400 shadow-[0_0_22px_rgb(251_191_36/0.35)]",
  briefing:
    "border-[rgb(125_211_252/0.85)] shadow-[0_0_28px_rgb(34_225_255/0.3)]",
} as const;
const MONO =
  "font-mono uppercase tracking-[0.14em] text-[10px] leading-none text-sky-300/90";

/**
 * Rook's comms card: the step's title and one line, the 6-segment progress
 * bar, Skip, and the green "done" flash. Its buttons call back into the
 * overlay; everything else is pointer-events: none so the map stays usable.
 */
@customElement("boot-camp-card")
export class BootCampCard extends LitElement {
  @property({ attribute: false }) view: CardView | null = null;
  @property({ attribute: false }) onDeploy: () => void = () => {};
  @property({ attribute: false }) onSkip: () => void = () => {};
  @property({ attribute: false }) onArmyOk: () => void = () => {};

  createRenderRoot() {
    return this;
  }

  render() {
    const v = this.view;
    if (v === null) return nothing;
    return html`
      <style>
        @keyframes bc-shake {
          0%,
          100% {
            translate: 0 0;
          }
          25% {
            translate: -7px 0;
          }
          75% {
            translate: 7px 0;
          }
        }
        @keyframes bc-in {
          from {
            opacity: 0;
            transform: translateY(-6px);
          }
        }
        @keyframes bc-done {
          0% {
            box-shadow: 0 0 0 0 rgb(52 211 153 / 0.6);
          }
          100% {
            box-shadow: 0 0 0 14px rgb(52 211 153 / 0);
          }
        }
        .bc-shake {
          animation: bc-shake 0.22s ease-in-out 2;
        }
        .bc-in {
          animation: bc-in 0.2s ease-out;
        }
        .bc-done {
          animation: bc-done 0.9s ease-out;
        }
        @media (prefers-reduced-motion: reduce) {
          .bc-shake,
          .bc-in,
          .bc-done {
            animation: none;
          }
        }
      </style>
      ${
        v.mode === "briefing"
          ? this.renderBriefing(v)
          : v.compact
            ? this.renderCompact(v)
            : this.renderFull(v)
      }
    `;
  }

  private renderBriefing(v: CardView) {
    // Docked low, so the rival name pills on the map above stay readable.
    if (v.compact) {
      return html`<div
        class="fixed inset-x-0 bottom-0 z-[1001] flex justify-center p-2 pointer-events-none"
      >
        <div
          data-bc-card
          dir=${textDirection()}
          class="bc-in pointer-events-auto w-[min(96vw,520px)] rounded-xl px-3 py-2.5 ${GLASS} ${BORDER.briefing}"
        >
          <div class="flex items-center gap-2.5">
            <rook-icon .size=${28}></rook-icon>
            <div class="min-w-0 flex-1">
              <h2 class="m-0 text-base font-extrabold leading-tight text-white">
                ${v.title}
              </h2>
              <p class="m-0 mt-0.5 text-xs leading-snug text-sky-100/90">
                ${v.body}
              </p>
            </div>
          </div>
          <div class="mt-2 flex items-center gap-2">
            <button
              type="button"
              data-bc-deploy
              class="min-h-11 flex-1 rounded-lg bg-[#22e1ff] px-4 py-2 text-base font-extrabold uppercase tracking-wider text-[#04121f] shadow-[0_0_18px_rgb(34_225_255/0.45)] hover:bg-cyan-200 focus-visible:outline-2 focus-visible:outline-white"
              @click=${() => this.onDeploy()}
            >
              ${translateText("ftut.intro.start")}
            </button>
            <button
              type="button"
              data-bc-skip
              class="min-h-11 shrink-0 bg-transparent px-2 text-xs text-sky-200/70 underline-offset-2 hover:text-white hover:underline"
              @click=${() => this.onSkip()}
            >
              ${translateText("ftut.skip")}
            </button>
          </div>
        </div>
      </div>`;
    }
    return html`<div
      class="fixed inset-x-0 bottom-0 z-[1001] flex justify-center p-4 sm:pb-8 pointer-events-none"
    >
      <div
        data-bc-card
        dir=${textDirection()}
        class="bc-in pointer-events-auto w-[min(92vw,480px)] rounded-2xl px-5 py-4 ${GLASS} ${BORDER.briefing}"
      >
        <div class="flex items-center gap-3">
          <rook-icon .size=${44}></rook-icon>
          <div class="min-w-0">
            <div class=${MONO}>${translateText("ftut.rook")}</div>
            <h2
              class="m-0 mt-1 text-xl sm:text-2xl font-extrabold leading-tight text-white"
            >
              ${v.title}
            </h2>
          </div>
        </div>
        <p class="mt-3 mb-0 text-base leading-snug text-sky-100/90">
          ${v.body}
        </p>
        <button
          type="button"
          data-bc-deploy
          class="mt-4 w-full min-h-11 rounded-xl bg-[#22e1ff] px-4 py-3 text-lg font-extrabold uppercase tracking-wider text-[#04121f] shadow-[0_0_18px_rgb(34_225_255/0.45)] hover:bg-cyan-200 focus-visible:outline-2 focus-visible:outline-white"
          @click=${() => this.onDeploy()}
        >
          ${translateText("ftut.intro.start")}
        </button>
        <button
          type="button"
          data-bc-skip
          class="mt-1 w-full min-h-11 bg-transparent text-sm text-sky-200/70 underline-offset-2 hover:text-white hover:underline"
          @click=${() => this.onSkip()}
        >
          ${translateText("ftut.skip")}
        </button>
      </div>
    </div>`;
  }

  private renderFull(v: CardView) {
    const border = BORDER[v.mode === "briefing" ? "step" : v.mode];
    return html`<div
      data-bc-card
      dir=${textDirection()}
      style="top: ${v.top}px"
      class="bc-in fixed left-1/2 -translate-x-1/2 z-[1001] pointer-events-none w-[min(94vw,540px)] rounded-xl px-4 py-3 ${GLASS} ${border} ${
        v.mode === "result" ? "bc-done" : ""
      }"
    >
      <div class="flex items-start gap-3">
        <rook-icon .size=${28} class="mt-0.5"></rook-icon>
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-2">
            <span class=${MONO}>${translateText("ftut.rook")}</span>
            ${
              v.paused && v.mode === "step"
                ? html`<span
                    data-bc-paused
                    class="min-w-0 truncate rounded bg-amber-400/15 px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-amber-300"
                    >${translateText("ftut.paused")}</span
                  >`
                : nothing
            }
            ${
              v.fast !== null
                ? html`<span
                    data-bc-fast
                    class="rounded bg-emerald-400/15 px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-emerald-300 animate-pulse"
                    >${v.fast}</span
                  >`
                : nothing
            }
            <button
              type="button"
              data-bc-skip
              class="pointer-events-auto ms-auto shrink-0 whitespace-nowrap min-h-11 -my-3 -me-2 px-2 bg-transparent text-xs text-sky-200/70 hover:text-white hover:underline"
              @click=${() => this.onSkip()}
            >
              ${translateText("ftut.skip")}
            </button>
          </div>
          ${this.renderBody(v)} ${this.renderProgress(v)}
        </div>
      </div>
    </div>`;
  }

  private renderBody(v: CardView) {
    if (v.mode === "result") {
      return html`<div
          class="mt-1 flex items-center gap-2 text-base sm:text-lg font-extrabold text-emerald-300"
        >
          <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
            <circle cx="10" cy="10" r="9" fill="rgb(52 211 153 / 0.2)" />
            <path
              d="M5.5 10.5l3 3 6-7"
              fill="none"
              stroke="currentColor"
              stroke-width="2.2"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
          <span data-bc-result>${v.result ?? v.title}</span>
        </div>
        ${
          v.resultHint !== null
            ? html`<div class="mt-0.5 text-sm text-sky-100/80">
                ${v.resultHint}
              </div>`
            : nothing
        }`;
    }
    if (v.mode === "regroup") {
      return html`<div
        data-bc-regroup
        class="mt-1 text-base sm:text-lg font-extrabold text-amber-300"
      >
        ${v.body}
      </div>`;
    }
    return html`
      <div class="mt-0.5 text-base sm:text-lg font-extrabold leading-tight">
        ${v.title}
      </div>
      <div
        data-bc-body
        class="mt-0.5 text-sm sm:text-base leading-snug text-balance ${
          v.nudge ? "bc-shake text-amber-300 font-semibold" : "text-sky-100/90"
        }"
      >
        ${v.body}
      </div>
      ${
        v.charge !== null
          ? html`<div
              class="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10"
              role="progressbar"
              aria-valuemin="0"
              aria-valuemax="100"
              aria-valuenow=${Math.round(v.charge * 100)}
            >
              <div
                class="h-full rounded-full bg-emerald-400 transition-[width] duration-200"
                style="width: ${Math.round(v.charge * 100)}%"
              ></div>
            </div>`
          : nothing
      }
      ${
        v.armyChip !== null || v.armyButton
          ? html`<div class="mt-2 flex flex-wrap items-center gap-2">
              ${
                v.armyChip !== null
                  ? html`<span
                      data-bc-army-chip
                      class="rounded-md border border-sky-300/40 bg-sky-300/10 px-2 py-1 font-mono text-xs font-bold text-sky-100"
                      >${v.armyChip}</span
                    >`
                  : nothing
              }
              ${
                v.armyButton
                  ? html`<button
                      type="button"
                      data-bc-army-ok
                      class="pointer-events-auto ms-auto min-h-11 rounded-lg bg-[#22e1ff] px-4 py-2 text-sm font-extrabold uppercase tracking-wider text-[#04121f] shadow-[0_0_14px_rgb(34_225_255/0.4)] hover:bg-cyan-200"
                      @click=${() => this.onArmyOk()}
                    >
                      ${translateText("ftut.army.ok")}
                    </button>`
                  : nothing
              }
            </div>`
          : nothing
      }
    `;
  }

  private renderProgress(v: CardView) {
    return html`<div
      class="mt-2 flex gap-1"
      role="progressbar"
      aria-valuemin="0"
      aria-valuemax=${SEGMENTS}
      aria-valuenow=${v.index}
      aria-label=${translateText("ftut.progress", {
        current: Math.max(1, v.index),
        total: SEGMENTS,
      })}
    >
      ${Array.from(
        { length: SEGMENTS },
        (_, i) =>
          html`<i
            class="h-1 flex-1 rounded-full ${
              i < v.index
                ? "bg-[#22e1ff] shadow-[0_0_6px_rgb(34_225_255/0.6)]"
                : i === v.index
                  ? "bg-[#22e1ff]/40"
                  : "bg-white/12"
            }"
          ></i>`,
      )}
    </div>`;
  }

  /** Under 520 px tall: one line docked top-left (top-right if the target is there). */
  private renderCompact(v: CardView) {
    const border = BORDER[v.mode === "briefing" ? "step" : v.mode];
    const line =
      v.mode === "result"
        ? (v.result ?? v.title)
        : v.mode === "regroup"
          ? v.body
          : `${v.title}: ${v.body}`;
    return html`<div
      data-bc-card
      dir=${textDirection()}
      class="bc-in fixed top-2 ${
        v.side === "left" ? "left-2" : "right-2"
      } z-[1001] pointer-events-none w-[min(340px,calc(100vw-16px))] rounded-lg px-2 py-1.5 ${GLASS} ${border} ${
        v.mode === "result" ? "bc-done" : ""
      }"
    >
      <div class="flex items-center gap-2">
        <rook-icon .size=${28}></rook-icon>
        <div class="min-w-0 flex-1">
          <div
            data-bc-body
            class="text-xs font-semibold leading-tight line-clamp-4 ${
              v.mode === "result"
                ? "text-emerald-300"
                : v.mode === "regroup" || v.nudge
                  ? "text-amber-300"
                  : "text-white"
            } ${v.nudge ? "bc-shake" : ""}"
          >
            ${line}
          </div>
          <div class="mt-1 flex items-center gap-1">
            ${Array.from(
              { length: SEGMENTS },
              (_, i) =>
                html`<i
                  class="size-1.5 rounded-full ${
                    i < v.index ? "bg-[#22e1ff]" : "bg-white/20"
                  }"
                ></i>`,
            )}
            ${
              v.fast !== null
                ? html`<span
                    class="ms-1 font-mono text-[9px] font-bold uppercase text-emerald-300"
                    >${v.fast}</span
                  >`
                : v.paused && v.mode === "step"
                  ? html`<span
                      class="ms-1 font-mono text-[9px] font-bold uppercase text-amber-300"
                      >${translateText("ftut.paused")}</span
                    >`
                  : nothing
            }
          </div>
        </div>
        ${
          v.armyButton
            ? html`<button
                type="button"
                data-bc-army-ok
                class="pointer-events-auto min-h-11 min-w-11 rounded-md bg-[#22e1ff] px-2 text-xs font-extrabold text-[#04121f]"
                @click=${() => this.onArmyOk()}
              >
                ${translateText("ftut.army.ok")}
              </button>`
            : nothing
        }
        <button
          type="button"
          data-bc-skip
          aria-label=${translateText("ftut.skip")}
          title=${translateText("ftut.skip")}
          class="pointer-events-auto min-h-11 min-w-11 -my-1.5 -me-1 bg-transparent text-lg leading-none text-sky-200/70 hover:text-white"
          @click=${() => this.onSkip()}
        >
          ×
        </button>
      </div>
    </div>`;
  }
}
