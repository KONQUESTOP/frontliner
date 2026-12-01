import { assetUrl } from "@openfront/shared/AssetUrls";
import { html, LitElement, nothing, type TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import { discordLogin, googleLogin } from "./Auth";
import "./components/CapIcon";
import { openWebFrameSite } from "./OpenWebFrame";
import { translateText } from "./Utils";
import { WELCOME_BONUS_CAPS, welcomeBonusText } from "./WelcomePrompt";

// The guest sign-in prompt ("Sign in and get 3,000 CAPS free") and the
// "+3,000 CAPS welcome bonus" toast. Loaded on demand by WelcomePrompt.ts;
// the server decides and pays the bonus (edge/src/core/economy/welcome.ts).

const t = (key: string, params?: Record<string, string | number>) =>
  translateText(`welcome_signin.${key}`, params);

const STYLE = `
@property --wsi-a { syntax: "<angle>"; inherits: true; initial-value: 0deg; }
welcome-signin-modal .wsi-backdrop { animation: wsi-fade 220ms ease-out both; }
welcome-signin-modal .wsi-pop { animation: wsi-pop 420ms cubic-bezier(.16,1,.3,1) both; }
welcome-signin-modal .wsi-frame {
  --wsi-a: 30deg;
  background: conic-gradient(from var(--wsi-a), #f59e0b, #fde68a 12%, #f59e0b 25%, rgba(245,158,11,.25) 38%, #7c83ff 50%, rgba(245,158,11,.25) 62%, #f59e0b 75%, #fff3c4 87%, #f59e0b);
  animation: wsi-spin 7s linear infinite;
}
welcome-signin-modal .wsi-frame::before {
  content: ""; position: absolute; inset: -3px; border-radius: inherit; z-index: -1;
  background: inherit; filter: blur(22px); opacity: .5;
  animation: wsi-halo 3.2s ease-in-out infinite;
}
welcome-signin-modal .wsi-sweep {
  position: absolute; top: -20%; bottom: -20%; left: 0; width: 38%;
  background: linear-gradient(100deg, rgba(255,255,255,0) 0%, rgba(255,236,179,.07) 40%, rgba(255,255,255,.13) 50%, rgba(255,236,179,.07) 60%, rgba(255,255,255,0) 100%);
  transform: translateX(-120%) skewX(-12deg);
  animation: wsi-sweep 6.5s ease-in-out 900ms infinite;
}
welcome-signin-modal .wsi-rays {
  background: repeating-conic-gradient(from 0deg, rgba(253,230,138,.34) 0deg 7deg, rgba(253,230,138,0) 7deg 22.5deg);
  -webkit-mask: radial-gradient(closest-side, #000 30%, transparent 100%);
  mask: radial-gradient(closest-side, #000 30%, transparent 100%);
  animation: wsi-rot 18s linear infinite;
}
welcome-signin-modal .wsi-glow {
  background: radial-gradient(closest-side, rgba(251,191,36,.6), rgba(251,191,36,.18) 55%, rgba(251,191,36,0));
  animation: wsi-pulse 2.6s ease-in-out infinite;
}
welcome-signin-modal .wsi-ring {
  border: 2px solid rgba(253,230,138,.7);
  opacity: 0;
  animation: wsi-ring 2.8s cubic-bezier(.2,.7,.3,1) 250ms infinite;
}
welcome-signin-modal .wsi-cap { animation: wsi-float 3.2s ease-in-out infinite; }
welcome-signin-modal .wsi-cap-shine {
  background: linear-gradient(115deg, rgba(255,255,255,0) 35%, rgba(255,255,255,.85) 50%, rgba(255,255,255,0) 65%);
  background-size: 300% 100%;
  background-position: 100% 0;
  animation: wsi-cap-shine 3.6s ease-in-out 600ms infinite;
}
welcome-signin-modal .wsi-spark {
  width: 10px; height: 10px; margin: -5px 0 0 -5px;
  background: radial-gradient(closest-side, #fff, rgba(253,230,138,.9) 40%, rgba(253,230,138,0));
  clip-path: polygon(50% 0, 62% 38%, 100% 50%, 62% 62%, 50% 100%, 38% 62%, 0 50%, 38% 38%);
  animation: wsi-twinkle 2.2s ease-in-out infinite;
}
welcome-signin-modal .wsi-shine {
  background: linear-gradient(100deg, #fde68a 0%, #fbbf24 35%, #fff7d6 50%, #f59e0b 65%, #fde68a 100%);
  background-size: 200% 100%;
  -webkit-background-clip: text; background-clip: text; color: transparent;
  filter: drop-shadow(0 0 14px rgba(251,191,36,.45));
  animation: wsi-shine 4s linear infinite;
}
welcome-signin-modal .wsi-cta {
  box-shadow: 0 8px 24px rgba(88,101,242,.35), 0 0 0 1px rgba(255,255,255,.12) inset;
  animation: wsi-cta 2.4s ease-in-out infinite;
}
welcome-signin-modal .wsi-cta::after {
  content: ""; position: absolute; inset: 0; border-radius: inherit; pointer-events: none;
  background: linear-gradient(105deg, rgba(255,255,255,0) 40%, rgba(255,255,255,.28) 50%, rgba(255,255,255,0) 60%);
  background-size: 260% 100%; background-position: 130% 0;
  animation: wsi-cta-shine 3.8s ease-in-out 1.2s infinite;
}
welcome-signin-modal .wsi-cta:hover { transform: translateY(-1px); }
welcome-bonus-toast .wbt { animation: wbt-in 420ms cubic-bezier(.2,.9,.3,1.3) both; }
welcome-bonus-toast .wbt.wbt-out { animation: wbt-out 260ms ease-in both; }
welcome-bonus-toast .wbt-spark { animation: wbt-spark 900ms ease-out both; }
@keyframes wsi-fade { from { opacity: 0 } to { opacity: 1 } }
@keyframes wsi-pop { from { opacity: 0; transform: translateY(18px) scale(.9); filter: blur(6px) } to { opacity: 1; transform: none; filter: none } }
@keyframes wsi-spin { to { --wsi-a: 390deg } }
@keyframes wsi-halo { 0%,100% { opacity: .38 } 50% { opacity: .7 } }
@keyframes wsi-sweep { 0% { transform: translateX(-120%) skewX(-12deg) } 45%,100% { transform: translateX(330%) skewX(-12deg) } }
@keyframes wsi-rot { to { transform: rotate(360deg) } }
@keyframes wsi-float { 0%,100% { transform: translateY(0) rotate(-4deg) } 50% { transform: translateY(-6px) rotate(4deg) } }
@keyframes wsi-pulse { 0%,100% { opacity: .6; transform: scale(.92) } 50% { opacity: 1; transform: scale(1.1) } }
@keyframes wsi-ring { 0% { opacity: .9; transform: scale(.55) } 70%,100% { opacity: 0; transform: scale(1.35) } }
@keyframes wsi-cap-shine { 0% { background-position: 100% 0 } 40%,100% { background-position: 0 0 } }
@keyframes wsi-twinkle { 0%,100% { opacity: 0; transform: scale(.4) rotate(0deg) } 50% { opacity: 1; transform: scale(1) rotate(45deg) } }
@keyframes wsi-shine { from { background-position: 200% 0 } to { background-position: 0 0 } }
@keyframes wsi-cta { 0%,100% { box-shadow: 0 8px 24px rgba(88,101,242,.35), 0 0 0 1px rgba(255,255,255,.12) inset } 50% { box-shadow: 0 8px 34px rgba(88,101,242,.7), 0 0 22px rgba(124,131,255,.55), 0 0 0 1px rgba(255,255,255,.2) inset } }
@keyframes wsi-cta-shine { 0% { background-position: 130% 0 } 35%,100% { background-position: -30% 0 } }
@keyframes wbt-in { from { opacity: 0; transform: translate(-50%, -16px) scale(.9) } to { opacity: 1; transform: translate(-50%, 0) } }
@keyframes wbt-out { to { opacity: 0; transform: translate(-50%, -12px) scale(.96) } }
@keyframes wbt-spark { from { opacity: 1; transform: translate(0,0) scale(1) } to { opacity: 0; transform: translate(var(--dx), var(--dy)) scale(.3) } }
/* Low effects (EffectsQuality.ts) and reduced motion: a still card with a
   static glow (border, halo, coin glow), no sweep, burst or sparkles. */
html[data-fx="low"] welcome-signin-modal *, html[data-fx="low"] welcome-signin-modal *::before,
html[data-fx="low"] welcome-signin-modal *::after, html[data-fx="low"] welcome-bonus-toast * { animation: none !important; }
html[data-fx="low"] welcome-signin-modal .wsi-motion { display: none; }
html[data-fx="low"] welcome-signin-modal .wsi-frame::before { opacity: .5; }
@media (prefers-reduced-motion: reduce) {
  welcome-signin-modal *, welcome-signin-modal *::before, welcome-signin-modal *::after,
  welcome-bonus-toast * { animation: none !important; }
  welcome-signin-modal .wsi-motion { display: none; }
  welcome-signin-modal .wsi-frame::before { opacity: .5; }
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

  // In an itch.io / Newgrounds frame sign-in opens the site in a new tab and
  // says so in an alert, which this prompt would cover: step aside first.
  private signIn(login: () => void | Promise<void>): void {
    if (openWebFrameSite() !== null) this.close();
    void login();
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

  /** The headline coin: glow, slow rays, a burst ring, sparkles and a shine. */
  private renderCoin(): TemplateResult {
    const sparks = [
      [12, 22, 0],
      [86, 18, 700],
      [94, 62, 1300],
      [8, 70, 1800],
      [50, 2, 1000],
      [70, 92, 400],
    ];
    const capMask = `url(${assetUrl("images/BottleCapIcon.svg")}) center / contain no-repeat`;
    return html`<div
      class="relative w-36 h-36 -mt-3 mb-0.5 grid place-items-center"
      aria-hidden="true"
    >
      <div class="wsi-rays absolute -inset-6 rounded-full"></div>
      <div class="wsi-glow absolute inset-0 rounded-full"></div>
      <div class="wsi-ring wsi-motion absolute inset-3 rounded-full"></div>
      ${sparks.map(
        ([x, y, d]) =>
          html`<span
            class="wsi-spark wsi-motion absolute"
            style="left:${x}%;top:${y}%;animation-delay:${d}ms"
          ></span>`,
      )}
      <div
        class="wsi-cap relative drop-shadow-[0_8px_20px_rgba(245,158,11,.55)]"
      >
        <cap-icon .size=${92}></cap-icon>
        <div
          class="wsi-cap-shine wsi-motion absolute inset-0"
          style="-webkit-mask:${capMask};mask:${capMask}"
        ></div>
      </div>
    </div>`;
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

  /** "+1 Common crate" / "+1 Rare crate": the tickets the bonus pays too. */
  private crateChip(key: string, color: string) {
    return html`<span
      class="inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-extrabold"
      style="border-color:${color}66;background:${color}1f;color:${color};box-shadow:0 0 14px ${color}33"
    >
      <svg viewBox="0 0 24 24" class="w-4 h-4" aria-hidden="true">
        <rect
          x="3"
          y="9"
          width="18"
          height="11"
          rx="2"
          fill="currentColor"
          opacity="0.85"
        ></rect>
        <rect
          x="2"
          y="5"
          width="20"
          height="5"
          rx="1.5"
          fill="currentColor"
        ></rect>
        <rect x="10.5" y="8" width="3" height="5" rx="1" fill="#0b0d12"></rect>
      </svg>
      ${t(key)}
    </span>`;
  }

  render() {
    if (!this.isOpen) return nothing;
    const caps = welcomeBonusText(WELCOME_BONUS_CAPS);
    // Discord is shown until the list says otherwise: every deployment has it.
    const providers = this.providers ?? ["discord"];
    return html`
      <div
        class="wsi-backdrop fixed inset-0 z-[10050] flex items-center justify-center bg-black/70 backdrop-blur-md px-4 py-6"
        @click=${(e: MouseEvent) => {
          if (e.target === e.currentTarget) this.close();
        }}
      >
        <div class="wsi-pop relative w-full max-w-[420px] max-h-full flex">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="welcome-signin-title"
            data-welcome-signin
            class="wsi-frame relative w-full max-h-full flex rounded-[18px] p-[1.5px] shadow-[0_24px_80px_rgba(0,0,0,.6)]"
          >
            <div
              class="relative w-full flex flex-col overflow-hidden rounded-2xl bg-gradient-to-b from-[#1d212b] via-[#12151c] to-[#0b0d12] text-white"
            >
              <div
                class="pointer-events-none absolute inset-x-0 top-0 h-48 bg-[radial-gradient(120%_100%_at_50%_0%,rgba(245,158,11,.28),rgba(245,158,11,0))]"
              ></div>
              <div
                class="pointer-events-none absolute inset-0 overflow-hidden"
                aria-hidden="true"
              >
                <div class="wsi-sweep wsi-motion"></div>
              </div>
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
                class="relative overflow-y-auto px-6 pt-7 pb-6 sm:px-8 sm:pt-8 flex flex-col items-center text-center"
              >
                ${this.renderCoin()}
                <span
                  class="mb-2 inline-flex items-center gap-1.5 rounded-full border border-amber-300/30 bg-amber-400/10 px-3 py-1 text-[11px] font-black uppercase tracking-[0.18em] text-amber-200"
                  >${t("badge")}</span
                >
                <h2
                  id="welcome-signin-title"
                  class="text-2xl sm:text-[28px] font-black leading-tight tracking-tight text-balance"
                >
                  ${this.renderTitle(caps)}
                </h2>
                <p class="mt-2 text-sm text-white/55">${t("subtitle")}</p>
                <div
                  class="mt-3 flex flex-wrap justify-center gap-2"
                  data-welcome-crates
                >
                  ${this.crateChip("crate_common", "#5aa9ff")}
                  ${this.crateChip("crate_rare", "#b56bff")}
                </div>

                <ul
                  class="mt-5 w-full flex flex-col gap-2.5 text-left rounded-xl bg-white/[0.04] border border-white/[0.06] p-4"
                >
                  ${this.benefit("benefit_progress")}
                  ${this.benefit("benefit_skins")}
                  ${this.benefit("benefit_ranked")}
                </ul>

                <div class="mt-6 w-full flex flex-col gap-2.5">
                  ${
                    providers.includes("discord")
                      ? html`<button
                          type="button"
                          data-welcome-primary
                          data-login="discord"
                          @click=${() => this.signIn(discordLogin)}
                          class="wsi-cta relative overflow-hidden w-full min-h-[52px] px-5 py-3 rounded-xl bg-gradient-to-b from-[#6873ff] to-[#5865F2] hover:from-[#5d68f5] hover:to-[#4752C4] text-white font-bold tracking-wide flex items-center justify-center gap-3 transition-[transform,background-color] cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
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
                          @click=${() => this.signIn(googleLogin)}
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
