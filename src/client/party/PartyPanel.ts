import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { assetUrl } from "@openfront/shared/AssetUrls";
import { catalogExtra } from "@openfront/shared/FrontlinerCosmetics";
import {
  PARTY_MAX_SIZE,
  PARTY_SLOT_COLORS,
  type PartyMember,
} from "@openfront/shared/party/PartySchemas";
import { html, LitElement, nothing, type TemplateResult } from "lit";
import { customElement, query, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import "../friends/AddFriendChip";
import "../friends/FriendsPanel";
import { gamePortal } from "../GamePortal";
import {
  extraEquipped,
  LAND_CHANGED_EVENT,
  readLandChoice,
} from "../inventory/Loadout";
import { equippedSkinId } from "../inventory/OwnedSkins";
import { lastUserMeResponse } from "../UserMeBroadcast";
import {
  CROWN_KEY,
  PATTERN_KEY,
  USER_SETTINGS_CHANGED_EVENT,
} from "../UserSettings";
import { copyToClipboard, showToast, translateText } from "../Utils";
import { inboxClient } from "./InboxClient";
import { LOCKER_PREVIEW_EVENT, previewing, previewOr } from "./LockerPreview";
import {
  PARTY_INVITE_RESULT_EVENT,
  partyClient,
  type PartyInviteResultDetail,
} from "./PartyClient";
import "./PartyLand";
import { mountPartyInviteToast } from "./PartyInviteToast";
import {
  PARTY_CHANGED_EVENT,
  partyState,
  partyStatus,
  type PartyView,
} from "./PartyState";

// The squad on the front-page scene (PlayPage.ts): up to four members
// standing centre stage on glowing platforms as skinned pieces of land (your
// own in the middle: drag it to tilt it, tap it to drop a bomb, with your
// equipped crown floating over it), plus the left column of the scene: the
// party strip with the invite box and the party controls, then the Friends
// panel (<friends-panel>, src/client/friends). What you wear is picked in the
// locker (PartyLocker.ts), not here. The host is `display: contents`: the
// slots are items of PlayPage's `.scene-stage` grid and the left column is
// placed by styles/home/scene.css. Solo (no party) it is your land, invite
// pads and "Invite friends"; signed out, your land and a sign-in prompt.
// Styles: styles.css, "Party screen", and styles/home/scene.css.

type Feedback = { text: string; tone: "ok" | "warn" } | null;

const ICON_CROWN = html`<svg viewBox="0 0 20 20" aria-hidden="true">
  <path
    fill="currentColor"
    d="M2.5 6.2 6.6 9.4 10 3.6l3.4 5.8 4.1-3.2-1.6 9H4.1l-1.6-9Zm1.8 10.6h11.4v1.4H4.3z"
  />
</svg>`;
const ICON_CHECK = html`<svg viewBox="0 0 16 16" aria-hidden="true">
  <path
    d="M3.5 8.5 6.5 11.5 12.5 4.5"
    fill="none"
    stroke="currentColor"
    stroke-width="2.4"
    stroke-linecap="round"
    stroke-linejoin="round"
  />
</svg>`;
const ICON_PLUS = html`<svg viewBox="0 0 20 20" aria-hidden="true">
  <path
    d="M10 4v12M4 10h12"
    stroke="currentColor"
    stroke-width="2.2"
    stroke-linecap="round"
  />
</svg>`;
const ICON_LINK = html`<svg viewBox="0 0 20 20" aria-hidden="true">
  <path
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
    stroke-linecap="round"
    d="M8.5 11.5a3.2 3.2 0 0 0 4.6 0l2.6-2.6a3.2 3.2 0 0 0-4.6-4.6l-1 1M11.5 8.5a3.2 3.2 0 0 0-4.6 0L4.3 11.1a3.2 3.2 0 0 0 4.6 4.6l1-1"
  />
</svg>`;
const ICON_LEAVE = html`<svg viewBox="0 0 20 20" aria-hidden="true">
  <path
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
    stroke-linecap="round"
    stroke-linejoin="round"
    d="M8 4H4.8A1.8 1.8 0 0 0 3 5.8v8.4A1.8 1.8 0 0 0 4.8 16H8M12.5 6.5 16 10l-3.5 3.5M16 10H7.5"
  />
</svg>`;
const ICON_DOTS = html`<svg viewBox="0 0 20 20" aria-hidden="true">
  <circle cx="4.5" cy="10" r="1.6" fill="currentColor" />
  <circle cx="10" cy="10" r="1.6" fill="currentColor" />
  <circle cx="15.5" cy="10" r="1.6" fill="currentColor" />
</svg>`;
/** Local sandbox members (no party): the player alone. */
interface Slot {
  member: PartyMember | null;
  local: boolean;
  /** Slot colour index (0-3): the member's place in the party. */
  color: number;
}

@customElement("party-panel")
export class PartyPanel extends LitElement {
  @state() private view: PartyView | null = partyState();
  @state() private userMe: UserMeResponse | false =
    lastUserMeResponse()?.response ?? false;
  /** Desktop layout (>= 1024 px): the friends rail; phones: the sheet. */
  @state() private wide = true;
  @state() private menuFor: string | null = null;
  @state() private feedback: Feedback = null;
  @state() private candidates: { publicId: string; username: string }[] = [];
  @state() private inviteName = "";
  /** Bumped when the local name or skin changes outside this element. */
  @state() private localSeq = 0;

  @query("#party-invite-input") private inviteInput?: HTMLInputElement;

  private feedbackTimer: ReturnType<typeof setTimeout> | null = null;
  private wideQuery: MediaQueryList | null = null;

  createRenderRoot() {
    return this;
  }

  connectedCallback(): void {
    super.connectedCallback();
    partyClient.start();
    inboxClient.start();
    mountPartyInviteToast();
    this.view = partyState();
    this.userMe = lastUserMeResponse()?.response ?? false;
    document.addEventListener(PARTY_CHANGED_EVENT, this.onParty);
    document.addEventListener("userMeResponse", this.onUserMe);
    document.addEventListener(PARTY_INVITE_RESULT_EVENT, this.onInviteResult);
    document.addEventListener("input", this.onNameEdit, true);
    document.addEventListener("change", this.onNameEdit, true);
    document.addEventListener("click", this.onDocClick);
    document.addEventListener("keydown", this.onKey);
    for (const key of [PATTERN_KEY, CROWN_KEY]) {
      window.addEventListener(
        `${USER_SETTINGS_CHANGED_EVENT}:${key}`,
        this.onLocalChange,
      );
    }
    window.addEventListener(LAND_CHANGED_EVENT, this.onLocalChange);
    document.addEventListener(LOCKER_PREVIEW_EVENT, this.onLocalChange);
    try {
      this.wideQuery = matchMedia("(min-width: 1024px)");
      this.wide = this.wideQuery.matches;
      this.wideQuery.addEventListener("change", this.onWide);
    } catch {
      this.wideQuery = null;
    }
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener(PARTY_CHANGED_EVENT, this.onParty);
    document.removeEventListener("userMeResponse", this.onUserMe);
    document.removeEventListener(
      PARTY_INVITE_RESULT_EVENT,
      this.onInviteResult,
    );
    document.removeEventListener("input", this.onNameEdit, true);
    document.removeEventListener("change", this.onNameEdit, true);
    document.removeEventListener("click", this.onDocClick);
    document.removeEventListener("keydown", this.onKey);
    for (const key of [PATTERN_KEY, CROWN_KEY]) {
      window.removeEventListener(
        `${USER_SETTINGS_CHANGED_EVENT}:${key}`,
        this.onLocalChange,
      );
    }
    window.removeEventListener(LAND_CHANGED_EVENT, this.onLocalChange);
    document.removeEventListener(LOCKER_PREVIEW_EVENT, this.onLocalChange);
    this.wideQuery?.removeEventListener("change", this.onWide);
    this.wideQuery = null;
    if (this.feedbackTimer !== null) clearTimeout(this.feedbackTimer);
  }

  // ---- Events ------------------------------------------------------------

  private onParty = (e: Event) => {
    const next = (e as CustomEvent<PartyView | null>).detail;
    if (next === null) {
      this.menuFor = null;
      this.candidates = [];
    }
    this.view = next;
    // A status-only change keeps the same view object.
    this.requestUpdate();
  };

  private onUserMe = (e: Event) => {
    this.userMe = (e as CustomEvent<UserMeResponse | false>).detail;
  };

  private onLocalChange = () => {
    this.localSeq++;
  };

  private onWide = (e: MediaQueryListEvent) => {
    this.wide = e.matches;
  };

  private onNameEdit = (e: Event) => {
    const t = e.target as Element | null;
    if (t === null || t.closest?.("username-input") === null) return;
    this.localSeq++;
    if (e.type === "change") partyClient.queueProfile();
  };

  private onDocClick = (e: Event) => {
    const t = e.target as Element | null;
    if (
      this.menuFor !== null &&
      !t?.closest?.(".party-member-menu, .party-member-menu-btn")
    ) {
      this.menuFor = null;
    }
  };

  private onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    if (this.menuFor !== null) this.menuFor = null;
  };

  private onInviteResult = (e: Event) => {
    const r = (e as CustomEvent<PartyInviteResultDetail>).detail;
    const name = r.username ?? this.inviteName;
    if (r.ok) {
      this.candidates = [];
      this.inviteName = "";
      this.say(translateText("party.invite_sent", { name }), "ok");
      return;
    }
    switch (r.reason) {
      case "ambiguous":
        this.candidates = r.candidates ?? [];
        this.say(translateText("party.invite_ambiguous", { name }), "warn", 0);
        return;
      case "not_found":
        return this.say(translateText("party.invite_not_found", { name }));
      case "offline":
        return this.say(translateText("party.invite_offline", { name }));
      case "full":
        return this.say(translateText("party.invite_full"));
      case "self":
        return this.say(translateText("party.invite_self"));
      case "already_member":
        return this.say(translateText("party.invite_already", { name }));
      case "rate_limited":
        return this.say(translateText("party.invite_rate_limited"));
      default:
        return this.say(translateText("party.err_generic"));
    }
  };

  private say(text: string, tone: "ok" | "warn" = "warn", ms = 6000): void {
    this.feedback = { text, tone };
    if (this.feedbackTimer !== null) clearTimeout(this.feedbackTimer);
    this.feedbackTimer =
      ms > 0
        ? setTimeout(() => {
            this.feedback = null;
            this.feedbackTimer = null;
          }, ms)
        : null;
  }

  // ---- Actions -----------------------------------------------------------

  private signedIn(): boolean {
    return this.userMe !== false && !!this.userMe.player.publicId;
  }

  private signIn(): void {
    if (gamePortal.isOnGamePortal()) {
      void gamePortal.showAuthPrompt();
      return;
    }
    window.showPage?.("page-account");
  }

  private createParty(): void {
    partyClient.create();
  }

  private sendInvite(e?: Event): void {
    e?.preventDefault();
    const name = this.inviteName.trim();
    if (name === "") {
      this.inviteInput?.focus();
      return;
    }
    this.candidates = [];
    partyClient.invite({ username: name });
  }

  private async copyLink(): Promise<void> {
    const link = partyClient.inviteLink();
    if (link === null) return;
    try {
      await copyToClipboard(link);
      showToast(translateText("party.link_copied"), "green");
    } catch {
      showToast(translateText("common.failed_copy"), "red");
    }
  }

  private emptySlotClick(): void {
    if (!this.signedIn()) return this.signIn();
    if (this.view === null) {
      if (partyStatus() === "idle") this.createParty();
      return;
    }
    this.inviteInput?.focus();
  }

  // ---- Render ------------------------------------------------------------

  /**
   * The squad in stage order: the local player first (always the same keyed
   * node, so the stage never re-creates it), then the other members, then
   * empty invite pads. Signed out it is the local player alone.
   */
  private slots(): Slot[] {
    const v = this.view;
    if (v === null) {
      const out: Slot[] = [{ member: null, local: true, color: 0 }];
      if (this.signedIn()) {
        for (let i = 1; i < PARTY_MAX_SIZE; i++) {
          out.push({ member: null, local: false, color: i });
        }
      }
      return out;
    }
    const out: Slot[] = [];
    v.members.forEach((m, i) => {
      const slot = { member: m, local: m.publicId === v.you, color: i };
      if (slot.local) out.unshift(slot);
      else out.push(slot);
    });
    if (!out.some((s) => s.local)) {
      out.unshift({ member: null, local: true, color: 0 });
    }
    for (let i = v.members.length; out.length < PARTY_MAX_SIZE; i++) {
      out.push({ member: null, local: false, color: i });
    }
    return out;
  }

  render() {
    void this.localSeq;
    const slots = this.slots();
    const signedIn = this.signedIn();
    // Stage columns: your land in column 2, the others in 1, 3 and 4.
    const columns = [2, 1, 3, 4];
    return html`
      ${this.renderStrip(signedIn)}
      ${repeat(
        slots,
        (s, i) => (s.local ? "local" : (s.member?.publicId ?? `empty-${i}`)),
        (s, i) => this.renderSlot(s, columns[i] ?? i + 1),
      )}
      ${
        signedIn
          ? nothing
          : html`<div class="party-slot is-signin" style="grid-column:3 / 5">
              <button class="party-signin-pad" @click=${() => this.signIn()}>
                <span class="party-slot-plus">${ICON_PLUS}</span>
                <span class="party-signin-text"
                  >${translateText("party.sign_in_invite")}</span
                >
              </button>
            </div>`
      }
    `;
  }

  /**
   * The left column of the scene: the party strip (count, invite, controls),
   * then the Friends panel taking the rest of the height.
   */
  private renderStrip(signedIn: boolean): TemplateResult {
    const v = this.view;
    const status = partyStatus();
    const count = v?.size ?? 1;
    return html`<div class="scene-left">
      ${this.renderParty(signedIn, v, status, count)}
      <friends-panel
        class="scene-friends"
        variant=${this.wide ? "rail" : "sheet"}
      ></friends-panel>
    </div>`;
  }

  private renderParty(
    signedIn: boolean,
    v: PartyView | null,
    status: ReturnType<typeof partyStatus>,
    count: number,
  ): TemplateResult {
    return html`<aside
      class="scene-party hud relative isolate text-white ${v ? "in-party" : ""}"
      style="--hud: 34 168 240"
      aria-label=${translateText("party.title")}
    >
      <span class="hud-fill -inset-px" aria-hidden="true"></span>
      <span class="hud-ring -inset-px" aria-hidden="true"></span>
      <span class="hud-brackets" aria-hidden="true"></span>
      <header class="relative flex items-center gap-2 px-3 pt-3">
        <span class="party-title-pip" aria-hidden="true"></span>
        <h2 class="text-sm font-bold uppercase tracking-[0.2em] leading-none">
          ${translateText("party.title")}
        </h2>
        ${
          signedIn
            ? html`<span
                class="hud-mono ml-auto border border-white/10 bg-black/40 px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-sky-200/80"
                >${translateText("party.slot_count", { count })}</span
              >`
            : nothing
        }
      </header>
      ${
        status === "reconnecting"
          ? html`<p
              class="party-reconnecting hud-mono relative px-3 pt-1 text-[10px] text-amber-300/90"
            >
              ${translateText("party.connection_lost")}
            </p>`
          : nothing
      }
      ${this.renderControls(signedIn)}
    </aside>`;
  }

  private renderSlot(s: Slot, column: number): TemplateResult {
    const v = this.view;
    const color = PARTY_SLOT_COLORS[s.color % 4];
    const place = `grid-column:${column};--slot-i:${s.color};--slot-color:${color}`;
    if (s.member === null && !s.local) {
      return html`<div class="party-slot is-empty" style=${place}>
        <button
          class="party-slot-empty"
          @click=${() => this.emptySlotClick()}
          ?disabled=${partyStatus() === "connecting"}
          aria-label=${translateText("party.invite_friends")}
        >
          <party-land .index=${s.color} empty></party-land>
          <span class="party-slot-plus">${ICON_PLUS}</span>
          <span class="party-nameplate is-empty hud-mono"
            >${translateText("party.empty_slot")}</span
          >
        </button>
      </div>`;
    }
    const m = s.member;
    // Your own piece shows what the locker previews (hover / hold), else
    // what you wear; the preview is never sent.
    const skin = s.local
      ? previewOr("skin", equippedSkinId())
      : (m?.skin ?? null);
    const name = m?.username ?? "";
    const leader = m?.leader ?? false;
    const ready = leader || (m?.ready ?? false);
    const offline = m !== null && !m.online;
    const canManage =
      v !== null && v.isLeader && !s.local && m !== null && v.size > 1;
    const tags = html`<div class="party-tags hud-mono">
      ${
        s.local
          ? html`<span class="party-tag is-you"
              >${translateText("party.you")}</span
            >`
          : nothing
      }
      ${
        offline
          ? html`<span class="party-tag is-offline"
              >${translateText("party.offline")}</span
            >`
          : v !== null && v.size > 1 && !leader
            ? html`<span class="party-tag ${ready ? "is-ready" : ""}"
                >${
                  ready
                    ? html`${ICON_CHECK}${translateText("party.ready")}`
                    : translateText("party.not_ready")
                }</span
              >`
            : v !== null && v.size > 1 && leader
              ? html`<span class="party-tag is-leader"
                  >${translateText("party.leader")}</span
                >`
              : nothing
      }
    </div>`;
    // Your own land is your choice on this device (live); the others' come
    // from the party (null: their slot's default).
    const landId = s.local
      ? previewOr("land", readLandChoice())
      : (m?.land ?? null);
    const land = html`<party-land
      .index=${s.color}
      .skin=${skin}
      .land=${landId}
      ?offline=${offline}
      ?local=${s.local}
      ?leader=${leader}
      ?ready=${ready}
      ?interactive=${s.local}
      ?preview=${s.local && previewing() && !previewing("flag")}
    ></party-land>`;
    const crown = s.local ? previewOr("crown", extraEquipped("crown")) : null;
    const crownArt = crown === null ? undefined : catalogExtra("crown", crown);
    const isLeaderShown = leader && v !== null && v.size > 1;
    return html`<div
      class="party-slot is-filled ${s.local ? "is-local" : ""}"
      style=${place}
    >
      <div class="party-slot-figure">
        ${
          isLeaderShown
            ? html`<span
                class="party-crown ${crownArt ? "has-cosmetic" : ""}"
                title=${translateText("party.leader")}
                >${ICON_CROWN}</span
              >`
            : nothing
        }
        ${
          crownArt !== undefined
            ? html`<img
                class="party-cosmetic-crown ${isLeaderShown ? "beside-leader" : ""}"
                src=${assetUrl(crownArt.url)}
                alt=""
                draggable="false"
              />`
            : nothing
        }
        ${land} ${canManage && m !== null ? this.renderMemberMenu(m) : nothing}
      </div>
      ${
        s.local
          ? tags
          : html`<div class="party-nameplate">
                <span class="party-name truncate" title=${name}>${name}</span>
              </div>
              ${tags}
              ${
                m !== null
                  ? html`<add-friend-chip
                      class="party-add-friend"
                      .publicId=${m.publicId}
                      .username=${m.username}
                      ?compact=${!this.wide}
                    ></add-friend-chip>`
                  : nothing
              }`
      }
    </div>`;
  }

  private renderMemberMenu(m: PartyMember): TemplateResult {
    const open = this.menuFor === m.publicId;
    return html`
      <button
        class="party-member-menu-btn"
        aria-haspopup="menu"
        aria-expanded=${open}
        aria-label=${m.username}
        @click=${() => (this.menuFor = open ? null : m.publicId)}
      >
        ${ICON_DOTS}
      </button>
      ${
        open
          ? html`<div class="party-member-menu" role="menu">
              <button
                role="menuitem"
                @click=${() => {
                  this.menuFor = null;
                  partyClient.promote(m.publicId);
                }}
              >
                ${ICON_CROWN}${translateText("party.promote")}
              </button>
              <button
                role="menuitem"
                class="is-danger"
                @click=${() => {
                  this.menuFor = null;
                  partyClient.kick(m.publicId);
                }}
              >
                ${ICON_LEAVE}${translateText("party.kick")}
              </button>
            </div>`
          : nothing
      }
    `;
  }

  private statusLine(): string | null {
    const v = this.view;
    if (v === null || v.size < 2) return null;
    if (!v.isLeader) return translateText("party.leader_picks");
    if (v.members.some((m) => !m.online)) {
      return translateText("party.waiting_online");
    }
    if (v.members.some((m) => !m.leader && !m.ready)) {
      return translateText("party.waiting_ready");
    }
    return null;
  }

  private renderControls(signedIn: boolean): TemplateResult {
    if (!signedIn) {
      return html`<div class="relative flex flex-col gap-2.5 px-3 pb-3 pt-2">
        <p class="text-xs leading-4 text-white/60">
          ${translateText("party.signed_out_hint")}
        </p>
        <button
          class="party-btn party-btn-primary w-full"
          @click=${() => this.signIn()}
        >
          ${translateText("party.sign_in_required")}
        </button>
      </div>`;
    }
    const v = this.view;
    const status = partyStatus();
    if (v === null) {
      return html`<div class="relative flex flex-col gap-2.5 px-3 pb-3 pt-2">
        <p class="text-xs leading-4 text-white/60">
          ${translateText("party.solo_hint")}
        </p>
        <button
          class="party-btn party-btn-primary w-full"
          ?disabled=${status !== "idle"}
          @click=${() => this.createParty()}
        >
          ${
            status === "idle"
              ? html`${ICON_PLUS}${translateText("party.invite_friends")}`
              : html`<span class="party-spinner" aria-hidden="true"></span
                  >${translateText("party.invite_friends")}`
          }
        </button>
      </div>`;
    }
    const self = v.members.find((m) => m.publicId === v.you);
    const line = this.statusLine();
    const full = v.size >= PARTY_MAX_SIZE;
    return html`<div class="relative flex flex-col gap-2 px-3 pb-3 pt-2">
      ${
        full
          ? nothing
          : html`<form
              class="party-invite flex min-w-0"
              @submit=${(e: Event) => this.sendInvite(e)}
            >
              <input
                id="party-invite-input"
                class="party-input min-w-0 flex-1"
                type="text"
                maxlength="40"
                autocomplete="off"
                spellcheck="false"
                placeholder=${translateText("party.invite_placeholder")}
                aria-label=${translateText("party.invite_placeholder")}
                .value=${this.inviteName}
                @input=${(e: Event) =>
                  (this.inviteName = (e.target as HTMLInputElement).value)}
              />
              <button
                type="submit"
                class="party-btn party-btn-primary shrink-0"
              >
                ${translateText("party.invite_button")}
              </button>
            </form>`
      }
      ${
        this.candidates.length > 0
          ? html`<div class="party-candidates flex flex-wrap gap-1.5">
              ${this.candidates.map(
                (c) =>
                  html`<button
                    class="party-chip"
                    @click=${() => {
                      this.candidates = [];
                      partyClient.invite({ publicId: c.publicId });
                    }}
                  >
                    ${c.username}
                    <span class="hud-mono text-[9px] text-white/40"
                      >#${c.publicId.slice(0, 6)}</span
                    >
                  </button>`,
              )}
            </div>`
          : nothing
      }
      ${
        this.feedback !== null
          ? html`<p
              class="party-feedback ${this.feedback.tone === "ok" ? "is-ok" : ""}"
              role="status"
            >
              ${this.feedback.text}
            </p>`
          : nothing
      }
      ${
        !v.isLeader && self !== undefined
          ? html`<button
              class="party-btn ${self.ready ? "party-btn-ready" : "party-btn-go"} w-full"
              @click=${() => partyClient.setReady(!self.ready)}
            >
              ${
                self.ready
                  ? html`${ICON_CHECK}${translateText("party.set_unready")}`
                  : translateText("party.set_ready")
              }
            </button>`
          : nothing
      }
      ${
        line !== null
          ? html`<p class="party-status hud-mono" role="status">
              <span class="party-status-dot" aria-hidden="true"></span>${line}
            </p>`
          : nothing
      }
      <div class="flex items-center gap-1.5">
        <button
          class="no-game-portal party-icon-btn flex-1 justify-center"
          title=${translateText("party.copy_link")}
          @click=${() => void this.copyLink()}
        >
          ${ICON_LINK}<span class="truncate"
            >${translateText("party.copy_link")}</span
          >
        </button>
        <button
          class="party-icon-btn party-icon-btn-danger"
          title=${translateText("party.leave")}
          aria-label=${translateText("party.leave")}
          @click=${() => partyClient.leave()}
        >
          ${ICON_LEAVE}
        </button>
      </div>
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "party-panel": PartyPanel;
  }
}
