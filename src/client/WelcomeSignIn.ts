import { assetUrl } from "@openfront/shared/AssetUrls";
import { html, LitElement, nothing, type TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import { discordLogin, googleLogin } from "./Auth";
import "./components/CapIcon";
import { translateText } from "./Utils";
import { WELCOME_BONUS_CAPS, welcomeBonusText } from "./WelcomePrompt";

// The guest sign-in prompt ("Sign in and get 3,000 CAPS free") and the
// "+3,000 CAPS welcome bonus" toast. Loaded on demand by WelcomePrompt.ts;
// the server decides and pays the bonus (edge/src/core/economy/welcome.ts).

const t = (key: string, params?: Record<string, string | number>) =>
  translateText(`welcome_signin.${key}`, params);

const STYLE = `
welcome-signin-modal .wsi-backdrop { animation: wsi-fade 180ms ease-out both; }
welcome-signin-modal .wsi-card { animation: wsi-pop 260ms cubic-bezier(.2,.9,.3,1.2) both; }
welcome-signin-modal .wsi-cap { animation: wsi-float 3.2s ease-in-out infinite; }
welcome-signin-modal .wsi-glow {
  background: radial-gradient(closest-side, rgba(251,191,36,.45), rgba(251,191,36,0));
  animation: wsi-pulse 2.6s ease-in-out infinite;
}
welcome-signin-modal .wsi-shine {
  background: linear-gradient(100deg, #fde68a 0%, #fbbf24 35%, #f59e0b 60%, #fde68a 100%);
  background-size: 200% 100%;
  -webkit-background-clip: text; background-clip: text; color: transparent;
  animation: wsi-shine 4s linear infinite;
}
welcome-bonus-toast .wbt { animation: wbt-in 420ms cubic-bezier(.2,.9,.3,1.3) both; }
welcome-bonus-toast .wbt.wbt-out { animation: wbt-out 260ms ease-in both; }
welcome-bonus-toast .wbt-spark { animation: wbt-spark 900ms ease-out both; }
@keyframes wsi-fade { from { opacity: 0 } to { opacity: 1 } }
@keyframes wsi-pop { from { opacity: 0; transform: translateY(12px) scale(.96) } to { opacity: 1; transform: none } }
@keyframes wsi-float { 0%,100% { transform: translateY(0) rotate(-4deg) } 50% { transform: translateY(-6px) rotate(4deg) } }
@keyframes wsi-pulse { 0%,100% { opacity: .55; transform: scale(.95) } 50% { opacity: 1; transform: scale(1.08) } }
@keyframes wsi-shine { from { background-position: 200% 0 } to { background-position: 0 0 } }
@keyframes wbt-in { from { opacity: 0; transform: translate(-50%, -16px) scale(.9) } to { opacity: 1; transform: translate(-50%, 0) } }
@keyframes wbt-out { to { opacity: 0; transform: translate(-50%, -12px) scale(.96) } }
@keyframes wbt-spark { from { opacity: 1; transform: translate(0,0) scale(1) } to { opacity: 0; transform: translate(var(--dx), var(--dy)) scale(.3) } }
@media (prefers-reduced-motion: reduce) {
  welcome-signin-modal *, welcome-bonus-toast * { animation: none !important; }
}
`;

function ensureStyle(): void {
  if (document.getElementById("welcome-signin-style")) return;
  const style = document.createElement("style");
  style.id = "welcome-signin-style";
  style.textContent = STYLE;
  document.head.appendChild(style);
}

const check = html`<svg
  viewBox="0 0 20 20"
  fill="currentColor"
  class="w-3.5 h-3.5"
  aria-hidden="true"
>
  <path
    fill-rule="evenodd"
    d="M16.7 5.3a1 1 0 0 1 0 1.4l-7.5 7.5a1 1 0 0 1-1.4 0L3.3 9.7a1 1 0 1 1 1.4-1.4l3.8 3.8 6.8-6.8a1 1 0 0 1 1.4 0Z"
    clip-rule="evenodd"
  />
</svg>`;

@customElement("welcome-signin-modal")
export class WelcomeSignInModal extends LitElement {
  @state() private isOpen = false;
  @state() private providers: readonly string[] | null = null;
  private returnFocus: HTMLElement | null = null;

  createRenderRoot() {
    return this;
  }

  open(): void {
    if (this.isOpen) return;
    ensureStyle();
    this.returnFocus =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    this.isOpen = true;
    window.addEventListener("keydown", this.onKeyDown);
    this.loadProviders();
    void this.updateComplete.then(() =>
      this.querySelector<HTMLElement>("[data-welcome-primary]")?.focus(),
    );
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    window.removeEventListener("keydown", this.onKeyDown);
    this.returnFocus?.focus?.();
    this.returnFocus = null;
  }

  disconnectedCallback(): void {
    window.removeEventListener("keydown", this.onKeyDown);
    super.disconnectedCallback();
  }

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      this.close();
    }
  };

  private loadProviders(): void {
    if (this.providers !== null) return;
    void import("./FrontlinerApi")
      .then((api) => api.fetchLoginProviders())
      .then(
        (p) => (this.providers = p),
        () => (this.providers = ["discord"]),
      );
  }

  private benefit(key: string): TemplateResult {
    return html`<li class="flex items-start gap-2.5">
      <span
        class="mt-0.5 shrink-0 grid place-items-center w-5 h-5 rounded-full bg-amber-400/15 text-amber-300 ring-1 ring-amber-300/30"
        >${check}</span
      >
      <span class="text-sm text-white/80 leading-snug">${t(key)}</span>
    </li>`;
  }

  /** The headline, its amount highlighted (one key, so it translates whole). */
  private renderTitle(caps: string): TemplateResult {
    const full = t("title", { caps });
    const amount = t("title_amount", { caps });
    const at = full.indexOf(amount);
    if (at < 0) return html`${full}`;
    return html`${full.slice(0, at)}<span class="wsi-shine whitespace-nowrap"
        >${amount}</span
      >${full.slice(at + amount.length)}`;
  }

  render() {
    if (!this.isOpen) return nothing;
    const caps = welcomeBonusText(WELCOME_BONUS_CAPS);
    // Discord is shown until the list says otherwise: every deployment has it.
    const providers = this.providers ?? ["discord"];
    return html`
      <div
        class="wsi-backdrop fixed inset-0 z-[10050] flex items-center justify-center bg-black/70 backdrop-blur-sm px-4 py-6"
        @click=${(e: MouseEvent) => {
          if (e.target === e.currentTarget) this.close();
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="welcome-signin-title"
          data-welcome-signin
          class="wsi-card relative w-full max-w-[420px] max-h-full overflow-y-auto rounded-2xl border border-amber-300/25 bg-gradient-to-b from-[#1b1f27] to-[#0d1015] shadow-[0_24px_80px_rgba(0,0,0,.6),0_0_0_1px_rgba(255,255,255,.04)_inset] text-white"
        >
          <div
            class="pointer-events-none absolute inset-x-0 top-0 h-40 rounded-t-2xl bg-[radial-gradient(120%_100%_at_50%_0%,rgba(245,158,11,.22),rgba(245,158,11,0))]"
          ></div>
          <button
            type="button"
            class="absolute top-3 right-3 z-10 grid place-items-center w-8 h-8 rounded-full text-white/50 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
            aria-label=${t("close")}
            @click=${() => this.close()}
          >
            <svg viewBox="0 0 20 20" class="w-4 h-4" aria-hidden="true">
              <path
                d="M5 5l10 10M15 5L5 15"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
              />
            </svg>
          </button>

          <div
            class="relative px-6 pt-7 pb-6 sm:px-8 sm:pt-8 flex flex-col items-center text-center"
          >
            <div class="relative w-24 h-24 mb-3 grid place-items-center">
              <div class="wsi-glow absolute inset-0 rounded-full"></div>
              <div
                class="wsi-cap relative drop-shadow-[0_6px_16px_rgba(245,158,11,.45)]"
              >
                <cap-icon .size=${72}></cap-icon>
              </div>
            </div>
            <span
              class="mb-2 inline-flex items-center gap-1.5 rounded-full border border-amber-300/30 bg-amber-400/10 px-3 py-1 text-[11px] font-black uppercase tracking-[0.18em] text-amber-200"
              >${t("badge")}</span
            >
            <h2
              id="welcome-signin-title"
              class="text-2xl sm:text-[28px] font-black leading-tight tracking-tight"
            >
              ${this.renderTitle(caps)}
            </h2>
            <p class="mt-2 text-sm text-white/55">${t("subtitle")}</p>

            <ul
              class="mt-5 w-full flex flex-col gap-2.5 text-left rounded-xl bg-white/[0.04] border border-white/[0.06] p-4"
            >
              ${this.benefit("benefit_progress")}
              ${this.benefit("benefit_skins")} ${this.benefit("benefit_ranked")}
            </ul>

            <div class="mt-6 w-full flex flex-col gap-2.5">
              ${
                providers.includes("discord")
                  ? html`<button
                      type="button"
                      data-welcome-primary
                      data-login="discord"
                      @click=${() => discordLogin()}
                      class="w-full min-h-[52px] px-5 py-3 rounded-xl bg-[#5865F2] hover:bg-[#4752C4] text-white font-bold tracking-wide flex items-center justify-center gap-3 shadow-lg shadow-[#5865F2]/25 transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
                    >
                      <img
                        src=${assetUrl("images/DiscordLogo.svg")}
                        alt=""
                        class="w-6 h-6"
                      />
                      <span>${t("discord")}</span>
                    </button>`
                  : nothing
              }
              ${
                providers.includes("google")
                  ? html`<button
                      type="button"
                      data-login="google"
                      @click=${() => void googleLogin()}
                      class="w-full min-h-[48px] px-5 py-3 rounded-xl bg-white hover:bg-[#f2f3f4] text-[#1f1f1f] font-bold tracking-wide flex items-center justify-center gap-3 transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#4285F4]"
                    >
                      <img
                        src=${assetUrl("images/GoogleLogo.svg")}
                        alt=""
                        class="w-5 h-5"
                      />
                      <span>${t("google")}</span>
                    </button>`
                  : nothing
              }
              <button
                type="button"
                data-welcome-later
                @click=${() => this.close()}
                class="w-full py-2.5 rounded-xl text-sm font-semibold text-white/55 hover:text-white hover:bg-white/5 transition-colors cursor-pointer"
              >
                ${t("later")}
              </button>
            </div>
            <p class="mt-1 text-[11px] text-white/35">${t("fine_print")}</p>
          </div>
        </div>
      </div>
    `;
  }
}

