import { html, LitElement, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { showToast, translateText } from "../Utils";
import { FRIENDS_CHANGED_EVENT, type FriendRelation } from "./FriendsContract";
import { friendsStore } from "./FriendsStore";

// <add-friend-chip>: one click "Add friend" under a party member's nameplate
// (PartyPanel.ts). Nothing for yourself, signed out, an existing friend or
// before FriendsStore loaded; "Requested" (disabled) while your request is
// pending; "Accept friend" when they asked you. `compact` is icon-only.
// Styles: styles/home/friends.css (.afc).

const ICON_ADD = html`<svg viewBox="0 0 16 16" aria-hidden="true">
  <path
    d="M6 7.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Zm-4.5 6c0-2.2 2-3.8 4.5-3.8s4.5 1.6 4.5 3.8M12.5 5v5M10 7.5h5"
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
    stroke-linecap="round"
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
const ICON_CLOCK = html`<svg viewBox="0 0 16 16" aria-hidden="true">
  <circle
    cx="8"
    cy="8"
    r="5.8"
    fill="none"
    stroke="currentColor"
    stroke-width="1.4"
  />
  <path
    d="M8 5v3.2l2 1.3"
    fill="none"
    stroke="currentColor"
    stroke-width="1.4"
    stroke-linecap="round"
  />
</svg>`;

@customElement("add-friend-chip")
export class AddFriendChip extends LitElement {
  @property({ attribute: false }) publicId = "";
  @property({ attribute: false }) username = "";
  @property({ type: Boolean }) compact = false;

  @state() private relation: FriendRelation = "unknown";
  @state() private busy = false;

  createRenderRoot() {
    return this;
  }

  connectedCallback(): void {
    super.connectedCallback();
    friendsStore.start();
    document.addEventListener(FRIENDS_CHANGED_EVENT, this.sync);
    this.sync();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener(FRIENDS_CHANGED_EVENT, this.sync);
  }

  protected willUpdate(changed: Map<PropertyKey, unknown>): void {
    if (changed.has("publicId")) {
      this.relation = friendsStore.relation(this.publicId);
    }
  }

  private sync = (): void => {
    this.relation = friendsStore.relation(this.publicId);
  };

  private async onClick(e: Event): Promise<void> {
    // The chip sits on a member tile that may have its own click handling.
    e.stopPropagation();
    if (this.busy) return;
    this.busy = true;
    try {
      if (this.relation === "incoming") {
        const ok = await friendsStore.accept(this.publicId);
        showToast(
          ok
            ? translateText("friends.now_friends", { name: this.username })
            : translateText("friends.err_generic"),
          ok ? "green" : "red",
        );
        return;
      }
      const r = await friendsStore.add({
        publicId: this.publicId,
        username: this.username,
      });
      if (r.kind === "error") {
        showToast(
          r.code === "generic"
            ? translateText("friends.err_generic")
            : translateText(`friends.err_${r.code}`, { name: this.username }),
          "red",
        );
      } else if (r.kind === "accepted") {
        showToast(
          translateText("friends.now_friends", { name: this.username }),
          "green",
        );
      }
    } finally {
      this.busy = false;
      this.sync();
    }
  }

  render() {
    const rel = this.relation;
    if (
      this.publicId === "" ||
      (rel !== "none" && rel !== "outgoing" && rel !== "incoming")
    ) {
      return nothing;
    }
    const key =
      rel === "outgoing"
        ? "friends.chip_requested"
        : rel === "incoming"
          ? "friends.chip_accept"
          : "friends.chip_add";
    const label = translateText(key);
    const icon =
      rel === "outgoing"
        ? ICON_CLOCK
        : rel === "incoming"
          ? ICON_CHECK
          : ICON_ADD;
    return html`<button
      class="afc is-${rel} ${this.compact ? "is-compact" : ""}"
      ?disabled=${rel === "outgoing" || this.busy}
      aria-label=${`${label}: ${this.username}`}
      title=${label}
      @click=${(e: Event) => void this.onClick(e)}
    >
      ${icon}${this.compact ? nothing : html`<span>${label}</span>`}
    </button>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "add-friend-chip": AddFriendChip;
  }
}
