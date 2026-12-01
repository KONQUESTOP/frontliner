import {
  type FriendCandidate,
  FRIENDS_MAX,
  type FriendRequestView,
  type FriendView,
} from "@openfront/shared/friends/FriendsSchemas";
import { html, LitElement, nothing, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import { showInGameConfirm } from "../InGameModal";
import { PARTY_CHANGED_EVENT, partyState } from "../party/PartyState";
import { translateText } from "../Utils";
import {
  FRIENDS_CHANGED_EVENT,
  type FriendsPanelVariant,
  type FriendsSnapshot,
} from "./FriendsContract";
import { onlineCount } from "./FriendsReducer";
import { type AddResult, friendsStore } from "./FriendsStore";

// <friends-panel>: the Friends HUD panel in the front-page scene, under the
// party strip (rail, desktop) or as a "Friends · N online" bar that expands
// in place (sheet, phones). Everything comes from FriendsStore; the store
// gets it pushed through the inbox, so the panel never fetches on its own.
//
//   header      FRIENDS  ·  N online
//   add row     username + Add (Enter); the answer shows inline: sent,
//               "pick one" for same-named players, or the error
//   requests    incoming: Accept / Decline
//   friends     online (green, Invite), in a game (amber, Invite: the inbox
//               holds it), offline collapsed; Remove behind the row menu
//   sent        outgoing requests, collapsed, with Withdraw
// Styles: styles/home/friends.css (.fp-*).

type Feedback =
  | { tone: "ok" | "err"; text: string }
  | { tone: "pick"; name: string; candidates: FriendCandidate[] }
  | null;

const AVATAR_HUES = [199, 152, 38, 280, 340, 12, 172, 220];

function hueOf(publicId: string): number {
  let h = 0;
  for (let i = 0; i < publicId.length; i++) {
    h = (h * 31 + publicId.charCodeAt(i)) >>> 0;
  }
  return AVATAR_HUES[h % AVATAR_HUES.length];
}

function initialOf(name: string): string {
  return (name.trim()[0] ?? "?").toUpperCase();
}

const ICON_INVITE = html`<svg viewBox="0 0 16 16" aria-hidden="true">
  <path
    d="M6 7.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Zm-4.5 6c0-2.2 2-3.8 4.5-3.8s4.5 1.6 4.5 3.8M12.5 5v5M10 7.5h5"
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
    stroke-linecap="round"
  />
</svg>`;
const ICON_MORE = html`<svg viewBox="0 0 16 16" aria-hidden="true">
  <circle cx="3.5" cy="8" r="1.3" fill="currentColor" />
  <circle cx="8" cy="8" r="1.3" fill="currentColor" />
  <circle cx="12.5" cy="8" r="1.3" fill="currentColor" />
</svg>`;
const ICON_CHEVRON = html`<svg viewBox="0 0 16 16" aria-hidden="true">
  <path
    d="m4 6 4 4 4-4"
    fill="none"
    stroke="currentColor"
    stroke-width="1.6"
    stroke-linecap="round"
    stroke-linejoin="round"
  />
</svg>`;
const ICON_CHECK = html`<svg viewBox="0 0 16 16" aria-hidden="true">
  <path
    d="m3.5 8.5 3 3 6-7"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
    stroke-linecap="round"
    stroke-linejoin="round"
  />
</svg>`;
const ICON_X = html`<svg viewBox="0 0 16 16" aria-hidden="true">
  <path
    d="M4.5 4.5l7 7m0-7-7 7"
    fill="none"
    stroke="currentColor"
    stroke-width="1.7"
    stroke-linecap="round"
  />
</svg>`;
const ICON_BLOCK = html`<svg viewBox="0 0 16 16" aria-hidden="true">
  <circle
    cx="8"
    cy="8"
    r="5.5"
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
  />
  <path d="m4.2 11.8 7.6-7.6" stroke="currentColor" stroke-width="1.5" />
</svg>`;

@customElement("friends-panel")
export class FriendsPanel extends LitElement {
  @property({ type: String, reflect: true }) variant: FriendsPanelVariant =
    "rail";

  @state() private snap: FriendsSnapshot = friendsStore.snapshot();
  @state() private signedIn = friendsStore.self() !== null;
  @state() private expanded = false;
  @state() private showOffline = false;
  @state() private showSent = false;
  @state() private draft = "";
  @state() private adding = false;
  @state() private feedback: Feedback = null;
  @state() private menuFor: string | null = null;
  @state() private busy = new Set<string>();

  private feedbackTimer: ReturnType<typeof setTimeout> | null = null;

  createRenderRoot() {
    return this;
  }

  connectedCallback(): void {
    super.connectedCallback();
    friendsStore.start();
    this.sync();
    document.addEventListener(FRIENDS_CHANGED_EVENT, this.sync);
    document.addEventListener(PARTY_CHANGED_EVENT, this.onParty);
    document.addEventListener("click", this.onDocClick);
    document.addEventListener("keydown", this.onKey);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener(FRIENDS_CHANGED_EVENT, this.sync);
    document.removeEventListener(PARTY_CHANGED_EVENT, this.onParty);
    document.removeEventListener("click", this.onDocClick);
    document.removeEventListener("keydown", this.onKey);
    if (this.feedbackTimer !== null) clearTimeout(this.feedbackTimer);
  }

  private sync = (): void => {
    this.snap = friendsStore.snapshot();
    this.signedIn = friendsStore.self() !== null;
    // Invite marks live in the store: repaint even if the snapshot is equal.
    this.requestUpdate();
  };

  private onParty = (): void => this.requestUpdate();

  private onDocClick = (e: Event): void => {
    if (this.menuFor === null) return;
    const t = e.target as Element | null;
    if (!t?.closest?.(".fp-menu-wrap")) this.menuFor = null;
  };

  private onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape" && this.menuFor !== null) this.menuFor = null;
  };

  // ---- Actions ------------------------------------------------------------

  private setFeedback(f: Feedback, ms = 6_000): void {
    this.feedback = f;
    if (this.feedbackTimer !== null) clearTimeout(this.feedbackTimer);
    this.feedbackTimer = null;
    if (f !== null && f.tone !== "pick") {
      this.feedbackTimer = setTimeout(() => {
        this.feedback = null;
        this.feedbackTimer = null;
      }, ms);
    }
  }

  private feedbackFor(r: AddResult): Feedback {
    switch (r.kind) {
      case "requested":
        return {
          tone: "ok",
          text: translateText("friends.request_sent_to", { name: r.name }),
        };
      case "accepted":
        return {
          tone: "ok",
          text: translateText("friends.now_friends", { name: r.name }),
        };
      case "ambiguous":
        return { tone: "pick", name: r.name, candidates: r.candidates };
      case "error":
        return {
          tone: "err",
          text:
            r.code === "generic"
              ? translateText("friends.err_generic")
              : translateText(`friends.err_${r.code}`, {
                  name: r.name,
                  max: FRIENDS_MAX,
                }),
        };
    }
  }

  private async submitAdd(e?: Event): Promise<void> {
    e?.preventDefault();
    const name = this.draft.trim();
    if (name === "" || this.adding) return;
    this.adding = true;
    try {
      const r = await friendsStore.add(name);
      if (r.kind === "requested" || r.kind === "accepted") this.draft = "";
      this.setFeedback(this.feedbackFor(r));
    } finally {
      this.adding = false;
    }
  }

  private async pick(c: FriendCandidate): Promise<void> {
    if (this.adding) return;
    this.adding = true;
    try {
      const r = await friendsStore.add({
        publicId: c.publicId,
        username: c.username,
      });
      if (r.kind !== "error") this.draft = "";
      this.setFeedback(this.feedbackFor(r));
    } finally {
      this.adding = false;
    }
  }

  private async run(id: string, fn: () => Promise<unknown>): Promise<void> {
    if (this.busy.has(id)) return;
    this.busy = new Set(this.busy).add(id);
    try {
      await fn();
    } finally {
      const next = new Set(this.busy);
      next.delete(id);
      this.busy = next;
    }
  }

  private async confirmRemove(f: FriendView): Promise<void> {
    this.menuFor = null;
    const ok = await showInGameConfirm(
      translateText("friends.remove_named_confirm", { name: f.username }),
    );
    if (!ok) return;
    await this.run(f.publicId, () => friendsStore.remove(f.publicId));
  }

  private async confirmBlock(publicId: string, name: string): Promise<void> {
    this.menuFor = null;
    const ok = await showInGameConfirm(
      translateText("friends.block_named_confirm", { name }),
    );
    if (!ok) return;
    await this.run(publicId, () => friendsStore.block(publicId));
  }

  private openAccount(): void {
    window.showPage?.("page-account");
  }

  // ---- Render -------------------------------------------------------------

  render() {
    const sheet = this.variant === "sheet";
    const open = !sheet || this.expanded;
    const online = onlineCount(this.snap);
    return html`
      <section
        class="fp hud relative isolate text-white ${sheet ? "fp-sheet" : "fp-rail"} ${open ? "is-open" : ""}"
        style="--hud: 34 168 240"
        aria-label=${translateText("friends.panel_title")}
      >
        <span class="hud-fill -inset-px" aria-hidden="true"></span>
        <span class="hud-ring -inset-px" aria-hidden="true"></span>
        ${sheet ? this.renderSheetBar(online, open) : this.renderHeader(online)}
        ${open ? this.renderBody() : nothing}
      </section>
    `;
  }

  private renderHeader(online: number): TemplateResult {
    return html`<header class="fp-head">
      <span class="party-title-pip" aria-hidden="true"></span>
      <h2 class="fp-title">${translateText("friends.panel_title")}</h2>
      ${
        this.signedIn && this.snap.loaded
          ? html`<span class="fp-count hud-mono ${online > 0 ? "is-live" : ""}"
              ><i aria-hidden="true"></i>${translateText(
                "friends.online_count",
                {
                  count: online,
                },
              )}</span
            >`
          : nothing
      }
    </header>`;
  }

  private renderSheetBar(online: number, open: boolean): TemplateResult {
    const pending = this.snap.incoming.length;
    return html`<button
      class="fp-sheet-bar"
      aria-expanded=${open ? "true" : "false"}
      @click=${() => (this.expanded = !this.expanded)}
    >
      <span class="party-title-pip" aria-hidden="true"></span>
      <span class="fp-title">${translateText("friends.panel_title")}</span>
      ${
        this.signedIn && this.snap.loaded
          ? html`<span class="fp-count hud-mono ${online > 0 ? "is-live" : ""}"
              ><i aria-hidden="true"></i>${translateText(
                "friends.online_count",
                {
                  count: online,
                },
              )}</span
            >`
          : nothing
      }
      ${
        pending > 0
          ? html`<span class="fp-badge" aria-hidden="true">${pending}</span>`
          : nothing
      }
      <span class="sr-only"
        >${translateText(open ? "friends.collapse" : "friends.expand")}</span
      >
      <span class="fp-chevron ${open ? "is-up" : ""}">${ICON_CHEVRON}</span>
    </button>`;
  }

  private renderBody(): TemplateResult {
    if (!this.signedIn) {
      return html`<div class="fp-body">
        <button class="fp-signin" @click=${() => this.openAccount()}>
          ${ICON_INVITE}<span>${translateText("friends.sign_in")}</span>
        </button>
      </div>`;
    }
    if (!this.snap.loaded) {
      return html`<div class="fp-body" aria-busy="true">
        <div class="fp-skeleton"></div>
        <div class="fp-skeleton"></div>
        <div class="fp-skeleton"></div>
      </div>`;
    }
    const s = this.snap;
    const online = s.friends.filter((f) => f.presence === "online");
    const inGame = s.friends.filter((f) => f.presence === "in_game");
    const offline = s.friends.filter((f) => f.presence === "offline");
    const empty =
      s.friends.length === 0 &&
      s.incoming.length === 0 &&
      s.outgoing.length === 0;
    return html`<div class="fp-body">
      ${this.renderAdd()}
      ${
        s.incoming.length > 0
          ? html`<div class="fp-section">
              <div class="fp-section-head hud-mono">
                ${translateText("friends.requests_title")}
                <span class="fp-badge">${s.incoming.length}</span>
              </div>
              ${repeat(
                s.incoming,
                (r) => r.publicId,
                (r) => this.renderIncoming(r),
              )}
            </div>`
          : nothing
      }
      ${
        empty
          ? html`<div class="fp-empty">
              <div class="fp-empty-title">
                ${translateText("friends.empty_title")}
              </div>
              <p>${translateText("friends.empty_hint")}</p>
            </div>`
          : nothing
      }
      ${
        online.length + inGame.length > 0
          ? html`<div class="fp-section fp-list">
              ${repeat(
                [...online, ...inGame],
                (f) => f.publicId,
                (f) => this.renderFriend(f),
              )}
            </div>`
          : nothing
      }
      ${
        offline.length > 0
          ? html`<div class="fp-section">
              <button
                class="fp-toggle hud-mono"
                aria-expanded=${this.showOffline ? "true" : "false"}
                @click=${() => (this.showOffline = !this.showOffline)}
              >
                <span
                  >${
                    this.showOffline
                      ? translateText("friends.hide_offline")
                      : translateText("friends.show_offline", {
                          count: offline.length,
                        })
                  }</span
                >
                <span class="fp-chevron ${this.showOffline ? "is-up" : ""}"
                  >${ICON_CHEVRON}</span
                >
              </button>
              ${
                this.showOffline
                  ? html`<div class="fp-list">
                      ${repeat(
                        offline,
                        (f) => f.publicId,
                        (f) => this.renderFriend(f),
                      )}
                    </div>`
                  : nothing
              }
            </div>`
          : nothing
      }
      ${
        s.outgoing.length > 0
          ? html`<div class="fp-section">
              <button
                class="fp-toggle hud-mono"
                aria-expanded=${this.showSent ? "true" : "false"}
                @click=${() => (this.showSent = !this.showSent)}
              >
                <span
                  >${translateText("friends.sent_title")}
                  <b class="tabular-nums">${s.outgoing.length}</b></span
                >
                <span class="fp-chevron ${this.showSent ? "is-up" : ""}"
                  >${ICON_CHEVRON}</span
                >
              </button>
              ${
                this.showSent
                  ? html`<div class="fp-list">
                      ${repeat(
                        s.outgoing,
                        (r) => r.publicId,
                        (r) => this.renderOutgoing(r),
                      )}
                    </div>`
                  : nothing
              }
            </div>`
          : nothing
      }
    </div>`;
  }

  private renderAdd(): TemplateResult {
    const f = this.feedback;
    return html`<form
        class="fp-add"
        @submit=${(e: Event) => void this.submitAdd(e)}
      >
        <input
          class="fp-input"
          type="text"
          autocomplete="off"
          spellcheck="false"
          maxlength="40"
          .value=${this.draft}
          placeholder=${translateText("friends.add_placeholder")}
          aria-label=${translateText("friends.add_placeholder")}
          @input=${(e: Event) => {
            this.draft = (e.target as HTMLInputElement).value;
            if (this.feedback?.tone === "pick") this.setFeedback(null);
          }}
        />
        <button
          class="fp-add-btn"
          type="submit"
          ?disabled=${this.adding || this.draft.trim() === ""}
        >
          ${translateText("friends.add_button")}
        </button>
      </form>
      ${
        f === null
          ? nothing
          : f.tone === "pick"
            ? html`<div class="fp-pick" role="group">
                <div class="fp-pick-head">
                  ${translateText("friends.ambiguous", { name: f.name })}
                </div>
                ${f.candidates.map(
                  (c) =>
                    html`<button
                      class="fp-pick-row"
                      ?disabled=${this.adding}
                      @click=${() => void this.pick(c)}
                    >
                      <span
                        class="fp-avatar"
                        style="--av: ${hueOf(c.publicId)}"
                        aria-hidden="true"
                        >${initialOf(c.username)}</span
                      >
                      <span class="fp-name">${c.username}</span>
                      ${
                        c.clanTag !== null
                          ? html`<span class="fp-tag hud-mono"
                              >[${c.clanTag}]</span
                            >`
                          : nothing
                      }
                      <span class="fp-pick-add">${ICON_INVITE}</span>
                    </button>`,
                )}
              </div>`
            : html`<p
                class="fp-feedback ${f.tone === "ok" ? "is-ok" : "is-err"}"
                role="status"
              >
                ${f.text}
              </p>`
      }`;
  }

  private renderIncoming(r: FriendRequestView): TemplateResult {
    const busy = this.busy.has(r.publicId);
    return html`<div class="fp-row is-request">
      <span
        class="fp-avatar"
        style="--av: ${hueOf(r.publicId)}"
        aria-hidden="true"
        >${initialOf(r.username)}</span
      >
      <span class="fp-name" title=${r.username}>${r.username}</span>
      <span class="fp-actions">
        <button
          class="fp-icon-btn is-accept"
          ?disabled=${busy}
          aria-label=${translateText("friends.accept")}
          title=${translateText("friends.accept")}
          @click=${() => void this.run(r.publicId, () => friendsStore.accept(r.publicId))}
        >
          ${ICON_CHECK}
        </button>
        <button
          class="fp-icon-btn"
          ?disabled=${busy}
          aria-label=${translateText("friends.deny")}
          title=${translateText("friends.deny")}
          @click=${() => void this.run(r.publicId, () => friendsStore.decline(r.publicId))}
        >
          ${ICON_X}
        </button>
        <button
          class="fp-icon-btn"
          ?disabled=${busy}
          aria-label=${translateText("friends.block")}
          title=${translateText("friends.block")}
          @click=${() => void this.confirmBlock(r.publicId, r.username)}
        >
          ${ICON_BLOCK}
        </button>
      </span>
    </div>`;
  }

  private renderOutgoing(r: FriendRequestView): TemplateResult {
    const busy = this.busy.has(r.publicId);
    return html`<div class="fp-row is-sent">
      <span
        class="fp-avatar"
        style="--av: ${hueOf(r.publicId)}"
        aria-hidden="true"
        >${initialOf(r.username)}</span
      >
      <span class="fp-name" title=${r.username}>${r.username}</span>
      <button
        class="fp-text-btn"
        ?disabled=${busy}
        @click=${() => void this.run(r.publicId, () => friendsStore.withdraw(r.publicId))}
      >
        ${translateText("friends.withdraw")}
      </button>
    </div>`;
  }

  private renderInvite(f: FriendView): TemplateResult | typeof nothing {
    if (f.presence === "offline") return nothing;
    const party = partyState();
    if (party?.members.some((m) => m.publicId === f.publicId)) {
      return html`<span class="fp-state hud-mono"
        >${translateText("friends.in_party")}</span
      >`;
    }
    const st = friendsStore.inviteState(f.publicId);
    if (st === "sent") {
      return html`<span class="fp-state is-sent hud-mono" role="status"
        >${ICON_CHECK}${translateText("friends.invite_sent")}</span
      >`;
    }
    if (st === "waiting") {
      return html`<span class="fp-state is-waiting hud-mono" role="status"
        >${translateText("friends.invite_waiting")}</span
      >`;
    }
    return html`<button
      class="fp-invite"
      title=${translateText("friends.invite_to_party")}
      aria-label=${`${translateText("friends.invite_to_party")}: ${f.username}`}
      @click=${() => friendsStore.inviteToParty(f.publicId)}
    >
      ${ICON_INVITE}<span>${translateText("party.invite_button")}</span>
    </button>`;
  }

  private renderFriend(f: FriendView): TemplateResult {
    const menuOpen = this.menuFor === f.publicId;
    const statusKey =
      f.presence === "online"
        ? "friends.status_online"
        : f.presence === "in_game"
          ? "friends.status_in_game"
          : "friends.status_offline";
    return html`<div class="fp-row is-${f.presence}">
      <span
        class="fp-avatar"
        style="--av: ${hueOf(f.publicId)}"
        aria-hidden="true"
        >${initialOf(f.username)}<i class="fp-dot"></i
      ></span>
      <span class="fp-who">
        <span class="fp-name" title=${f.username}>${f.username}</span>
        <span class="fp-status">${translateText(statusKey)}</span>
      </span>
      <span class="fp-actions">
        ${this.renderInvite(f)}
        <span class="fp-menu-wrap">
          <button
            class="fp-icon-btn fp-more"
            aria-haspopup="menu"
            aria-expanded=${menuOpen ? "true" : "false"}
            aria-label=${f.username}
            @click=${() => (this.menuFor = menuOpen ? null : f.publicId)}
          >
            ${ICON_MORE}
          </button>
          ${
            menuOpen
              ? html`<div class="fp-menu" role="menu">
                  <button
                    role="menuitem"
                    class="is-danger"
                    ?disabled=${this.busy.has(f.publicId)}
                    @click=${() => void this.confirmRemove(f)}
                  >
                    ${translateText("friends.remove")}
                  </button>
                  <button
                    role="menuitem"
                    class="is-danger"
                    ?disabled=${this.busy.has(f.publicId)}
                    @click=${() => void this.confirmBlock(f.publicId, f.username)}
                  >
                    ${translateText("friends.block")}
                  </button>
                </div>`
              : nothing
          }
        </span>
      </span>
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "friends-panel": FriendsPanel;
  }
}
