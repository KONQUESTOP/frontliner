import type {
  FriendEvent,
  FriendRequestView,
} from "@openfront/shared/friends/FriendsSchemas";
import { html, LitElement, nothing, type TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import {
  FRIENDS_CHANGED_EVENT,
  INBOX_FRIEND_EVENT,
  type PartyInviteDetail,
} from "../friends/FriendsContract";
import { friendsStore } from "../friends/FriendsStore";
import { translateText } from "../Utils";
import { inboxClient, PARTY_INVITE_EVENT } from "./InboxClient";
import { partyClient } from "./PartyClient";

// <notification-cards>: the cards that pop in top centre, under the nav, for
// what the inbox pushes (InboxClient.ts):
//   party invite     "Ana invited you to their party" (or "… while you were
//                    in a game" when the inbox held it) with Join / Decline;
//                    gone 60 s after it is SHOWN;
//   friend request   "Ana wants to be your friend" with Accept / Decline;
//                    folds away after 30 s (the bell still lists it);
//   friend accepted  "Ana accepted your friend request", 6 s, info only.
// While a game is running (body.in-game) nothing shows: cards queue and come
// up when the player is back on the menu, newest first, three at most.
// Styles: styles/home/friends.css (.notif-*).

const INVITE_TTL_MS = 60_000;
const REQUEST_TTL_MS = 30_000;
const ACCEPTED_TTL_MS = 6_000;
const MAX_SHOWN = 3;
/** Cards waiting for the end of a game; older ones drop first. */
const MAX_QUEUED = 8;

type CardBody =
  | { kind: "invite"; invite: PartyInviteDetail }
  | { kind: "request"; from: FriendRequestView }
  | { kind: "accepted"; name: string; publicId: string };

interface Card {
  key: number;
  body: CardBody;
  /** Set when the card is shown; the timer starts then. */
  expiresAt: number;
  ttl: number;
  busy?: boolean;
}

function ttlOf(body: CardBody): number {
  switch (body.kind) {
    case "invite":
      return INVITE_TTL_MS;
    case "request":
      return REQUEST_TTL_MS;
    case "accepted":
      return ACCEPTED_TTL_MS;
  }
}

/** Cards about the same thing replace each other (newest wins). */
function sameSubject(a: CardBody, b: CardBody): boolean {
  if (a.kind === "invite" && b.kind === "invite") {
    return (
      a.invite.partyId === b.invite.partyId ||
      a.invite.fromPublicId === b.invite.fromPublicId
    );
  }
  const idOf = (c: CardBody) =>
    c.kind === "invite"
      ? null
      : c.kind === "request"
        ? c.from.publicId
        : c.publicId;
  return a.kind !== "invite" && b.kind !== "invite" && idOf(a) === idOf(b);
}

function inGame(): boolean {
  return document.body.classList.contains("in-game");
}

function initial(name: string): string {
  return (name.trim()[0] ?? "?").toUpperCase();
}

@customElement("notification-cards")
export class NotificationCards extends LitElement {
  @state() private shown: Card[] = [];
  private queued: CardBody[] = [];
  private seq = 0;
  private timers = new Map<number, ReturnType<typeof setTimeout>>();
  private observer: MutationObserver | null = null;
  private wasInGame = false;

  createRenderRoot() {
    return this;
  }

  connectedCallback(): void {
    super.connectedCallback();
    friendsStore.start();
    document.addEventListener(PARTY_INVITE_EVENT, this.onInvite);
    document.addEventListener(INBOX_FRIEND_EVENT, this.onFriend);
    document.addEventListener(FRIENDS_CHANGED_EVENT, this.onFriendsChanged);
    this.wasInGame = inGame();
    this.observer = new MutationObserver(this.onBodyClass);
    this.observer.observe(document.body, {
      attributes: true,
      attributeFilter: ["class"],
    });
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener(PARTY_INVITE_EVENT, this.onInvite);
    document.removeEventListener(INBOX_FRIEND_EVENT, this.onFriend);
    document.removeEventListener(FRIENDS_CHANGED_EVENT, this.onFriendsChanged);
    this.observer?.disconnect();
    this.observer = null;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }

  private onBodyClass = (): void => {
    const now = inGame();
    if (now === this.wasInGame) return;
    this.wasInGame = now;
    if (now) {
      // A game started: what is up goes back in the queue (it was not acted on).
      for (const c of this.shown) {
        this.clearTimer(c.key);
        if (c.body.kind !== "accepted") this.queued.push(c.body);
      }
      this.shown = [];
      return;
    }
    const waiting = this.queued;
    this.queued = [];
    for (const body of waiting) this.add(body);
  };

  /** Friends' names may arrive after a card (the overview loads after). */
  private onFriendsChanged = (): void => {
    if (this.shown.length > 0) this.requestUpdate();
  };

  private onInvite = (e: Event): void => {
    const invite = (e as CustomEvent<PartyInviteDetail>).detail;
    if (invite.partyId === partyClient.currentId()) return;
    this.add({ kind: "invite", invite });
  };

  private onFriend = (e: Event): void => {
    const ev = (e as CustomEvent<FriendEvent>).detail;
    switch (ev.kind) {
      case "request":
        this.add({ kind: "request", from: ev.from });
        return;
      case "accepted":
        this.drop(
          (b) => b.kind === "request" && b.from.publicId === ev.friend.publicId,
        );
        this.add({
          kind: "accepted",
          name: ev.friend.username,
          publicId: ev.friend.publicId,
        });
        return;
      case "request_removed":
        this.drop(
          (b) => b.kind === "request" && b.from.publicId === ev.publicId,
        );
        return;
      case "removed":
        return;
    }
  };

  private drop(match: (b: CardBody) => boolean): void {
    this.queued = this.queued.filter((b) => !match(b));
    const gone = this.shown.filter((c) => match(c.body));
    for (const c of gone) this.dismiss(c.key);
  }

  private add(body: CardBody): void {
    if (inGame()) {
      this.queued = [
        ...this.queued.filter((b) => !sameSubject(b, body)),
        body,
      ].slice(-MAX_QUEUED);
      return;
    }
    if (
      body.kind === "invite" &&
      body.invite.partyId === partyClient.currentId()
    ) {
      return;
    }
    const key = ++this.seq;
    const ttl = ttlOf(body);
    const kept = this.shown.filter((c) => {
      if (!sameSubject(c.body, body)) return true;
      this.clearTimer(c.key);
      return false;
    });
    // Newest on top.
    const next: Card[] = [
      { key, body, ttl, expiresAt: Date.now() + ttl },
      ...kept,
    ];
    while (next.length > MAX_SHOWN) {
      const old = next.pop();
      if (old) this.clearTimer(old.key);
    }
    this.shown = next;
    this.timers.set(
      key,
      setTimeout(() => this.dismiss(key), ttl),
    );
  }

  private clearTimer(key: number): void {
    const t = this.timers.get(key);
    if (t !== undefined) clearTimeout(t);
    this.timers.delete(key);
  }

  private dismiss(key: number): void {
    this.clearTimer(key);
    this.shown = this.shown.filter((c) => c.key !== key);
  }

  private setBusy(key: number, busy: boolean): void {
    this.shown = this.shown.map((c) => (c.key === key ? { ...c, busy } : c));
  }

  private async join(c: Card, invite: PartyInviteDetail): Promise<void> {
    this.dismiss(c.key);
    await partyClient.join(invite.partyId);
  }

  private async acceptFriend(c: Card, from: FriendRequestView): Promise<void> {
    this.setBusy(c.key, true);
    const ok = await friendsStore.accept(from.publicId);
    if (ok) this.dismiss(c.key);
    else this.setBusy(c.key, false);
  }

  private async declineFriend(c: Card, from: FriendRequestView): Promise<void> {
    this.setBusy(c.key, true);
    await friendsStore.decline(from.publicId);
    this.dismiss(c.key);
  }

  render() {
    if (this.shown.length === 0) return nothing;
    return html`
      <div
        class="notif-stack"
        role="region"
        aria-live="polite"
        aria-label=${translateText("notifications.title")}
      >
        ${repeat(
          this.shown,
          (c) => c.key,
          (c) => this.card(c),
        )}
      </div>
    `;
  }

  private card(c: Card): TemplateResult {
    const b = c.body;
    let tone: string;
    let label: string;
    let name: string;
    let text: string;
    let actions: TemplateResult | typeof nothing = nothing;
    switch (b.kind) {
      case "invite":
        tone = b.invite.held !== undefined ? "invite is-held" : "invite";
        // A friend shows under the name the Friends panel uses.
        name =
          friendsStore
            .snapshot()
            .friends.find((f) => f.publicId === b.invite.fromPublicId)
            ?.username ?? b.invite.fromName;
        label = translateText("party.invited_you_title");
        text = translateText(
          b.invite.held !== undefined
            ? "party.invited_you_held"
            : "party.invited_you",
          { name },
        );
        actions = html`
          <button
            class="notif-btn notif-btn-primary"
            @click=${() => void this.join(c, b.invite)}
          >
            ${translateText("notifications.join_party")}
          </button>
          <button class="notif-btn" @click=${() => this.dismiss(c.key)}>
            ${translateText("notifications.decline")}
          </button>
        `;
        break;
      case "request":
        tone = "request";
        name = b.from.username;
        label = translateText("friends.request_title");
        text = translateText("friends.request_from", { name });
        actions = html`
          <button
            class="notif-btn notif-btn-primary"
            ?disabled=${c.busy}
            @click=${() => void this.acceptFriend(c, b.from)}
          >
            ${translateText("notifications.accept")}
          </button>
          <button
            class="notif-btn"
            ?disabled=${c.busy}
            @click=${() => void this.declineFriend(c, b.from)}
          >
            ${translateText("notifications.decline")}
          </button>
        `;
        break;
      case "accepted":
        tone = "accepted";
        name = b.name;
        label = translateText("friends.panel_title");
        text = translateText("friends.accepted_you", { name });
        break;
    }
    const actionable = b.kind !== "accepted";
    const left = Math.max(0, c.expiresAt - Date.now());
    return html`
      <div
        class="notif-card is-${tone}"
        role=${actionable ? "alertdialog" : "status"}
        aria-label=${text}
      >
        <div class="notif-main">
          <span class="notif-avatar" aria-hidden="true">${initial(name)}</span>
          <div class="notif-copy">
            <div class="notif-label">${label}</div>
            <div class="notif-text">${text}</div>
          </div>
          <button
            class="notif-close"
            aria-label=${translateText("notifications.dismiss")}
            @click=${() => this.dismiss(c.key)}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path
                d="M4 4l8 8M12 4l-8 8"
                stroke="currentColor"
                stroke-width="1.6"
                stroke-linecap="round"
                fill="none"
              />
            </svg>
          </button>
        </div>
        ${actionable ? html`<div class="notif-actions">${actions}</div>` : nothing}
        <span
          class="notif-timer"
          aria-hidden="true"
          style="animation-duration: ${left}ms"
        ></span>
      </div>
    `;
  }
}

/** Puts the one notification host on the page (idempotent). */
export function mountPartyInviteToast(): void {
  if (typeof document === "undefined") return;
  inboxClient.start();
  friendsStore.start();
  if (document.querySelector("notification-cards") !== null) return;
  document.body.appendChild(document.createElement("notification-cards"));
}

declare global {
  interface HTMLElementTagNameMap {
    "notification-cards": NotificationCards;
  }
}
