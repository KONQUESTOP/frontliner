import { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { rankedBlock } from "@openfront/shared/party/PartyRules";
import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { responseHasLinkedIdentity } from "../AccountIdentity";
import { getUserMe } from "../Api";
import { userAuth } from "../Auth";
import { pageHead } from "../components/page/PageKit";
import { gamePortal } from "../GamePortal";
import type { MatchmakingMode } from "../Matchmaking";
import { partyClient } from "../party/PartyClient";
import "../ranked/RankedProgression";
import {
  PARTY_CHANGED_EVENT,
  partyState,
  type PartyView,
} from "../party/PartyState";
import { showToast, translateText } from "../Utils";
import { BaseModal } from "./BaseModal";
import {
  trustLockIcon,
  trustRequiredDialog,
  viewerIsTrusted,
} from "./LobbyCard";

@customElement("ranked-modal")
export class RankedModal extends BaseModal {
  protected routerName = "ranked";

  @state() private elo: number | string = "...";
  @state() private elo2v2: number | string = "...";
  @state() private userMeResponse: UserMeResponse | false = false;
  @state() private errorMessage: string | null = null;
  // Hides the trust lock until /users/@me answers, so a trusted player
  // doesn't see it flash red first.
  @state() private loading = true;
  @state() private showTrustRequired = false;
  // Portal players authenticate through the SDK, not a linked
  // Discord/Google/email account, so track that separately for ranked.
  @state() private portalSignedIn = false;
  /** The player's party, or null when solo: some queues are closed to it. */
  @state() private party: PartyView | null = null;

  // Eligible to see/play ranked: a linked account or a signed-in portal one.
  private isRankedEligible(): boolean {
    return (
      responseHasLinkedIdentity(this.userMeResponse) || this.portalSignedIn
    );
  }

  constructor() {
    super();
    this.id = "page-ranked";
  }

  connectedCallback() {
    super.connectedCallback();
    document.addEventListener(
      "userMeResponse",
      this.handleUserMeResponse as EventListener,
    );
    this.party = partyState();
    document.addEventListener(PARTY_CHANGED_EVENT, this.onPartyChanged);
  }

  disconnectedCallback() {
    document.removeEventListener(
      "userMeResponse",
      this.handleUserMeResponse as EventListener,
    );
    document.removeEventListener(PARTY_CHANGED_EVENT, this.onPartyChanged);
    super.disconnectedCallback();
  }

  private onPartyChanged = (e: Event) => {
    this.party = (e as CustomEvent<PartyView | null>).detail ?? null;
  };

  /**
   * Why the player's party can't start this queue (translated), or null.
   * A party of two plays Ranked 2v2 together, but only the leader starts
   * it: the party room queues both members at once.
   */
  private partyReason(mode: MatchmakingMode): string | null {
    const size = this.party?.size ?? 1;
    const block = rankedBlock(mode, size);
    if (block !== null) return translateText(block.key, block.params);
    if (mode === "2v2" && size === 2 && this.party?.isLeader !== true) {
      return translateText("party.leader_picks");
    }
    return null;
  }

  private handleUserMeResponse = (
    event: CustomEvent<UserMeResponse | false>,
  ) => {
    this.errorMessage = null;
    this.userMeResponse = event.detail;
    this.updateElo();
  };

  private updateElo() {
    if (this.errorMessage) {
      this.elo = translateText("map_component.error");
      this.elo2v2 = translateText("map_component.error");
      return;
    }

    if (this.isRankedEligible()) {
      const leaderboard = this.userMeResponse
        ? this.userMeResponse.player.leaderboard
        : undefined;
      const noElo = translateText("matchmaking_modal.no_elo");
      this.elo = leaderboard?.oneVone?.elo ?? noElo;
      this.elo2v2 = leaderboard?.twoVtwo?.elo ?? noElo;
    }
  }

  protected override async onOpen(): Promise<void> {
    this.loading = true;
    this.showTrustRequired = false;
    this.elo = "...";
    this.elo2v2 = "...";
    this.errorMessage = null;

    try {
      const userMe = await getUserMe();
      this.userMeResponse = userMe;
      this.portalSignedIn =
        gamePortal.isOnGamePortal() &&
        (await gamePortal.getUserProfile()) !== null;
    } catch (error) {
      console.warn("Failed to fetch user profile for ranked modal", error);
      this.userMeResponse = false;
      this.errorMessage = translateText("map_component.error");
      this.elo = translateText("map_component.error");
      this.elo2v2 = translateText("map_component.error");
    } finally {
      this.loading = false;
      this.updateElo();
    }
  }

  createRenderRoot() {
    return this;
  }

  protected renderHeaderSlot() {
    return pageHead({
      title: translateText("mode_selector.ranked_title"),
      onBack: () => this.close(),
      backLabel: translateText("common.back"),
    });
  }

  protected renderBody() {
    return html`
      <div class="custom-scrollbar pg-page">
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
          ${this.renderCard(
            translateText("mode_selector.ranked_1v1_title"),
            this.errorMessage ??
              (this.isRankedEligible()
                ? translateText("matchmaking_modal.elo", { elo: this.elo })
                : translateText("mode_selector.ranked_title")),
            () => this.handleRanked("1v1"),
            false,
            this.partyReason("1v1"),
          )}
          ${this.renderCard(
            translateText("mode_selector.ranked_2v2_title"),
            this.errorMessage ??
              (this.isRankedEligible()
                ? translateText("matchmaking_modal.elo", { elo: this.elo2v2 })
                : translateText("mode_selector.ranked_title")),
            () => this.handleRanked("2v2"),
            false,
            this.partyReason("2v2"),
          )}
          ${this.renderCard(
            translateText("mode_selector.ranked_clanwars_title"),
            this.errorMessage ??
              translateText("mode_selector.ranked_clanwars_subtitle"),
            () => this.handleRanked("clanwars"),
            false,
            this.partyReason("clanwars"),
          )}
        </div>
        <p class="mt-4 text-xs text-white/55 leading-relaxed max-w-3xl">
          ${translateText("mode_selector.ranked_pairing_note")}
        </p>
        <ranked-progression
          class="block mt-6 pt-6 border-t border-white/10"
        ></ranked-progression>
        ${
          this.showTrustRequired
            ? trustRequiredDialog(
                this.isRankedEligible(),
                () => (this.showTrustRequired = false),
                "ranked",
              )
            : ""
        }
      </div>
    `;
  }

  private renderCard(
    title: string,
    subtitle: string,
    onClick: () => void,
    wide = false,
    partyReason: string | null = null,
  ) {
    // Ranked admits trusted accounts only: a green open lock when the
    // player's account is trusted, a red closed one otherwise.
    const lock = this.trustKnown()
      ? trustLockIcon(viewerIsTrusted(this.userMeResponse), {
          tooltipTitle: translateText(
            "mode_selector.ranked_trust_tooltip_title",
          ),
          position: "top-3 right-3",
        })
      : "";
    // A queue tile: mode name, the player's rating, and a rectangular Play
    // button along the bottom. The whole tile is the button.
    return html`
      <button
        @click=${onClick}
        ?disabled=${partyReason !== null}
        aria-disabled=${partyReason !== null}
        data-party-locked=${partyReason !== null ? "" : nothing}
        class="${wide ? "sm:col-span-3 " : ""}${
          partyReason !== null
            ? "opacity-50 cursor-not-allowed pointer-events-none "
            : ""
        }group relative flex flex-col w-full min-h-32 sm:min-h-40 text-left pg-panel px-4 pt-4 pb-4 gap-1 transition-colors hover:bg-white/[0.04] hover:border-white/20"
      >
        <h3 class="text-2xl font-bold text-white leading-tight tracking-tight">
          ${title}
        </h3>
        <p
          class="text-[13px] text-white/60 whitespace-pre-line leading-snug tabular-nums"
        >
          ${subtitle}
        </p>
        ${
          partyReason !== null
            ? html`<p
                class="mt-1 text-xs font-semibold text-amber-200 leading-tight"
              >
                ${partyReason}
              </p>`
            : nothing
        }
        <span
          class="pg-btn pg-btn--primary mt-auto w-full justify-between pointer-events-none"
          aria-hidden="true"
          >${translateText("main.play")}<svg
            viewBox="0 0 24 24"
            class="size-4"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path d="M5 12h14M13 6l6 6-6 6" /></svg
        ></span>
        ${lock}
      </button>
    `;
  }

  // Whether /users/@me has answered, so the trust tier can be read.
  private trustKnown(): boolean {
    return !this.loading && this.errorMessage === null;
  }

  private async handleRanked(mode: MatchmakingMode) {
    const partyReason = this.partyReason(mode);
    if (partyReason !== null) {
      showToast(partyReason, "red");
      return;
    }
    // Ranked admits trusted accounts only; the popup says how to get there
    // (sign in first when signed out). Unknown tier: the service decides.
    if (this.trustKnown() && !viewerIsTrusted(this.userMeResponse)) {
      this.showTrustRequired = true;
      return;
    }
    if ((await userAuth()) === false) {
      this.close();
      // Inside CrazyGames their sign-in opens; elsewhere our account page.
      if (gamePortal.isOnGamePortal()) void gamePortal.showAuthPrompt();
      else window.showPage?.("page-account");
      return;
    }

    // A party of two queues together: the leader asks the party room, which
    // checks both accounts and registers the pair, then broadcasts `go` so
    // every member (the leader too) opens the queue with the party id.
    if (mode === "2v2" && (this.party?.size ?? 1) === 2) {
      partyClient.go({ kind: "ranked2v2" });
      showToast(translateText("party.queueing_2v2"), "green");
      this.close();
      return;
    }

    document.dispatchEvent(
      new CustomEvent("open-matchmaking", { detail: { mode } }),
    );
  }
}
