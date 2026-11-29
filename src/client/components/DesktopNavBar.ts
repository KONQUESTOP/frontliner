import { assetUrl } from "@openfront/shared/AssetUrls";
import { LitElement, html } from "lit";
import { customElement } from "lit/decorators.js";
import {
  battlePassLabAvailable,
  openBattlePassLabLazy,
} from "../battlepass/OpenLab";
import { openTournamentsLazy } from "../tournaments/OpenTournaments";
import { translateText } from "../Translate";
import "./NavAccountMenu";
import { NavNotificationsController } from "./NavNotificationsController";
import "./NavUtilityIcons";

@customElement("desktop-nav-bar")
export class DesktopNavBar extends LitElement {
  private _notifications = new NavNotificationsController(this);

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    window.addEventListener("showPage", this._onShowPage);

    const current = window.currentPageId;
    if (current) {
      // Wait for render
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
      if ((el as HTMLElement).dataset.page === pageId) {
        el.classList.add("active");
      } else {
        el.classList.remove("active");
      }
    });
  }

  render() {
    window.currentPageId ??= "page-play";
    const currentPage = window.currentPageId;

    // Scaled to 3/4 on compact screens (styles.css), e.g. Poki's frame. The bar,
    // not the sticky host, so the host's offset below a header ad stays exact.
    return html`
      <nav
        class="hidden lg:flex w-full bg-zinc-900/90 backdrop-blur-md items-center justify-center gap-6 2xl:gap-8 py-4 shrink-0 z-50 relative compact:[zoom:0.75]"
      >
        <div class="flex flex-col items-center justify-center">
          <div class="h-8">
            <img
              class="block h-full aspect-[1364/259]"
              src=${assetUrl("images/FrontlinerLogo.svg")}
              alt="Frontliner"
            />
          </div>
          <div
            id="game-version"
            class="l-header__highlightText text-center"
          ></div>
          <!-- Required copyright notice (AGPL §7), kept small. -->
          <div
            class="text-[10px] leading-tight text-white/40 whitespace-nowrap"
            data-i18n="main.copyright"
          ></div>
          <!-- AGPL §13 source offer: players can get this game's source. -->
          <a
            href="https://github.com/KONQUESTOP/frontliner"
            target="_blank"
            rel="noopener noreferrer"
            class="text-[10px] leading-tight text-white/40 hover:text-white/70 underline"
            data-i18n="main.source_code"
          ></a>
        </div>
        <button
          class="nav-menu-item ${
            currentPage === "page-play" ? "active" : ""
          } text-white/70 hover:text-malibu-blue  font-medium tracking-wider uppercase cursor-pointer transition-colors [&.active]:text-malibu-blue "
          data-page="page-play"
          data-i18n="main.play"
        ></button>
        <!-- Desktop Navigation Menu Items -->
        <div class="relative no-game-portal">
          <button
            class="nav-menu-item ${
              currentPage === "page-item-store" ? "active" : ""
            } text-white/70 hover:text-malibu-blue  font-medium tracking-wider uppercase cursor-pointer transition-colors [&.active]:text-malibu-blue "
            data-page="page-item-store"
            data-i18n="main.store"
            @click=${this._notifications.onStoreClick}
          ></button>
          ${
            this._notifications.showStoreDot()
              ? html`
                  <span
                    class="absolute -top-1 -right-1 w-2 h-2 bg-red-500 rounded-full animate-ping"
                  ></span>
                  <span
                    class="absolute -top-1 -right-1 w-2 h-2 bg-red-500 rounded-full"
                  ></span>
                `
              : ""
          }
        </div>
        <button
          class="nav-menu-item ${
            currentPage === "page-inventory" ? "active" : ""
          } text-white/70 hover:text-malibu-blue font-medium tracking-wider uppercase cursor-pointer transition-colors [&.active]:text-malibu-blue"
          data-page="page-inventory"
          data-i18n="main.inventory"
        ></button>
        <button
          class="nav-menu-item text-white/70 hover:text-malibu-blue  font-medium tracking-wider uppercase cursor-pointer transition-colors [&.active]:text-malibu-blue "
          data-page="page-leaderboard"
          data-i18n="main.leaderboard"
        ></button>
        <button
          class="no-game-portal nav-menu-item text-white/70 hover:text-blue-500 font-medium tracking-wider uppercase cursor-pointer transition-colors [&.active]:text-blue-500"
          data-page="page-clan"
          data-i18n="main.clans"
        ></button>
        <button
          class="relative text-white/70 hover:text-malibu-blue font-medium tracking-wider uppercase cursor-pointer transition-colors whitespace-nowrap"
          @click=${() => openTournamentsLazy()}
        >
          ${translateText("tournaments.nav")}
          <span
            class="absolute -top-1 -right-2 w-2 h-2 bg-red-500 rounded-full animate-ping"
          ></span>
          <span
            class="absolute -top-1 -right-2 w-2 h-2 bg-red-500 rounded-full"
          ></span>
        </button>
        ${
          battlePassLabAvailable()
            ? html`<button
                class="text-amber-300/90 hover:text-amber-200 font-medium tracking-wider uppercase cursor-pointer transition-colors whitespace-nowrap"
                @click=${openBattlePassLabLazy}
              >
                ${translateText("battle_pass_lab.nav")}
              </button>`
            : ""
        }
        <!-- Utility cluster: bell, help, settings and the profile control are
             account/notification/utility affordances rather than page links,
             so they sit tight together behind a divider instead of in the nav
             item list. -->
        <div class="flex items-center gap-1 pl-5 ml-1 border-l border-white/10">
          <nav-utility-icons size="desktop"></nav-utility-icons>
          <nav-account-menu variant="desktop"></nav-account-menu>
        </div>
      </nav>
    `;
  }
}
