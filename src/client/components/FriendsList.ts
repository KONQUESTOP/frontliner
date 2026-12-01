import {
  type FriendCandidate,
  FRIENDS_MAX,
  type FriendRequestView,
  type FriendView,
} from "@openfront/shared/friends/FriendsSchemas";
import { html, LitElement, nothing, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import {
  FRIENDS_CHANGED_EVENT,
  type FriendsSnapshot,
} from "../friends/FriendsContract";
import { onlineCount } from "../friends/FriendsReducer";
import { type AddResult, friendsStore } from "../friends/FriendsStore";
import { showInGameConfirm } from "../InGameModal";
import { parsePlayerProfilePath } from "../utilities/PlayerProfileUrl";
import { showToast, translateText } from "../Utils";
import { playerNameLink } from "./ui/PlayerNameLink";

// Account -> Friends tab. Reads FriendsStore (the same state as the Friends
// panel in the front-page scene and the nav bell), so an action here shows
// everywhere at once and live presence comes for free.

/**
 * Accept a pasted profile share link (`…/player/abc12345`, or the older
 * `…#modal=profile&publicID=abc12345`) and keep only the id, mirroring the
 * private-lobby join box. Only strings that are
 * actually URLs are touched: usernames render as `wonder #5005`, so a bare `#`
 * must be left alone.
 */
export function extractPublicIdFromUrl(input: string): string {
  // Schemes are case-insensitive, so `HTTPS://…` is a real link too.
  if (!/^https?:\/\//i.test(input)) return input;
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    // Half-typed and malformed URLs land here on every keystroke — expected,
    // so don't log; just hand the raw text back for the server to reject.
    return input;
  }
  // The canonical link names the player in its path.
  const fromPath = parsePlayerProfilePath(url.pathname);
  if (fromPath !== null) return fromPath;
  // Modals are hash-routed (`…/#modal=profile&publicID=abc12345`), so the id is
  // in the fragment, not the query string — `url.searchParams` is always empty
  // here. Parse the fragment's own `key=value&…` pairs instead.
  const params = new URLSearchParams(url.hash.replace(/^#/, ""));
  const publicId = params.get("publicID");
  if (publicId === null || publicId === "") return input;
  return publicId;
}

const STATUS_KEY = {
  online: "friends.status_online",
  in_game: "friends.status_in_game",
  offline: "friends.status_offline",
} as const;

@customElement("friends-list")
export class FriendsList extends LitElement {
  createRenderRoot() {
    return this;
  }

  @property({ type: String }) myPublicId = "";

  @state() private snap: FriendsSnapshot = friendsStore.snapshot();
  @state() private addInput = "";
  @state() private adding = false;
  @state() private candidates: FriendCandidate[] | null = null;
  @state() private busy = new Set<string>();

  connectedCallback(): void {
    super.connectedCallback();
    friendsStore.start();
    document.addEventListener(FRIENDS_CHANGED_EVENT, this.sync);
    this.sync();
  }

  disconnectedCallback(): void {
    document.removeEventListener(FRIENDS_CHANGED_EVENT, this.sync);
    super.disconnectedCallback();
  }

  private sync = (): void => {
    this.snap = friendsStore.snapshot();
  };

  private toastFor(r: AddResult): void {
    switch (r.kind) {
      case "requested":
        showToast(
          translateText("friends.request_sent_to", { name: r.name }),
          "green",
        );
        return;
      case "accepted":
        showToast(
          translateText("friends.now_friends", { name: r.name }),
          "green",
        );
        return;
      case "ambiguous":
        return;
      case "error":
        showToast(
          r.code === "generic"
            ? translateText("friends.err_generic")
            : translateText(`friends.err_${r.code}`, {
                name: r.name,
                max: FRIENDS_MAX,
              }),
          "red",
        );
    }
  }

  private async handleSend(): Promise<void> {
    const raw = this.addInput.trim();
    if (raw === "" || this.adding) return;
    // A pasted profile link names the player by id; anything else is a name.
    const fromLink = extractPublicIdFromUrl(raw);
    if (fromLink === this.myPublicId) {
      showToast(translateText("friends.cannot_friend_self"), "red");
      return;
    }
    this.adding = true;
    this.candidates = null;
    try {
      let r = await friendsStore.add(
        fromLink !== raw ? { publicId: fromLink } : raw,
      );
      // The box also takes a bare player ID: no such name, try it as one.
      if (
        r.kind === "error" &&
        r.code === "not_found" &&
        fromLink === raw &&
        /^[A-Za-z0-9_-]{6,32}$/.test(raw)
      ) {
        const byId = await friendsStore.add({ publicId: raw });
        if (byId.kind !== "error" || byId.code !== "not_found") r = byId;
      }
      if (r.kind === "ambiguous") this.candidates = r.candidates;
      else if (r.kind !== "error") this.addInput = "";
      this.toastFor(r);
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
      this.candidates = null;
      if (r.kind !== "error") this.addInput = "";
      this.toastFor(r);
    } finally {
      this.adding = false;
    }
  }

  private async run(
    id: string,
    fn: () => Promise<boolean>,
    okKey: string,
  ): Promise<void> {
    if (this.busy.has(id)) return;
    this.busy = new Set(this.busy).add(id);
    try {
      const ok = await fn();
      showToast(
        translateText(ok ? okKey : "friends.err_generic"),
        ok ? "green" : "red",
      );
    } finally {
      const next = new Set(this.busy);
      next.delete(id);
      this.busy = next;
    }
  }

  private async handleRemove(f: FriendView): Promise<void> {
    const confirmed = await showInGameConfirm(
      translateText("friends.remove_named_confirm", { name: f.username }),
    );
    if (!confirmed) return;
    await this.run(
      f.publicId,
      () => friendsStore.remove(f.publicId),
      "friends.friend_removed",
    );
  }

  private formatDate(ms: number): string {
    return new Date(ms).toLocaleDateString();
  }

  render(): TemplateResult {
    if (!this.snap.loaded) {
      return html`
        <div class="flex items-center justify-center p-12">
          <div
            class="h-8 w-8 animate-spin rounded-full border-2 border-white/15 border-t-sky-400"
          ></div>
        </div>
      `;
    }
    return html`
      <div class="friends-tab flex flex-col gap-5">
        ${this.renderAddSection()} ${this.renderRequestsSection()}
        ${this.renderFriendsSection()}
      </div>
    `;
  }

  private renderAddSection(): TemplateResult {
    return html`
      <section class="ft-block">
        <header class="ft-head">
          <h3>${translateText("friends.add_friend")}</h3>
          <span class="ft-sub">${translateText("friends.team_info")}</span>
        </header>
        <form
          class="flex flex-col gap-2 sm:flex-row"
          @submit=${(e: Event) => {
            e.preventDefault();
            void this.handleSend();
          }}
        >
          <input
            type="text"
            .value=${this.addInput}
            @input=${(e: Event) => {
              this.addInput = (e.target as HTMLInputElement).value;
              this.candidates = null;
            }}
            class="ft-input flex-1"
            placeholder=${translateText("friends.public_id_placeholder")}
            aria-label=${translateText("friends.public_id_placeholder")}
            maxlength="200"
            autocomplete="off"
            spellcheck="false"
          />
          <button
            type="submit"
            class="ft-btn ft-btn-primary"
            ?disabled=${this.adding || this.addInput.trim().length === 0}
          >
            ${translateText("friends.send_request")}
          </button>
        </form>
        ${
          this.candidates !== null
            ? html`<div class="ft-pick">
                <div class="ft-sub">
                  ${translateText("friends.ambiguous", {
                    name: this.addInput.trim(),
                  })}
                </div>
                ${this.candidates.map(
                  (c) =>
                    html`<button
                      class="ft-row ft-row-btn"
                      ?disabled=${this.adding}
                      @click=${() => void this.pick(c)}
                    >
                      <span class="ft-name">${c.username}</span>
                      ${
                        c.clanTag !== null
                          ? html`<span class="ft-meta">[${c.clanTag}]</span>`
                          : nothing
                      }
                      <span class="ft-meta ml-auto"
                        >${translateText("friends.add_button")}</span
                      >
                    </button>`,
                )}
              </div>`
            : nothing
        }
      </section>
    `;
  }

  private renderRequestsSection(): TemplateResult | typeof nothing {
    const { incoming, outgoing } = this.snap;
    if (incoming.length === 0 && outgoing.length === 0) return nothing;
    return html`
      <section class="ft-block">
        <header class="ft-head">
          <h3>${translateText("friends.pending_requests")}</h3>
        </header>
        ${
          incoming.length > 0
            ? html`<div class="ft-label">
                  ${translateText("friends.incoming")}
                  <span class="tabular-nums">${incoming.length}</span>
                </div>
                <div class="ft-rows">
                  ${repeat(
                    incoming,
                    (r) => r.publicId,
                    (r) => this.renderRequestRow(r, "incoming"),
                  )}
                </div>`
            : nothing
        }
        ${
          outgoing.length > 0
            ? html`<div class="ft-label">
                  ${translateText("friends.outgoing")}
                  <span class="tabular-nums">${outgoing.length}</span>
                </div>
                <div class="ft-rows">
                  ${repeat(
                    outgoing,
                    (r) => r.publicId,
                    (r) => this.renderRequestRow(r, "outgoing"),
                  )}
                </div>`
            : nothing
        }
      </section>
    `;
  }

  private renderRequestRow(
    r: FriendRequestView,
    direction: "incoming" | "outgoing",
  ): TemplateResult {
    const busy = this.busy.has(r.publicId);
    return html`
      <div class="ft-row">
        <div class="min-w-0 flex-1">
          ${playerNameLink(this, r.username, r.publicId)}
        </div>
        <span class="ft-meta tabular-nums">${this.formatDate(r.at)}</span>
        ${
          direction === "incoming"
            ? html`
                <button
                  class="ft-btn ft-btn-ok"
                  ?disabled=${busy}
                  @click=${() =>
                    void this.run(
                      r.publicId,
                      () => friendsStore.accept(r.publicId),
                      "friends.request_accepted",
                    )}
                >
                  ${translateText("friends.accept")}
                </button>
                <button
                  class="ft-btn"
                  ?disabled=${busy}
                  @click=${() =>
                    void this.run(
                      r.publicId,
                      () => friendsStore.decline(r.publicId),
                      "friends.request_denied",
                    )}
                >
                  ${translateText("friends.deny")}
                </button>
              `
            : html`
                <button
                  class="ft-btn"
                  ?disabled=${busy}
                  @click=${() =>
                    void this.run(
                      r.publicId,
                      () => friendsStore.withdraw(r.publicId),
                      "friends.request_withdrawn",
                    )}
                >
                  ${translateText("friends.withdraw")}
                </button>
              `
        }
      </div>
    `;
  }

  private renderFriendsSection(): TemplateResult {
    const friends = this.snap.friends;
    return html`
      <section class="ft-block">
        <header class="ft-head">
          <h3>
            ${translateText("friends.your_friends")}
            <span class="ft-count tabular-nums">${friends.length}</span>
          </h3>
          ${
            friends.length > 0
              ? html`<span class="ft-sub ft-online"
                  >${translateText("friends.online_count", {
                    count: onlineCount(this.snap),
                  })}</span
                >`
              : nothing
          }
        </header>
        ${
          friends.length === 0
            ? html`<div class="ft-empty">
                <div class="font-semibold text-white/80">
                  ${translateText("friends.empty_title")}
                </div>
                <p>${translateText("friends.empty_hint")}</p>
              </div>`
            : html`<div class="ft-rows">
                ${repeat(
                  friends,
                  (f) => f.publicId,
                  (f) => html`
                    <div class="ft-row is-${f.presence}">
                      <span class="ft-dot" aria-hidden="true"></span>
                      <div class="min-w-0 flex-1">
                        ${playerNameLink(this, f.username, f.publicId)}
                      </div>
                      <span class="ft-status"
                        >${translateText(STATUS_KEY[f.presence])}</span
                      >
                      <span class="ft-meta tabular-nums hidden sm:inline"
                        >${translateText("friends.friends_since", {
                          date: this.formatDate(f.since),
                        })}</span
                      >
                      <button
                        class="ft-btn ft-btn-danger"
                        ?disabled=${this.busy.has(f.publicId)}
                        @click=${() => void this.handleRemove(f)}
                      >
                        ${translateText("friends.remove")}
                      </button>
                    </div>
                  `,
                )}
              </div>`
        }
      </section>
    `;
  }
}
