import { assetUrl } from "@openfront/shared/AssetUrls";
import { LitElement, html } from "lit";
import { customElement } from "lit/decorators.js";
import "./CosmeticBackground";
import "./NavAccountMenu";
import "./NavUtilityIcons";

@customElement("play-page")
export class PlayPage extends LitElement {
  createRenderRoot() {
    return this;
  }

  render() {
    return html`
      <div
        id="page-play"
        class="flex flex-col gap-4 sm:compact:gap-3 w-full px-0 lg:px-4 lg:my-auto min-h-0 [reading-flow:flex-visual]"
      >
        <token-login class="absolute"></token-login>
        <rewards-modal class="absolute"></rewards-modal>

        <!-- (lg:my-auto: on desktop the play column sits vertically centred in
             the space under the nav bar rather than hugging its top.) -->

        <!-- Mobile: Fixed top bar, a strip of HUD glass over the map rather than
             a solid bar (styles/home/navhud.css). -->
        <div
          class="navhud-mbar lg:hidden fixed left-0 right-0 top-[var(--top-ad-height,0px)] z-40 pt-[env(safe-area-inset-top)]"
        >
          <div
            class="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center h-14 px-2 gap-2"
          >
            <button
              id="hamburger-btn"
              class="col-start-1 justify-self-start h-10 shrink-0 aspect-[4/3] flex text-white/90 items-center justify-center transition-colors"
              data-i18n-aria-label="main.menu"
              aria-expanded="false"
              aria-controls="sidebar-menu"
              aria-haspopup="dialog"
              data-i18n-title="main.menu"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                fill="none"
                viewBox="0 0 24 24"
                stroke-width="1.5"
                stroke="currentColor"
                class="size-7"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  d="M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25h16.5"
                />
              </svg>
            </button>

            <div
              class="col-start-2 flex items-center justify-center text-malibu-blue min-w-0 max-[439px]:hidden"
            >
              <img
                src=${assetUrl("images/FrontlinerLogo.svg")}
                alt="Frontliner"
                class="navhud-mlogo h-6 w-auto max-w-full"
              />
            </div>

            <!-- Right slot: bell, help, settings and the profile control. The menu is
                 the account affordance on every platform now — on CrazyGames
                 its "Sign in" item hands off to their SDK prompt. -->
            <div
              class="col-start-3 justify-self-end shrink-0 flex items-center gap-0.5"
            >
              <nav-utility-icons size="mobile"></nav-utility-icons>
              <nav-account-menu variant="mobile"></nav-account-menu>
            </div>
          </div>
        </div>

        <!-- Mobile: spacer for fixed top bar -->
        <div
          class="lg:hidden shrink-0 h-[calc(env(safe-area-inset-top)+56px)] -mb-1"
        ></div>

        <!-- Identity strip: [clan tag] [name] [dice], the one thing to fill in
             before picking a mode (diep.io-style centre). It sits second
             (order-2), above the four mode tiles and the quiet row of other
             actions that <game-mode-selector> renders under it. -->
        <div
          class="order-2 group/strip w-full flex flex-col gap-3 sm:compact:gap-2 lg:mx-auto lg:max-w-2xl lg:grid lg:grid-cols-1 lg:items-stretch"
        >
          <!-- Identity row. (The news banner was removed at the owner's
               request.) -->
          <div class="flex flex-col gap-2 min-w-0">
            <!-- Identity row: username over the currently selected cosmetic background. -->
            <div
              class="hud hud-name relative bg-surface border-y border-white/10 overflow-visible flex items-center sm:min-h-[60px] sm:compact:min-h-[45px] sm:flex-1 sm:z-20 sm:border-y-0 sm:bg-transparent"
            >
              <!-- Selected skin/pattern fills the bubble like the player's
                   territory in game. On sm+ it and the glass over it are cut
                   to the HUD chamfer (styles/home/hud.css); the bar itself
                   stays unclipped so the clan-tag menu can drop out of it. -->
              <cosmetic-background
                class="hud-name-clip absolute inset-0 z-0 overflow-hidden pointer-events-none"
              ></cosmetic-background>
              <span
                class="hud-fill hud-name-clip inset-0 z-0 hidden sm:block"
                aria-hidden="true"
              ></span>
              <span
                class="hud-ring inset-0 z-10 hidden sm:block"
                aria-hidden="true"
              ></span>
              <div
                class="relative z-10 flex h-full w-full min-w-0 items-center bg-surface/80 sm:bg-transparent p-1"
              >
                <username-input
                  class="flex-1 min-w-0 h-10 sm:h-[50px] sm:compact:h-[38px]"
                ></username-input>
              </div>
            </div>
          </div>
        </div>

        <!-- display: contents — its blocks are items of this column, ordered
             under the identity strip: the mode tiles or one mode's lobbies (3),
             then Create / Join / Solo / Tutorial (4). -->
        <game-mode-selector class="contents"></game-mode-selector>
      </div>
    `;
  }
}
