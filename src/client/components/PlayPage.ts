import { assetUrl } from "@openfront/shared/AssetUrls";
import { catalogExtra } from "@openfront/shared/FrontlinerCosmetics";
import { LitElement, html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import "../home/HomeBackdrop";
import { extraEquipped } from "../inventory/Loadout";
import "../party/PartyLocker";
import { LOCKER_PREVIEW_EVENT, previewOr } from "../party/LockerPreview";
import "../party/PartyPanel";
import { FLAG_KEY, USER_SETTINGS_CHANGED_EVENT } from "../UserSettings";
import "./CosmeticBackground";
import "./NavAccountMenu";
import "./NavUtilityIcons";

// The front page as one game-lobby scene (Fortnite-style): the squad stands
// centre stage on glowing platforms, the party strip and the Friends panel
// run down the left, the locker (PartyLocker.ts: what you wear, one click
// each) docks on the right, the play cluster (mode picker, PLAY, lobby
// drawer) sits bottom right, and the
// nav bar (DesktopNavBar.ts, index.html) lies over the scene's top edge. On
// desktop the scene is fixed to the viewport so nothing scrolls; on phones it
// is a column under the mobile top bar. Styles: styles/home/scene.css.
//
// Layout of the stage: <party-panel> and <game-mode-selector> are
// `display: contents`, so the squad slots, the party strip and the play
// cluster they render are items of this page's own boxes. The slots land in
// `.scene-stage` (a 4-column grid: your land in column 2), and the name row
// below is a row of that same grid under column 2, so <username-input>
// (which Main.ts queries once at start-up) stays rendered here and still
// sits right under your piece. On phones the locker is a strip right under
// the name row, then the party strip and the Friends sheet.

@customElement("play-page")
export class PlayPage extends LitElement {
  /** The equipped flag's id, shown at the left of your name plate. */
  @state() private flag: string | null = null;

  createRenderRoot() {
    return this;
  }

  private onFlag = () => {
    this.flag = extraEquipped("flag");
  };

  connectedCallback(): void {
    super.connectedCallback();
    this.flag = extraEquipped("flag");
    window.addEventListener(
      `${USER_SETTINGS_CHANGED_EVENT}:${FLAG_KEY}`,
      this.onFlag,
    );
    // Hovering a flag in the locker previews it on your name plate.
    document.addEventListener(LOCKER_PREVIEW_EVENT, this.onPreview);
  }

  private onPreview = () => this.requestUpdate();

  disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener(
      `${USER_SETTINGS_CHANGED_EVENT}:${FLAG_KEY}`,
      this.onFlag,
    );
    document.removeEventListener(LOCKER_PREVIEW_EVENT, this.onPreview);
  }

  render() {
    const shown = previewOr("flag", this.flag);
    const flag = shown === null ? undefined : catalogExtra("flag", shown);
    return html`
      <div id="page-play" class="play-scene">
        <token-login class="absolute"></token-login>
        <rewards-modal class="absolute"></rewards-modal>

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

            <!-- Right slot: bell, help, settings and the profile control. -->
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
          class="lg:hidden shrink-0 h-[calc(env(safe-area-inset-top)+56px)]"
        ></div>

        <!-- Scene dressing: the spotlight over the stage, the floor grid
             running back to the horizon and the frame's corner marks. Paint
             only. -->
        <div class="scene-light" aria-hidden="true"></div>
        <div class="scene-floor" aria-hidden="true"><span></span></div>
        <div class="scene-frame" aria-hidden="true">
          <span></span><span></span><span></span><span></span>
        </div>

        <!-- Centre stage: the squad (rendered by <party-panel>), then your
             name under your own land. -->
        <div class="scene-stage">
          <party-panel class="contents"></party-panel>
          <!-- Your name: [clan tag] [name] [dice], on a plate under your
               land. The selected cosmetic fills the plate like the player's
               territory in game. -->
          <div class="scene-identity hud hud-name relative">
            <cosmetic-background
              class="hud-name-clip absolute inset-0 z-0 overflow-hidden pointer-events-none"
            ></cosmetic-background>
            <span
              class="hud-fill hud-name-clip inset-0 z-0"
              aria-hidden="true"
            ></span>
            <span class="hud-ring inset-0 z-10" aria-hidden="true"></span>
            <div
              class="relative z-10 flex h-full w-full min-w-0 items-center p-1"
            >
              ${
                flag !== undefined
                  ? html`<img
                      class="scene-identity-flag"
                      src=${assetUrl(flag.url)}
                      alt=""
                      draggable="false"
                    />`
                  : nothing
              }
              <username-input
                class="flex-1 min-w-0 h-10 lg:h-[44px]"
              ></username-input>
            </div>
          </div>
          <!-- The locker: right of the scene on desktop, under your name on
               phones (styles/home/locker.css). -->
          <party-locker class="scene-locker-host"></party-locker>
        </div>

        <!-- The play cluster bottom right and the lobby drawer
             (display: contents; see GameModeSelector.ts). -->
        <game-mode-selector class="contents"></game-mode-selector>
      </div>
    `;
  }
}
