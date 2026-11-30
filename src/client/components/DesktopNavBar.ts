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
    // No bar of its own: three floating HUD panels over the world backdrop
    // (styles/home/navhud.css) -- the brand plate, the tab strip and the
    // utility cluster -- over a faint top scrim for readability.
    const tab = (page: string) =>
      `navhud-tab nav-menu-item ${currentPage === page ? "active" : ""}`;
    return html`
      <nav
        class="navhud hidden lg:grid w-full items-start gap-2 xl:gap-3 2xl:gap-5 px-3 xl:px-4 2xl:px-6 pt-3 pb-2 shrink-0 z-50 relative max-xl:[zoom:0.8] compact:[zoom:0.75]"
      >
        <span class="navhud-rail" aria-hidden="true"></span>
        <!-- Brand plate: logo, version and the licence lines. -->
        <div class="hud navhud-panel navhud-brand justify-self-start">
          <span class="hud-fill inset-0" aria-hidden="true"></span>
          <span class="hud-ring inset-0" aria-hidden="true"></span>
          <span class="hud-brackets" aria-hidden="true"></span>
          <div
            class="relative flex flex-col items-center justify-center px-4 py-1.5"
          >
            <div class="h-7">
              <img
                class="block h-full aspect-[1364/259]"
                src=${assetUrl("images/FrontlinerLogo.svg")}
                alt="Frontliner"
              />
            </div>
            <div
              id="game-version"
              class="l-header__highlightText navhud-version text-center"
            ></div>
            <!-- Required copyright notice (AGPL §7), kept small. -->
            <div
              class="text-[10px] leading-tight text-white/55 whitespace-nowrap"
              data-i18n="main.copyright"
            ></div>
            <!-- AGPL §13 source offer: players can get this game's source. -->
            <a
              href="https://github.com/KONQUESTOP/frontliner"
              target="_blank"
              rel="noopener noreferrer"
              class="navhud-src text-[10px] leading-tight text-white/55 hover:text-white/85 underline no-game-portal"
              data-i18n="main.source_code"
            ></a>
            <!-- Inside CrazyGames: the same offer as text, no outbound link. -->
            <span
              class="navhud-src text-[10px] leading-tight text-white/55 game-portal-only select-text"
              data-i18n="main.source_code_portal"
            ></span>
          </div>
        </div>
        <!-- Tab strip: the page links. -->
        <div class="hud navhud-panel navhud-strip justify-self-center">
          <span class="hud-fill inset-0" aria-hidden="true"></span>
          <span class="hud-ring inset-0" aria-hidden="true"></span>
          <div class="relative flex items-stretch px-2">
            <button
              class=${tab("page-play")}
              data-page="page-play"
              data-i18n="main.play"
            ></button>
            <div class="relative flex no-game-portal">
              <button
                class=${tab("page-item-store")}
                data-page="page-item-store"
                data-i18n="main.store"
                @click=${this._notifications.onStoreClick}
              ></button>
              ${
                this._notifications.showStoreDot()
                  ? html`
                      <span
                        class="navhud-dot absolute top-2 right-1 w-2 h-2 bg-red-500 rounded-full animate-ping"
                      ></span>
                      <span
                        class="navhud-dot absolute top-2 right-1 w-2 h-2 bg-red-500 rounded-full"
                      ></span>
                    `
                  : ""
              }
            </div>
            <button
              class=${tab("page-inventory")}
              data-page="page-inventory"
              data-i18n="main.inventory"
            ></button>
            <button
              class=${tab("page-leaderboard")}
              data-page="page-leaderboard"
              data-i18n="main.leaderboard"
            ></button>
            <button
              class="no-game-portal ${tab("page-clan")}"
              data-page="page-clan"
              data-i18n="main.clans"
            ></button>
            <button
              class="navhud-tab relative"
              @click=${() => openTournamentsLazy()}
            >
              ${translateText("tournaments.nav")}
              <span
                class="navhud-dot absolute top-2 right-1 w-2 h-2 bg-red-500 rounded-full animate-ping"
              ></span>
              <span
                class="navhud-dot absolute top-2 right-1 w-2 h-2 bg-red-500 rounded-full"
              ></span>
            </button>
            ${
              battlePassLabAvailable()
                ? html`<button
                    class="navhud-tab navhud-tab-gold"
                    @click=${openBattlePassLabLazy}
                  >
                    ${translateText("battle_pass_lab.nav")}
                  </button>`
                : ""
            }
          </div>
        </div>
        <!-- Utility cluster: bell, help, settings and the profile control are
             account/notification/utility affordances rather than page links,
             so they sit together in their own HUD panel. -->
        <div class="hud navhud-panel navhud-cluster justify-self-end">
          <span class="hud-fill inset-0" aria-hidden="true"></span>
          <span class="hud-ring inset-0" aria-hidden="true"></span>
          <div class="relative flex items-center gap-1.5 px-2.5 py-1.5">
            <nav-utility-icons size="desktop"></nav-utility-icons>
            <span class="navhud-sep" aria-hidden="true"></span>
            <nav-account-menu variant="desktop"></nav-account-menu>
          </div>
        </div>
      </nav>
    `;
  }
}
