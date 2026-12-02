import { html, LitElement } from "lit";
import { customElement } from "lit/decorators.js";
import { trackBootCamp } from "./BootCampFlags";
import "./hud/layers/bootcamp/RookIcon";
import { textDirection, translateText } from "./Utils";

/**
 * The first-visit Boot Camp offer (docs/BootCamp.md): "New recruit?", a big
 * cyan Start Boot Camp, a quiet Not now and an X. A boot interrupt
 * (BootInterrupts.ts, "bootcamp-offer"), on the web and on game portals
 * alike. Loaded on demand like the other homepage modals (LazyModals.ts):
 * Main only reaches it through `import()`, so the homepage chunk never
 * carries it, nor Rook's icon from the game client's bootcamp folder.
 */
@customElement("boot-camp-offer")
export class BootCampOffer extends LitElement {
  /** Called once with the player's answer; the element then removes itself. */
  onAnswer: (start: boolean) => void = () => {};

  private answered = false;

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    window.addEventListener("keydown", this.onKey, true);
    trackBootCamp("bootcamp_offer_shown");
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("keydown", this.onKey, true);
  }

  firstUpdated() {
    this.querySelector<HTMLButtonElement>("[data-bootcamp-start]")?.focus();
  }

  private onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    this.answer(false);
  };

  private answer(start: boolean) {
    if (this.answered) return;
    this.answered = true;
    trackBootCamp(start ? "bootcamp_offer_accept" : "bootcamp_offer_dismiss");
    this.remove();
    this.onAnswer(start);
  }

  render() {
    return html`
      <div
        class="fixed inset-0 z-[10000] flex items-center justify-center bg-[rgb(2_6_14/0.7)] px-4 backdrop-blur-sm"
        @click=${(e: MouseEvent) => {
          if (e.target === e.currentTarget) this.answer(false);
        }}
      >
        <div
          dir=${textDirection()}
          role="dialog"
          aria-modal="true"
          aria-labelledby="bootcamp-offer-title"
          class="relative w-full max-w-sm rounded-2xl border border-sky-300 bg-[rgb(8_14_30/0.92)] p-5 text-white shadow-[0_0_40px_rgb(56_189_248/0.35)] max-sm:p-4"
          data-bootcamp-offer
        >
          <button
            class="absolute end-2 top-2 flex size-11 items-center justify-center rounded-lg text-white/60 hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-sky-300"
            aria-label=${translateText("ftut.offer.close")}
            title=${translateText("ftut.offer.close")}
            @click=${() => this.answer(false)}
            data-bootcamp-close
          >
            <svg viewBox="0 0 20 20" class="size-5" aria-hidden="true">
              <path
                d="M5 5l10 10M15 5L5 15"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
              />
            </svg>
          </button>
          <div class="flex items-center gap-3 pe-10">
            <rook-icon .size=${48}></rook-icon>
            <h2
              id="bootcamp-offer-title"
              class="text-xl font-extrabold uppercase italic tracking-wide text-sky-200"
            >
              ${translateText("ftut.offer.title")}
            </h2>
          </div>
          <p class="mt-3 text-sm leading-relaxed text-white/85">
            ${translateText("ftut.offer.body")}
          </p>
          <button
            class="mt-4 flex h-12 w-full items-center justify-center rounded-xl bg-gradient-to-b from-cyan-300 to-sky-500 text-base font-black uppercase tracking-wider text-slate-950 shadow-[0_0_24px_rgb(34_225_255/0.45)] hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            @click=${() => this.answer(true)}
            data-bootcamp-start
          >
            ${translateText("ftut.offer.start")}
          </button>
          <button
            class="mx-auto mt-2 block min-h-11 px-3 text-sm font-semibold text-white/60 underline-offset-4 hover:text-white hover:underline focus-visible:outline-2 focus-visible:outline-sky-300"
            @click=${() => this.answer(false)}
            data-bootcamp-later
          >
            ${translateText("ftut.offer.later")}
          </button>
        </div>
      </div>
    `;
  }
}

/** Opens the offer; resolves true for Start Boot Camp, false otherwise. */
export function showBootCampOffer(): Promise<boolean> {
  return new Promise((resolve) => {
    const el = document.createElement("boot-camp-offer") as BootCampOffer;
    el.onAnswer = resolve;
    document.body.appendChild(el);
  });
}
