import { assetUrl } from "@openfront/shared/AssetUrls";
import { html, LitElement, TemplateResult } from "lit";
import { customElement } from "lit/decorators.js";
import {
  battlePassLabAvailable,
  openBattlePassLabLazy,
} from "../battlepass/OpenLab";
import { closeMobileSidebar } from "../Navigation";
import { openTournamentsLazy } from "../tournaments/OpenTournaments";
import { translateText } from "../Translate";
import { NavNotificationsController } from "./NavNotificationsController";

// Styled as HUD menu entries (styles/home/navhud.css, .navhud-mitem): a neon
// tick on the left and a glow mark the hovered, focused or open page.
const MOBILE_ITEM =
  "navhud-mitem nav-menu-item block w-full text-left font-bold uppercase " +
  "tracking-[0.1em] text-white/75 transition-colors duration-150 cursor-pointer " +
  "text-[clamp(17px,2.6vh,30px)] py-[clamp(0.2rem,0.8vh,0.75rem)]";

@customElement("mobile-nav-bar")
export class MobileNavBar extends LitElement {
  private _notifications = new NavNotificationsController(this);

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    window.addEventListener("showPage", this._onShowPage);

    const current = window.currentPageId;
    if (current) {
      void this.updateComplete.then(() => {
        this._updateActiveState(current);
      });
    }
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("showPage", this._onShowPage);
  }

  private _onShowPage = (e: Event) => {
    const pageId = (e as CustomEvent).detail;
    this._updateActiveState(pageId);
  };

  private _updateActiveState(pageId: string) {
    this.querySelectorAll(".nav-menu-item").forEach((el) => {
      const inner = el.querySelector("button");
      if ((el as HTMLElement).dataset.page === pageId) {
        el.classList.add("active");
        inner?.classList.add("active");
      } else {
        el.classList.remove("active");
        inner?.classList.remove("active");
      }
    });
  }

  private _renderDot(color: string): TemplateResult {
    return html`<span class="relative ml-2 shrink-0 -mt-2 w-2 h-2">
      <span class="absolute inset-0 ${color} rounded-full animate-ping"></span>
      <span class="absolute inset-0 ${color} rounded-full"></span>
    </span>`;
  }

  render() {
    window.currentPageId ??= "page-play";
    const currentPage = window.currentPageId;

    return html`
      <!-- Border Segments (Custom right border with gap for button) -->
      <div
        class="absolute right-0 top-0 w-px bg-transparent"
        style="height: calc(50% - 64px)"
      ></div>
      <div
        class="absolute right-0 bottom-0 w-px bg-transparent"
        style="height: calc(50% - 64px)"
      ></div>

      <div
        class="flex-1 w-full flex flex-col justify-start overflow-y-auto lg:pt-[clamp(1rem,3vh,4rem)] lg:pb-[clamp(0.5rem,2vh,2rem)] lg:px-[clamp(1rem,1.5vw,2rem)] pt-4 pb-4 px-5 gap-4 lg:gap-[clamp(1rem,3vh,3rem)]"
      >
        <!-- Logo + Menu -->
        <div
          class="flex flex-col text-malibu-blue mb-4 ml-[clamp(0.2rem,0.4vw,0.4vh)]"
        >
          <div
            class="hud navhud-drawer-brand flex flex-col items-center gap-1 px-3 py-3"
          >
            <span class="hud-fill inset-0" aria-hidden="true"></span>
            <span class="hud-ring inset-0" aria-hidden="true"></span>
            <span class="hud-brackets" aria-hidden="true"></span>
            <img
              src=${assetUrl("images/FrontlinerLogo.svg")}
              alt="Frontliner"
              class="relative w-auto h-auto max-w-[200px] max-h-[3.5rem]"
            />
            <div
              id="game-version"
              class="relative l-header__highlightText navhud-version text-center"
            ></div>
            <!-- Required copyright notice (AGPL §7), kept small. -->
            <div
              class="relative text-[10px] leading-tight text-white/55 text-center"
              data-i18n="main.copyright"
            ></div>
            <!-- AGPL §13 source offer: players can get this game's source. -->
            <a
              href="https://github.com/KONQUESTOP/frontliner"
              target="_blank"
              rel="noopener noreferrer"
              class="relative navhud-src text-[10px] leading-tight text-white/55 hover:text-white/85 underline no-game-portal"
              data-i18n="main.source_code"
            ></a>
            <!-- Inside CrazyGames: the same offer as text, no outbound link. -->
            <span
              class="relative navhud-src text-[10px] leading-tight text-white/55 game-portal-only select-text"
              data-i18n="main.source_code_portal"
            ></span>
          </div>
        </div>
        <!-- Mobile Navigation Menu Items (same order as the desktop bar) -->
        <button
          class="${MOBILE_ITEM} ${currentPage === "page-play" ? "active" : ""}"
          data-page="page-play"
          data-i18n="main.play"
        ></button>
        <div
          class="no-game-portal nav-menu-item flex items-center w-full cursor-pointer"
          data-page="page-item-store"
          @click=${this._notifications.onStoreClick}
        >
          <button class="${MOBILE_ITEM}" data-i18n="main.store"></button>
          ${
            this._notifications.showStoreDot()
              ? this._renderDot("bg-red-500")
              : ""
          }
        </div>
        <button
          class="${MOBILE_ITEM} ${
            currentPage === "page-inventory" ? "active" : ""
          }"
          data-page="page-inventory"
          data-i18n="main.inventory"
        ></button>
        <button
          class="${MOBILE_ITEM}"
          data-page="page-leaderboard"
          data-i18n="main.leaderboard"
        ></button>
        <button
          class="no-game-portal ${MOBILE_ITEM}"
          data-page="page-clan"
          data-i18n="main.clans"
        ></button>
        <div
          class="nav-menu-item flex items-center w-full cursor-pointer"
          @click=${() => {
            closeMobileSidebar();
            openTournamentsLazy();
          }}
        >
          <button class="${MOBILE_ITEM}">
            ${translateText("tournaments.nav")}
          </button>
          ${this._renderDot("bg-red-500")}
        </div>
        ${
          battlePassLabAvailable()
            ? html`<button
                class="${MOBILE_ITEM} text-amber-300/90! [--hud:252_211_77]"
                @click=${() => {
                  closeMobileSidebar();
                  openBattlePassLabLazy();
                }}
              >
                ${translateText("battle_pass_lab.nav")}
              </button>`
            : ""
        }
        <div
          class="flex flex-col w-full mt-auto [.in-game_&]:hidden items-end justify-end pt-4 border-t border-white/10"
        ></div>
      </div>
    `;
  }
}
