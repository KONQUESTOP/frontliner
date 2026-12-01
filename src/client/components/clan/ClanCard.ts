import { html, LitElement } from "lit";
import { customElement, property } from "lit/decorators.js";
import type { ClanInfo } from "../../ClanApi";
import { translateText } from "../../Utils";
import "../CurrencyDisplay";
import { translateClanRole } from "./ClanShared";

@customElement("clan-card")
export class ClanCard extends LitElement {
  @property({ type: Object }) clan!: ClanInfo;
  @property() clanRole?: string;
  @property({ type: Boolean }) pending = false;
  // Set on cards in the browser's boosted block; rides along on clan-select
  // so a join from there can be attributed to it.
  @property() source?: "boosted";

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    this.style.display = "block";
  }

  private onClick() {
    this.dispatchEvent(
      new CustomEvent("clan-select", {
        detail: { tag: this.clan.tag, source: this.source },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private renderBadge() {
    // Status chips: hairline, one colour each, no fill.
    const base = "pg-chip shrink-0";
    if (this.clanRole) {
      const colors =
        this.clanRole === "leader"
          ? "text-amber-300! border-amber-300/40!"
          : "text-sky-300! border-sky-300/40!";
      return html`<span class="${base} ${colors}"
        >${translateClanRole(this.clanRole)}</span
      >`;
    }
    if (this.pending) {
      return html`<span class="${base} text-amber-300! border-amber-300/40!"
        >${translateText("clan_modal.request_pending")}</span
      >`;
    }
    if (this.clan.isOpen) {
      return html`<span class="${base} text-emerald-300! border-emerald-300/35!"
        >${translateText("clan_modal.open")}</span
      >`;
    }
    return html`<span class="${base} text-rose-300! border-rose-300/35!"
      >${translateText("clan_modal.invite_only")}</span
    >`;
  }

  render() {
    const clan = this.clan;
    // One dense row of the clan table: tag | name | members | treasury |
    // status. Stacked in a hairline list by the browse view and My clans.
    return html`
      <button
        @click=${() => this.onClick()}
        class="clan-row w-full text-left grid grid-cols-[4.5rem_minmax(0,1fr)_auto] sm:grid-cols-[5.5rem_minmax(0,1fr)_7rem_minmax(0,9rem)_auto] items-center gap-x-3 gap-y-1 min-h-12 px-3 py-2 bg-transparent hover:bg-white/[0.04] transition-colors cursor-pointer group"
      >
        <span
          class="pg-chip pg-chip--accent pg-mono justify-center w-full overflow-hidden normal-case"
          title=${clan.tag}
          >${clan.tag}</span
        >
        <span class="min-w-0">
          <span class="flex items-center gap-2 min-w-0">
            <span class="text-white font-semibold text-sm truncate"
              >${clan.name}</span
            >
            ${
              this.clan.boosted
                ? html`<span
                    data-boosted
                    class="pg-chip shrink-0 text-[var(--pg-accent)]! border-[color-mix(in_srgb,var(--pg-accent)_45%,transparent)]!"
                    >${translateText("clan_modal.boosted")}</span
                  >`
                : ""
            }
          </span>
          <span
            class="sm:hidden flex items-center flex-wrap gap-x-3 text-xs text-white/45 tabular-nums"
          >
            ${translateText("clan_modal.member_count", {
              count: clan.memberCount ?? 0,
            })}
          </span>
        </span>
        <span
          class="hidden sm:block text-right text-sm text-white/70 tabular-nums"
          >${translateText("clan_modal.member_count", {
            count: clan.memberCount ?? 0,
          })}</span
        >
        <!-- Balances ride along on the clan payload — no extra request.
             Renders nothing when the API reported neither. -->
        <span class="hidden sm:flex justify-end text-xs text-white/60 min-w-0">
          <currency-display
            compact
            .hard=${clan.hardBalance ?? null}
            .soft=${clan.softBalance ?? null}
          ></currency-display>
        </span>
        <span class="flex items-center justify-end gap-2">
          ${this.renderBadge()}
          <svg
            xmlns="http://www.w3.org/2000/svg"
            class="w-4 h-4 text-white/20 group-hover:text-white/60 transition-colors shrink-0"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            stroke-width="2"
            aria-hidden="true"
          >
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              d="M9 5l7 7-7 7"
            />
          </svg>
        </span>
      </button>
    `;
  }
}
