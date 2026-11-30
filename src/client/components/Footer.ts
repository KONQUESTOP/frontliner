import { LitElement, html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import {
  composeVersionDisplay,
  desktopVersion,
  isSteamShell,
} from "../DesktopShell";
import { currentGameVersion } from "../GameVersion";
import { translateText } from "../Utils";

@customElement("page-footer")
export class Footer extends LitElement {
  // Per instance, not at module scope: currentGameVersion reads
  // BOOTSTRAP_CONFIG, which the server injects into the page and which is not
  // guaranteed to exist at the moment this module is first imported.
  private readonly gameVersion = currentGameVersion();

  // Starts as the game version alone and gains the shell version once the
  // bridge answers, so the line is never blank while that call is in flight.
  @state() private versionLabel = this.gameVersion;

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    // desktopVersion() resolves null off the desktop shell and on its own
    // timeout, so this can only ever leave the label as-is or extend it.
    void desktopVersion().then((shellVersion) => {
      this.versionLabel = composeVersionDisplay(this.gameVersion, shellVersion);
    });
  }

  render() {
    // Scaled to 3/4 on compact screens (styles.css), like the nav bar, from sm
    // up so phones keep their full-size footer. No bar behind it: the links
    // float over the front-page backdrop, a text shadow keeping them legible
    // (the copyright line must stay readable, AGPL §7).
    return html`
      <footer
        class="[.in-game_&]:hidden bg-transparent flex flex-col items-center justify-center gap-1 pt-1 pb-3 text-white/75 [text-shadow:0_1px_3px_rgb(0_0_0/0.9)] w-full shrink-0 relative z-50 lg:grid lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] lg:items-center lg:gap-0 sm:compact:[zoom:0.75]"
      >
        <!-- Owner's decision: no links in the footer. The required copyright
             notice (AGPL §7) is shown under the logo in the desktop nav bar
             and in the phone menu (the main menu) instead. Only the language
             selector and the Steam build's version line remain here. -->
        <div
          class="flex w-full flex-col items-center gap-1 lg:col-start-2 lg:w-auto"
        >
          <!-- Steam build only. The nav bar shows the game version alone so it
               reads the same across web and Steam; the full string, shell
               version included, lives down here where a player can quote it
               in a bug report. -->
          ${
            isSteamShell()
              ? html`<div
                  class="footer-version text-xs mt-1 lg:mt-2 text-center px-4"
                >
                  ${this.versionLabel}
                </div>`
              : nothing
          }
          <!-- Inside CrazyGames only (they require a mention of the Terms and
               Privacy Policy); the open-web footer keeps no links. -->
          <div
            data-legal-portal
            class="game-portal-only text-[11px] text-center px-4 text-white/60"
          >
            <a
              class="underline hover:text-white/90"
              href="/terms-of-service.html"
              target="_blank"
              rel="noopener"
              >${translateText("main.terms_of_service")}</a
            >
            ·
            <a
              class="underline hover:text-white/90"
              href="/privacy-policy.html"
              target="_blank"
              rel="noopener"
              >${translateText("main.privacy_policy")}</a
            >
          </div>
        </div>

        <!-- Single instance: translateText() resolves the active language via
             document.querySelector("lang-selector"), so a second one would
             shadow it. -->
        <lang-selector
          class="absolute right-4 top-3 lg:top-1/2 lg:-translate-y-1/2"
        ></lang-selector>
      </footer>
    `;
  }
}