/** Opens the prompt (one element, created on first use). */
export function showWelcomeSignIn(): void {
  let el = document.querySelector<WelcomeSignInModal>("welcome-signin-modal");
  if (!el) {
    el = document.createElement("welcome-signin-modal") as WelcomeSignInModal;
    document.body.appendChild(el);
  }
  el.open();
}

const SPARKS = 10;

@customElement("welcome-bonus-toast")
export class WelcomeBonusToast extends LitElement {
  caps = WELCOME_BONUS_CAPS;
  @state() private leaving = false;

  createRenderRoot() {
    return this;
  }

  connectedCallback(): void {
    super.connectedCallback();
    setTimeout(() => (this.leaving = true), 6_000);
    setTimeout(() => this.remove(), 6_300);
  }

  render() {
    const sparks = Array.from({ length: SPARKS }, (_, i) => {
      const a = (i / SPARKS) * Math.PI * 2;
      const r = 46 + (i % 3) * 10;
      return html`<span
        class="wbt-spark absolute left-6 top-1/2 w-1.5 h-1.5 -mt-[3px] rounded-full ${
          i % 2 ? "bg-amber-300" : "bg-yellow-100"
        }"
        style="--dx:${Math.round(Math.cos(a) * r)}px;--dy:${Math.round(
          Math.sin(a) * r,
        )}px;animation-delay:${120 + (i % 4) * 40}ms"
      ></span>`;
    });
    return html`<div
      role="status"
      aria-live="polite"
      data-welcome-toast
      class="wbt ${
        this.leaving ? "wbt-out" : ""
      } fixed left-1/2 top-[calc(env(safe-area-inset-top)+72px)] z-[10060] flex items-center gap-3 rounded-full border border-amber-300/40 bg-gradient-to-r from-[#2a1f0a] via-[#3a2a0c] to-[#2a1f0a] pl-2.5 pr-5 py-2 shadow-[0_12px_40px_rgba(0,0,0,.5),0_0_24px_rgba(245,158,11,.25)] text-white max-w-[calc(100vw-32px)]"
    >
      <span class="relative grid place-items-center w-9 h-9 shrink-0">
        ${sparks}
        <cap-icon .size=${30}></cap-icon>
      </span>
      <span class="flex flex-col leading-tight">
        <span class="text-base font-black text-amber-200 tabular-nums"
          >${translateText("welcome_signin.toast", {
            caps: welcomeBonusText(this.caps),
          })}</span
        >
        <span class="text-xs text-white/60"
          >${translateText("welcome_signin.toast_sub")}</span
        >
      </span>
    </div>`;
  }
}

/** The one-time "+3,000 CAPS welcome bonus" celebration. */
export function celebrateWelcomeBonus(caps: number): void {
  ensureStyle();
  document.querySelector("welcome-bonus-toast")?.remove();
  const el = document.createElement("welcome-bonus-toast") as WelcomeBonusToast;
  el.caps = caps;
  document.body.appendChild(el);
}
