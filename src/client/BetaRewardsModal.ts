import { assetUrl } from "@openfront/shared/AssetUrls";
import { BETA_SKIN_ID, skinFlare } from "@openfront/shared/FrontlinerCatalog";
import {
  BETA_CROWN_ID,
  catalogExtra,
} from "@openfront/shared/FrontlinerCosmetics";
import { html, LitElement, nothing, type TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import { skinSwatch } from "./battlepass/SkinSwatch";
import { BETA_DISCORD_URL } from "./BetaBadge";
import { lastUserMeResponse } from "./UserMeBroadcast";
import { translateText } from "./Utils";

// The "Beta tester rewards" popup behind the bottom-left BETA PHASE badge:
// shows the exclusive Beta Tester skin and Beta crown (never dropped or sold,
// only granted by the owner to players who gave feedback) and links to the
// Discord. Loaded on demand by BetaBadge.ts: the skin swatch pulls in render
// settings, which the homepage chunk must not import.

const t = (key: string, params?: Record<string, string | number>) =>
  translateText(`beta_rewards.${key}`, params);

const STYLE = `
beta-rewards-modal .brm-backdrop { animation: brm-fade 200ms ease-out both; }
beta-rewards-modal .brm-pop { animation: brm-pop 380ms cubic-bezier(.16,1,.3,1) both; }
beta-rewards-modal .brm-tile { animation: brm-float 3.4s ease-in-out infinite; }
beta-rewards-modal .brm-tile + .brm-tile { animation-delay: -1.7s; }
@keyframes brm-fade { from { opacity: 0 } to { opacity: 1 } }
@keyframes brm-pop { from { opacity: 0; transform: translateY(14px) scale(.96) } to { opacity: 1; transform: none } }
@keyframes brm-float { 0%, 100% { transform: translateY(0) } 50% { transform: translateY(-4px) } }
@media (prefers-reduced-motion: reduce) {
  beta-rewards-modal * { animation: none !important; }
}
`;

function ensureStyle(): void {
  if (document.getElementById("beta-rewards-style")) return;
  const style = document.createElement("style");
  style.id = "beta-rewards-style";
  style.textContent = STYLE;
  document.head.appendChild(style);
}

/** True when the signed-in account already owns the beta rewards. */
function ownsBetaRewards(): boolean {
  const me = lastUserMeResponse()?.response;
  return me
    ? (me.player.flares ?? []).includes(skinFlare(BETA_SKIN_ID))
    : false;
}

@customElement("beta-rewards-modal")
export class BetaRewardsModal extends LitElement {
  @state() private isOpen = false;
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
    document.addEventListener("userMeResponse", this.onUserMe);
    void this.updateComplete.then(() =>
      this.querySelector<HTMLElement>("[data-beta-primary]")?.focus(),
    );
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    window.removeEventListener("keydown", this.onKeyDown);
    document.removeEventListener("userMeResponse", this.onUserMe);
    this.returnFocus?.focus?.();
    this.returnFocus = null;
  }

  disconnectedCallback(): void {
    window.removeEventListener("keydown", this.onKeyDown);
    document.removeEventListener("userMeResponse", this.onUserMe);
    super.disconnectedCallback();
  }

  // A sign-in or a grant while open flips the "you own these" state.
  private onUserMe = () => this.requestUpdate();

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      this.close();
      return;
    }
    if (e.key !== "Tab") return;
    // Keep focus inside the dialog (the close button and the Discord link).
    const focusable = [
      ...this.querySelectorAll<HTMLElement>(
        "[role=dialog] button, [role=dialog] a[href]",
      ),
    ];
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    const inside = active instanceof Node && this.contains(active);
    if (e.shiftKey && (active === first || !inside)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (active === last || !inside)) {
      e.preventDefault();
      first.focus();
    }
  };

  private reward(
    art: TemplateResult | typeof nothing,
    name: string,
  ): TemplateResult {
    return html`<div class="brm-tile flex flex-col items-center gap-2 w-32">
      <div
        class="relative w-28 h-28 rounded-xl overflow-hidden bg-[#0f1522] ring-1 ring-[#5865f2]/60 shadow-[0_0_28px_rgba(88,101,242,.35)] grid place-items-center"
      >
        ${art}
      </div>
      <div class="text-sm font-bold text-white">${name}</div>
    </div>`;
  }

  private step(n: number, key: string): TemplateResult {
    return html`<li class="flex items-start gap-3 text-left">
      <span
        class="shrink-0 grid place-items-center w-6 h-6 rounded-full bg-[#5865f2]/20 text-[#aab1ff] ring-1 ring-[#5865f2]/50 text-xs font-bold"
        >${n}</span
      >
      <span class="text-sm text-white/80 leading-snug pt-0.5">${t(key)}</span>
    </li>`;
  }

  render() {
    if (!this.isOpen) return nothing;
    const crown = catalogExtra("crown", BETA_CROWN_ID);
    const owned = ownsBetaRewards();
    return html`
      <div
        class="brm-backdrop fixed inset-0 z-[10050] flex items-center justify-center bg-black/70 backdrop-blur-md px-4 py-6"
        @click=${(e: MouseEvent) => {
          if (e.target === e.currentTarget) this.close();
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="beta-rewards-title"
          class="brm-pop relative w-full max-w-[440px] max-h-full flex flex-col overflow-hidden rounded-2xl border border-[#5865f2]/40 bg-gradient-to-b from-[#1b1f3a] via-[#12151c] to-[#0b0d12] text-white shadow-[0_24px_80px_rgba(0,0,0,.6)]"
        >
          <div
            class="pointer-events-none absolute inset-x-0 top-0 h-48 bg-[radial-gradient(120%_100%_at_50%_0%,rgba(88,101,242,.35),rgba(88,101,242,0))]"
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
            class="relative overflow-y-auto px-6 pt-7 pb-6 sm:px-8 flex flex-col items-center text-center gap-4"
          >
            <span
              class="rounded-full bg-amber-400 px-2.5 py-0.5 text-[10px] font-bold tracking-wider text-black"
              >${translateText("main.beta_phase")}</span
            >
            <h2
              id="beta-rewards-title"
              class="text-2xl font-extrabold tracking-tight"
            >
              ${t("title")}
            </h2>
            <p class="text-sm text-white/70 leading-snug -mt-2">
              ${t("subtitle")}
            </p>

            <div class="flex justify-center gap-4 py-1">
              ${this.reward(
                skinSwatch(BETA_SKIN_ID, { scale: 384, border: 2 }),
                translateText(`battle_pass_lab.skins.${BETA_SKIN_ID}`),
              )}
              ${this.reward(
                crown
                  ? html`<img
                      src=${assetUrl(crown.url)}
                      alt=""
                      class="w-3/4 h-3/4 object-contain drop-shadow-[0_4px_10px_rgba(255,214,107,.35)]"
                    />`
                  : nothing,
                translateText(`frontliner_cosmetics.${BETA_CROWN_ID}`),
              )}
            </div>
            <div
              class="rounded-full border border-amber-300/40 bg-amber-400/10 px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-amber-200"
            >
              ${t("unobtainable")}
            </div>

            ${
              owned
                ? html`<p
                    class="rounded-xl bg-emerald-500/10 ring-1 ring-emerald-400/30 px-4 py-3 text-sm text-emerald-200"
                  >
                    ${t("owned")}
                  </p>`
                : html`<ol class="flex flex-col gap-2.5 w-full max-w-[340px]">
                    ${this.step(1, "step_join")}
                    ${this.step(2, "step_feedback")}
                    ${this.step(3, "step_approved")}
                  </ol>`
            }

            <a
              data-beta-primary
              href=${BETA_DISCORD_URL}
              target="_blank"
              rel="noopener"
              class="mt-1 w-full max-w-[340px] flex items-center justify-center gap-2 rounded-xl bg-[#5865f2] hover:bg-[#4752c4] px-4 py-3 text-sm font-bold text-white no-underline transition-colors"
            >
              <svg
                viewBox="0 0 24 24"
                class="w-5 h-5"
                fill="currentColor"
                aria-hidden="true"
              >
                <path
                  d="M20.3 4.4A19.6 19.6 0 0 0 15.4 3l-.6 1.3a18.2 18.2 0 0 0-5.6 0L8.6 3a19.5 19.5 0 0 0-4.9 1.4C.6 9 0 13.6.3 18.1a19.8 19.8 0 0 0 6 3l1.3-2a12.8 12.8 0 0 1-2-1l.5-.4a14 14 0 0 0 12 0l.5.4c-.6.4-1.3.7-2 1l1.3 2a19.7 19.7 0 0 0 6-3c.5-5.2-.8-9.8-3.6-13.7ZM8.5 15.3c-1.2 0-2.2-1.1-2.2-2.4s1-2.4 2.2-2.4 2.2 1.1 2.2 2.4-1 2.4-2.2 2.4Zm7 0c-1.2 0-2.2-1.1-2.2-2.4s1-2.4 2.2-2.4 2.2 1.1 2.2 2.4-1 2.4-2.2 2.4Z"
                />
              </svg>
              ${t("join_discord")}
            </a>
          </div>
        </div>
      </div>
    `;
  }
}

/** Opens the popup (one element, created on first use). */
export function showBetaRewards(): void {
  let el = document.querySelector<BetaRewardsModal>("beta-rewards-modal");
  if (!el) {
    el = document.createElement("beta-rewards-modal") as BetaRewardsModal;
    document.body.appendChild(el);
  }
  el.open();
}
