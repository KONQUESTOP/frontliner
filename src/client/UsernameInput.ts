import { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { sanitizeClanTag } from "@openfront/shared/SharedUtil";
import { html, LitElement } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { unsafeSVG } from "lit/directives/unsafe-svg.js";
import diceIcon from "../../resources/images/DiceIcon.svg?raw";
import { translateText } from "../client/Utils";
import { getUserMe, invalidateUserMe } from "./Api";
import { checkClanTagOwnership } from "./ClanApi";
import { isClanTestMode } from "./clans/test/ClanTestMode";
import { testMyClanState } from "./clans/test/TestClanApi";
import {
  TEST_CLANS_CHANGED_EVENT,
  testClanStore,
} from "./clans/test/TestClanStore";
import { gamePortal } from "./GamePortal";
import {
  clampUsername,
  genAnonUsername,
  generateRandomPlayerName,
  looksGenerated,
  resolvePlayerName,
  type ResolvedPlayerName,
} from "./PlayerName";
import { steamSDK } from "./SteamSDK";
import { UserSettings } from "./UserSettings";
import {
  MAX_CLAN_TAG_LENGTH,
  MAX_USERNAME_LENGTH,
  MIN_CLAN_TAG_LENGTH,
  MIN_USERNAME_LENGTH,
  validateClanTag,
  validateUsername,
} from "./validations/username";

interface LangSelectorLike {
  currentLang?: string;
  translations?: Record<string, string>;
  defaultTranslations?: Record<string, string>;
}

const usernameKey: string = "username";
const clanTagKey: string = "clanTag";
// "The stored username is one we generated, not one the player chose." Written
// alongside the name itself; see usernameIsGenerated.
const usernameIsGeneratedKey: string = "usernameIsGenerated";

// Announced by the clan modal, which invalidates /users/@me but dispatches no
// fresh userMeResponse.
const CLAN_REMOVED_EVENTS = ["clan-left", "clan-disbanded"];
const CLAN_MEMBERSHIP_EVENTS = ["clan-joined", ...CLAN_REMOVED_EVENTS];

const NAME_BOX =
  "min-w-0 flex-1 h-full max-h-[44px] rounded-lg bg-transparent px-2 sm:px-3";
const NAME_TEXT =
  "text-xl/[normal] sm:text-2xl/[normal] sm:compact:text-xl/[normal] font-medium tracking-wider " +
  "[text-shadow:0_1px_2px_rgba(0,0,0,0.9)]";

@customElement("username-input")
export class UsernameInput extends LitElement {
  @state() private baseUsername: string = "";
  @state() private clanTag: string = "";
  private userMe: UserMeResponse | false | null = null;
  // The raw Steam persona, once it lands. Kept alongside the free-form name so
  // resolution sees the same inputs the seed did (see resolvedName).
  private persona: string | null = null;
  // Minted once so re-resolving is stable: the player must never watch their
  // placeholder name change under them.
  private readonly generatedName: string = genAnonUsername();
  // Whether the name in baseUsername is one we generated rather than one the
  // player chose. Persisted, because one localStorage string cannot tell the
  // two apart and the reseed rule turns entirely on the difference.
  private usernameIsGenerated: boolean = false;
  // Clans aren't supported on portals — hide the tag input and never submit one.
  private readonly onGamePortal = gamePortal.isOnGamePortal();
  // Whether the name is kept across page loads. Not on Poki or CrazyGames, so
  // a logout (a reload) there drops the account name. VIVERSE keeps it like
  // the web, so a name the player typed survives the next session; there the
  // account name only replaces a name we put in (see applyPortalUsername).
  private readonly keepsName =
    !this.onGamePortal || gamePortal.name() === "viverse";
  // Steam identity is fixed for the session (no login/logout events like
  // the portals), so it's only used to seed the name once in connectedCallback.
  private readonly onSteam = steamSDK.isOnSteam();

  @property({ type: String }) validationError: string = "";
  // Ownership-check feedback (i18n key) shown inline beneath the tag input. Only
  // "not a member" gates the buttons (see emitValidity); the rest is advisory.
  @state() private clanTagOwnershipError: string = "";
  @state() private clanCheckPending: boolean = false;
  @state() private clanMenuOpen: boolean = false;
  // What the picker's free-text field shows. Separate from clanTag so it can
  // stay empty while a listed clan is selected (see toggleClanMenu).
  @state() private clanDraft: string = "";
  private _isValid: boolean = true;
  private _lastValidatedLang: string | null = null;

  // Latest in-flight ownership check. `clanCheckGen` discards stale results so
  // only the most recent keystroke updates the UI / resolves the submit value.
  private clanCheckGen = 0;
  private clanCheck: Promise<string | null> = Promise.resolve(null);

  // Same guard for the profile: an uncached picker refresh and a clan-event
  // refresh can overlap, and the older one settling last would reinstate the
  // membership the newer one just corrected.
  private userMeGen = 0;

  // Resolves once the one-shot Steam name-seed (or, where a portal's name is
  // kept, the account name lookup) has settled, and immediately for everyone
  // else. The join flow awaits this before reading getUsername() so a fast
  // join can't start the game under the generated anon name before the Steam
  // persona lands, or under an earlier VIVERSE account's name before this
  // one's arrives. Always resolves — never rejects — so a failed or slow
  // lookup falls back to the name in hand instead of blocking.
  private seedReady: Promise<void> = Promise.resolve();

  // Remove static styles since we're using Tailwind

  createRenderRoot() {
    // Disable shadow DOM to allow Tailwind classes to work
    return this;
  }

  constructor() {
    super();
    // Account state for the clan picker. Same document-level pattern as
    // AccountModal; Main dispatches this after auth resolves and on portal
    // sign-in.
    document.addEventListener("userMeResponse", (event: Event) => {
      this.userMe = (event as CustomEvent).detail as UserMeResponse | false;
      this.requestUpdate();
    });
  }

  // The clans this player belongs to, for the tag picker. Empty when signed
  // out or when an older API omits the field.
  private myClans(): { tag: string; name: string }[] {
    // Dev builds: the active test player's test clan (see clans/test).
    if (isClanTestMode()) return testMyClanState().clans;
    if (this.userMe === null || this.userMe === false) return [];
    return this.userMe.player.clans ?? [];
  }

  // Without this the picker keeps listing whatever clans the player had at
  // page load.
  private handleClanMembershipChange = (e: Event) => {
    const tag = (e as CustomEvent<{ tag?: string }>).detail?.tag;
    // Same as a server-side rejection (see Matchmaking). Disbanding counts.
    if (CLAN_REMOVED_EVENTS.includes(e.type) && tag) this.clearClanTag(tag);
    // The clan flows invalidate the cache before announcing.
    this.refreshMembership();
  };

  // Test clans changed (joined, kicked, another test player picked…). A tag
  // of a test clan the active test player isn't in is dropped, the way a
  // server-side rejection drops it, so switching player never leaves Play
  // blocked on someone else's tag.
  private handleTestClansChanged = () => {
    const tag = this.clanTag;
    if (
      tag &&
      testClanStore().clan(tag) &&
      !this.myClans().some((c) => c.tag.toUpperCase() === tag.toUpperCase())
    ) {
      this.clearClanTag(tag);
      return;
    }
    if (tag) this.startClanCheck();
    this.requestUpdate();
  };

  private refreshMembership(opts: { fresh?: boolean } = {}) {
    void this.refreshUserMe(opts).then((refreshed) => {
      // Only worth re-running against membership we actually have. The check
      // reads getUserMe itself, so after an inconclusive refresh it sees the
      // cached false, takes the player for a member of nothing, and reports
      // their own clan as "not a member" — disabling play until some later
      // invalidation happens to succeed.
      //
      // Re-run when it is conclusive: the "not a member" error links into the
      // clan modal, so joining is the usual way out of it, and both the error
      // and clanCheck stick until the check runs again.
      if (refreshed && this.clanTag) this.startClanCheck();
    });
  }

  private refreshUserMe(opts: { fresh?: boolean } = {}): Promise<boolean> {
    // Membership also changes server-side (kicked, or a request approved)
    // without invalidating this tab's cache, so a plain refresh would re-read
    // the page-load snapshot.
    if (opts.fresh) invalidateUserMe();
    const gen = ++this.userMeGen;
    return getUserMe().then((me) => {
      // Superseded: a newer refresh is in flight and will do this itself.
      if (gen !== this.userMeGen) return false;
      // `false` here is a transient failure — a network error or non-200,
      // cached either way — so keep the snapshot. An expired session is not
      // this: clearing the session announces itself (see Auth).
      if (me === false) return false;
      this.userMe = me;
      this.requestUpdate();
      return true;
    });
  }

  private toggleClanMenu = () => {
    this.clanMenuOpen = !this.clanMenuOpen;
    if (this.clanMenuOpen) {
      this.refreshMembership({ fresh: true });
      // Tracked separately from clanTag so typing a tag that matches a listed
      // clan doesn't blank the field mid-keystroke.
      const active = this.clanTag.toUpperCase();
      this.clanDraft = this.myClans().some(
        (c) => c.tag.toUpperCase() === active,
      )
        ? ""
        : this.clanTag;
    }
  };

  // Bound for the element's lifetime rather than with the menu, so no stray
  // listener can outlive it.
  private handleDocumentPointerDown = (e: Event) => {
    if (!this.clanMenuOpen) return;
    if (e.composedPath().includes(this)) return;
    this.clanMenuOpen = false;
  };

  private handleClanMenuKeydown(e: KeyboardEvent) {
    if (e.key !== "Escape") return;
    this.clanMenuOpen = false;
    this.querySelector<HTMLElement>("#clan-tag-button")?.focus();
  }

  // API tags are already valid, so no sanitising — but the ownership check
  // still runs, keeping getClanCheck() authoritative.
  private selectClan(tag: string | null) {
    this.clanTag = tag ?? "";
    this.clanDraft = "";
    this.clanMenuOpen = false;
    this.validateAndStore();
    this.startClanCheck();
  }

  // "Browse clans" has to name the tab explicitly: showPage alone opens the
  // modal on its default my-clans tab, which is not what the label promises.
  private openClanBrowser = () => {
    this.clanMenuOpen = false;
    window.showPage?.("page-clan");
    void customElements.whenDefined("clan-modal").then(() => {
      document
        .querySelector<HTMLElement & { open: (args: { tab: string }) => void }>(
          "clan-modal",
        )
        ?.open({ tab: "browse" });
    });
  };

  /**
   * The name this player will play under, and where it came from. The single
   * seam join paths read — they take the whole result rather than asking the
   * component two separate questions and risking them disagreeing.
   */
  public resolvedName(): ResolvedPlayerName {
    return resolvePlayerName({
      storedName: this.baseUsername,
      persona: this.persona,
      generatedName: this.generatedName,
    });
  }

  public getUsername(): string {
    return this.resolvedName().name;
  }

  public getClanTag(): string | null {
    return this.clanTag.length >= MIN_CLAN_TAG_LENGTH &&
      this.clanTag.length <= MAX_CLAN_TAG_LENGTH &&
      validateClanTag(this.clanTag).isValid
      ? this.clanTag
      : null;
  }

  public clearClanTag(expectedTag?: string): void {
    if (
      expectedTag !== undefined &&
      this.clanTag.toUpperCase() !== expectedTag.toUpperCase()
    ) {
      return;
    }
    this.clanTag = "";
    this.clanDraft = "";
    this.clanTagOwnershipError = "";
    this.validateAndStore();
    this.startClanCheck();
    this.requestUpdate();
  }

  // Resolves to the clan tag to actually submit (null when it should be
  // dropped). The join flow awaits this so the ownership check — kicked off on
  // input — can run in parallel with the WebSocket handshake.
  public getClanCheck(): Promise<string | null> {
    return this.clanCheck;
  }

  // Resolves once the one-shot Steam name-seed has settled (immediately for
  // non-Steam players, or once nothing was left to seed). The join flow awaits
  // this before reading getUsername() so a fast join reads the Steam persona
  // rather than the interim generated anon name. Never blocks: the underlying
  // chain always resolves, even when getUser() fails or the persona is invalid.
  public whenSeeded(): Promise<void> {
    return this.seedReady;
  }

  private startClanCheck() {
    const gen = ++this.clanCheckGen;
    const tag = this.clanTag;
    this.clanTagOwnershipError = "";
    this.emitValidity();
    if (tag.length === 0 || !validateClanTag(tag).isValid) {
      this.clanCheckPending = false;
      this.clanCheck = Promise.resolve(null);
      return;
    }
    // Membership already in hand answers this. checkClanTagOwnership would
    // otherwise re-read getUserMe, which after a failed refresh holds a cached
    // false — it would take the player for a member of nothing and reject the
    // very clan they just picked from their own list. The server re-checks the
    // tag at join either way (see Matchmaking).
    if (this.myClans().some((c) => c.tag.toUpperCase() === tag.toUpperCase())) {
      this.clanCheckPending = false;
      this.clanCheck = Promise.resolve(tag);
      return;
    }
    this.clanCheckPending = true;
    this.clanCheck = checkClanTagOwnership(tag).then((res) => {
      if (gen === this.clanCheckGen) {
        this.clanTagOwnershipError = res.error ?? "";
        this.clanCheckPending = false;
        this.emitValidity();
      }
      return res.tag;
    });
  }

  connectedCallback() {
    super.connectedCallback();
    document.addEventListener("pointerdown", this.handleDocumentPointerDown, {
      capture: true,
    });
    for (const type of CLAN_MEMBERSHIP_EVENTS) {
      document.addEventListener(type, this.handleClanMembershipChange);
    }
    // Only ever fired in dev builds (test clans).
    document.addEventListener(
      TEST_CLANS_CHANGED_EVENT,
      this.handleTestClansChanged,
    );
    // userMeResponse is dispatched once and can fire before this connects.
    // Cached, so this re-reads that response rather than refetching.
    void getUserMe().then((me) => {
      if (this.userMe !== null) return;
      this.userMe = me;
      this.requestUpdate();
    });
    // Captured before loadStoredUsername(), which — when nothing is stored —
    // fills in a fresh anon username AND persists it immediately. Checking
    // localStorage afterwards would therefore never see it as empty.
    //
    // Reseedable, not one-shot: the old gate was "nothing stored at all", so a
    // single launch before the persona landed (or before this fix, when a
    // decorated persona was rejected outright) left a generated Anon… name in
    // localStorage that nothing would ever replace. A name we generated is
    // ours to overwrite; a name the player typed never is.
    const reseedable = this.onSteam && this.storedNameIsGenerated();
    this.loadStoredUsername();
    // On Poki and CrazyGames the account username is applied here but never
    // persisted (see keepsName), so logging out — which reloads the whole page
    // — falls back to a fresh guest username instead of keeping the account
    // name. addAuthListener only fires on login; portals refresh the page on
    // logout, so there is no logout event to handle.
    const nameBeforePortalRequest = this.baseUsername;
    const portalSeed = gamePortal
      .getUsername()
      .then((username) => {
        // Even restoring the original text is a player choice.
        if (
          this.baseUsername === nameBeforePortalRequest &&
          this.usernameIsGenerated
        ) {
          this.applyPortalUsername(username);
        }
      })
      .catch(() => {
        // Swallow: keep the name in hand so the player can always play.
      });
    if (this.onGamePortal && this.keepsName) this.seedReady = portalSeed;
    void gamePortal.addAuthListener((user) => {
      if (user) this.applyPortalUsername(user.username);
    });
    // Seed the in-game name from the Steam persona whenever the name in hand
    // is one we generated. Unlike the portals, Steam persists normally (see
    // validateAndStore's onGamePortal guard), and there's no logout event to
    // handle since the Steam identity is fixed for the session.
    if (reseedable) {
      // The anon name loadStoredUsername() just generated. Only overwrite it if
      // the player hasn't typed their own name while getUser() was in flight,
      // so a late Steam result never clobbers a name they entered.
      const generated = this.baseUsername;
      // Store the seeding promise so the join path can await it (see
      // whenSeeded). The chain never rejects — on any failure we keep the
      // generated name — so awaiting it can only delay, never block, a join.
      this.seedReady = steamSDK
        .getUser()
        .then((user) => {
          // Both halves matter. The text check catches the player typing
          // while getUser() was in flight; the ownership flag catches them
          // typing and then restoring the same text, which leaves the name
          // looking untouched but makes it theirs (see handleUsernameChange).
          if (this.baseUsername !== generated) return;
          if (!this.usernameIsGenerated) return;
          this.persona = user?.name ?? null;
          // storedName is deliberately null: whatever is stored is a name we
          // generated, which this is entitled to replace. So this is branch 3
          // then 4 — the sanitised persona, or the same generated name back
          // when none of it survives. Either way the player can start a game.
          const seeded = resolvePlayerName({
            storedName: null,
            persona: this.persona,
            generatedName: generated,
          });
          this.baseUsername = seeded.name;
          // Still ours if nothing of the persona survived, so a later launch
          // (or a renamed Steam account) gets another go at it.
          this.usernameIsGenerated = seeded.source === "generated";
          this.validateAndStore();
        })
        .catch(() => {
          // Swallow: keep the generated name so the player can always play.
        });
    }
  }

  disconnectedCallback() {
    document.removeEventListener(
      "pointerdown",
      this.handleDocumentPointerDown,
      {
        capture: true,
      },
    );
    for (const type of CLAN_MEMBERSHIP_EVENTS) {
      document.removeEventListener(type, this.handleClanMembershipChange);
    }
    document.removeEventListener(
      TEST_CLANS_CHANGED_EVENT,
      this.handleTestClansChanged,
    );
    this.clanMenuOpen = false;
    super.disconnectedCallback();
  }

  protected updated(): void {
    // Re-validate when translations become available or language changes,
    // since initial validation may run before translations are loaded.
    if (this.validationError) {
      const langSelector = document.querySelector<LangSelectorLike & Element>(
        "lang-selector",
      );
      const lang = langSelector?.currentLang;
      const hasTranslations =
        langSelector?.translations ?? langSelector?.defaultTranslations;
      if (hasTranslations && lang && lang !== this._lastValidatedLang) {
        this._lastValidatedLang = lang;
        this.validateAndStore();
      }
    }
  }

  // Where the name is kept (VIVERSE), the account name stands in for a name we
  // generated but never for one the player typed, and stays ours to replace,
  // so another account signing in on this browser gets its own name. Without
  // an account name (signed out, or the wrapper didn't answer), an earlier
  // account's name goes back to a guest name rather than passing to whoever
  // plays next.
  private applyPortalUsername(username: string | null) {
    if (this.keepsName && !this.usernameIsGenerated) return;
    if (username) {
      this.baseUsername = clampUsername(username);
    } else if (
      this.onGamePortal &&
      this.keepsName &&
      !looksGenerated(this.baseUsername)
    ) {
      this.baseUsername = this.generatedName;
    } else {
      return;
    }
    this.usernameIsGenerated = this.keepsName;
    this.validateAndStore();
  }

  private loadStoredUsername() {
    // Where the username isn't kept (see keepsName), ignore any stored value
    // and start from a fresh guest name; the account name (if signed in) is
    // applied afterwards in connectedCallback.
    const storedUsername = this.keepsName
      ? localStorage.getItem(usernameKey)
      : null;
    // Clans aren't supported on portals, so only the web restores a tag.
    const restoresClan = storedUsername !== null && !this.onGamePortal;
    if (restoresClan) {
      this.clanTag = localStorage.getItem(clanTagKey) ?? "";
    }
    // No persona yet — it arrives asynchronously and reseeds in
    // connectedCallback, so this settles on the stored or generated name.
    const resolved = resolvePlayerName({
      storedName: storedUsername,
      persona: null,
      generatedName: this.generatedName,
    });
    this.baseUsername = resolved.name;
    this.usernameIsGenerated = storedUsername
      ? this.storedNameIsGenerated()
      : resolved.source === "generated";
    this.validateAndStore();
    if (!restoresClan) return;
    // Test clans live in memory and reseed on load, so a saved tag of a
    // seeded test clan the player isn't in any more is dropped, not blocking.
    if (isClanTestMode()) this.handleTestClansChanged();
    else this.startClanCheck();
  }

  // Whether the name already in localStorage is one we generated.
  //
  // Installs that predate the flag have no key to read, so fall back to the
  // name's shape: genAnonUsername produces "Anon" + a word from a fixed bank,
  // which is recognisable. That is what un-poisons a Steam install whose one
  // and only seed attempt happened before this fix — without it, everyone who
  // has already launched the game keeps their guest name forever.
  private storedNameIsGenerated(): boolean {
    const stored = localStorage.getItem(usernameKey);
    if (!stored) return true;
    const flag = localStorage.getItem(usernameIsGeneratedKey);
    return flag === null ? looksGenerated(stored) : flag === "true";
  }

  render() {
    return html`
      <!-- The name field takes whatever the tag picker and trailing button
           leave, so the row always fills the strip. -->
      <div class="flex items-center w-full h-full gap-1.5 sm:gap-2">
        ${this.renderClanControl()} ${this.renderNameControl()}
      </div>
      ${
        this.validationError || this.clanTagOwnershipError
          ? html`<div
              class="absolute top-full left-0 z-50 w-full sm:w-auto sm:max-w-[calc((100%-1rem)*2/3)] lg:group-has-[.streaming-live]/strip:max-w-full mt-1 flex flex-col gap-1 items-start"
            >
              ${
                this.validationError
                  ? html`<div
                      id="username-validation-error"
                      class="w-full sm:w-auto px-3 py-2 text-sm font-medium border border-red-500/50 rounded-lg bg-red-900/90 text-red-200 backdrop-blur-md shadow-lg"
                    >
                      ${this.validationError}
                    </div>`
                  : this.clanTagOwnershipError
                    ? this.renderClanTagOwnershipError()
                    : null
              }
            </div>`
          : null
      }
    `;
  }

  // Members pick from their own clans rather than guessing a tag and waiting
  // to be rejected; the free-text field covers everyone else.
  private renderClanControl() {
    const tag = this.clanTag;
    const invalid = this.clanTagOwnershipError !== "";
    return html`
      <!-- Escape is bound here, not on the menu: the trigger keeps focus and
           is the menu's sibling, so a menu-level handler never sees it. -->
      <div
        class="no-game-portal relative shrink-0 h-full max-h-[44px]"
        @keydown=${this.handleClanMenuKeydown}
      >
        <button
          type="button"
          id="clan-tag-button"
          class="flex h-full w-[7.25rem] items-center justify-between gap-0.5 rounded-lg bg-transparent px-1.5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-malibu-blue/60 ${
            invalid
              ? "ring-2 ring-red-400/70"
              : this.clanMenuOpen
                ? "bg-white/10"
                : "hover:bg-white/5"
          }"
          aria-haspopup="dialog"
          aria-expanded=${this.clanMenuOpen ? "true" : "false"}
          aria-busy=${this.clanCheckPending ? "true" : "false"}
          aria-invalid=${invalid ? "true" : "false"}
          aria-label=${translateText("username.clan_label")}
          title=${translateText("username.clan_label")}
          @click=${this.toggleClanMenu}
        >
          <span
            class="min-w-0 flex-1 truncate text-base font-semibold uppercase text-left ${
              tag ? "text-white" : "text-white/45"
            }"
            >${tag || translateText("username.tag")}</span
          >
          ${
            this.clanCheckPending
              ? html`<span
                  class="w-3 h-3 shrink-0 border-2 border-white/30 border-t-white/80 rounded-full animate-spin"
                  aria-hidden="true"
                ></span>`
              : html`<svg
                  viewBox="0 0 20 20"
                  fill="currentColor"
                  class="w-3 h-3 shrink-0 text-white/45"
                  aria-hidden="true"
                >
                  <path
                    d="M5.5 7.5 10 12l4.5-4.5"
                    stroke="currentColor"
                    stroke-width="2"
                    fill="none"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  ></path>
                </svg>`
          }
        </button>
        ${this.clanMenuOpen ? this.renderClanMenu() : null}
      </div>
    `;
  }

  private renderClanMenu() {
    const clans = this.myClans();
    const active = this.clanTag.toUpperCase();
    return html`
      <div
        id="clan-tag-menu"
        role="dialog"
        aria-labelledby="clan-tag-button"
        class="absolute left-0 top-full z-50 mt-1.5 w-[17rem] max-w-[80vw] rounded-xl border border-white/15 bg-surface/95 p-1.5 shadow-xl backdrop-blur-md"
      >
        ${
          clans.length > 0
            ? html`
                <div
                  class="px-2 pt-1 pb-1.5 text-[11px] font-bold uppercase tracking-wider text-white/40"
                >
                  ${translateText("username.clan_your_clans")}
                </div>
                <div class="max-h-56 overflow-y-auto">
                  ${clans.map(
                    (clan) => html`
                      <button
                        type="button"
                        class="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors cursor-pointer ${
                          clan.tag.toUpperCase() === active
                            ? "bg-malibu-blue/25"
                            : "hover:bg-white/10"
                        }"
                        @click=${() => this.selectClan(clan.tag)}
                      >
                        <span
                          class="shrink-0 rounded bg-white/10 px-1.5 py-0.5 text-sm font-bold uppercase tracking-wider text-white"
                          >${clan.tag}</span
                        >
                        <span
                          class="min-w-0 flex-1 truncate text-sm text-white/80"
                          >${clan.name}</span
                        >
                        ${
                          clan.tag.toUpperCase() === active
                            ? html`<svg
                                viewBox="0 0 24 24"
                                class="w-4 h-4 shrink-0 text-malibu-blue"
                                aria-hidden="true"
                              >
                                <path
                                  d="M5 12.5l4.5 4.5L19 7"
                                  stroke="currentColor"
                                  stroke-width="2.5"
                                  fill="none"
                                  stroke-linecap="round"
                                  stroke-linejoin="round"
                                ></path>
                              </svg>`
                            : null
                        }
                      </button>
                    `,
                  )}
                </div>
              `
            : html`<div class="px-2 pt-1.5 pb-1 text-sm text-white/50">
                ${translateText("username.clan_none_joined")}
              </div>`
        }
        <div class="mt-1.5 border-t border-white/10 pt-1.5">
          <label
            class="block px-2 pb-1 text-[11px] font-bold uppercase tracking-wider text-white/40"
            for="clan-tag-manual"
            >${translateText("username.clan_custom")}</label
          >
          <input
            id="clan-tag-manual"
            type="text"
            .value=${this.clanDraft}
            @input=${this.handleClanTagChange}
            placeholder=${translateText("username.tag")}
            minlength="${MIN_CLAN_TAG_LENGTH}"
            maxlength="${MAX_CLAN_TAG_LENGTH}"
            class="w-full rounded-lg border border-white/15 bg-black/30 px-2 py-1.5 text-base font-semibold uppercase tracking-wider text-white placeholder-white/30 focus:border-malibu-blue/60 focus:outline-none"
          />
        </div>
        <div
          class="mt-1.5 flex items-center gap-2 border-t border-white/10 pt-1.5"
        >
          ${
            this.clanTag
              ? html`<button
                  type="button"
                  class="rounded-lg px-2 py-1 text-sm text-white/60 hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
                  @click=${() => this.selectClan(null)}
                >
                  ${translateText("username.clan_clear")}
                </button>`
              : null
          }
          <button
            type="button"
            class="ml-auto rounded-lg px-2 py-1 text-sm text-malibu-blue hover:bg-malibu-blue/15 transition-colors cursor-pointer"
            @click=${this.openClanBrowser}
          >
            ${translateText("username.clan_browse")}
          </button>
        </div>
      </div>
    `;
  }

  private renderNameControl() {
    return html`${this.renderNameInput()} ${this.renderRandomNameButton()}`;
  }

  private renderNameInput() {
    return html`
      <input
        type="text"
        .value=${this.baseUsername}
        @input=${this.handleUsernameChange}
        placeholder="${translateText("username.enter_username")}"
        minlength="${MIN_USERNAME_LENGTH}"
        maxlength="${MAX_USERNAME_LENGTH}"
        aria-label=${translateText("username.enter_username")}
        class="text-left text-white placeholder-white/50 transition-colors text-ellipsis hover:bg-white/5 focus:bg-white/5 focus:outline-none focus:ring-2 focus:ring-malibu-blue/60 ${NAME_BOX} ${NAME_TEXT}"
      />
    `;
  }

  private renderRandomNameButton() {
    return html`
      <button
        type="button"
        class="shrink-0 h-full max-h-[44px] px-2 flex items-center justify-center rounded-lg border border-white/15 bg-black/25 text-white/70 hover:bg-black/40 hover:text-white focus-visible:outline-2 focus-visible:outline-malibu-blue cursor-pointer"
        title=${translateText("username.random_name")}
        aria-label=${translateText("username.random_name")}
        @click=${this.handleRandomName}
      >
        <span class="w-5 h-5" aria-hidden="true"> ${unsafeSVG(diceIcon)} </span>
      </button>
    `;
  }

  private handleRandomName() {
    this.baseUsername = generateRandomPlayerName(
      new UserSettings().randomNameStyle(),
      this.resolvedName().name,
    );
    // A button-generated name is an explicit choice: Steam must not reseed it.
    this.usernameIsGenerated = false;
    this.validateAndStore();
  }

  private renderClanTagOwnershipError() {
    const content = translateText(this.clanTagOwnershipError, {
      tag: this.clanTag,
    });
    const className =
      "self-start px-3 py-2 text-sm font-medium border border-red-500/50 rounded-lg bg-red-900/90 text-red-200 backdrop-blur-md shadow-lg lg:whitespace-nowrap";

    if (this.clanTagOwnershipError !== "username.tag_not_member") {
      return html`<div id="clan-tag-validation-error" class=${className}>
        ${content}
      </div>`;
    }

    const tag = this.clanTag;
    return html`<button
      id="clan-tag-validation-error"
      type="button"
      class="${className} underline decoration-red-200/50 underline-offset-2 hover:bg-red-800/90 focus:outline-none focus:ring-2 focus:ring-red-200/70"
      @click=${() => this.openClanJoinModal(tag)}
    >
      ${content}
    </button>`;
  }

  private openClanJoinModal(tag: string) {
    window.showPage?.("page-clan");
    void customElements.whenDefined("clan-modal").then(() => {
      document
        .querySelector<HTMLElement & { open: (args: { tag: string }) => void }>(
          "clan-modal",
        )
        ?.open({ tag });
    });
  }

  private handleClanTagChange(e: Event) {
    const input = e.target as HTMLInputElement;
    const originalValue = input.value;
    const val = sanitizeClanTag(originalValue);
    // Only show toast if characters were actually removed (not just uppercased)
    if (originalValue.toUpperCase() !== val) {
      input.value = val;
      // Show toast when invalid characters are removed
      window.dispatchEvent(
        new CustomEvent("show-message", {
          detail: {
            message: translateText("username.tag_invalid_chars"),
            color: "red",
            duration: 2000,
          },
        }),
      );
    } else if (originalValue !== val) {
      // Just update the input without toast if only case changed
      input.value = val;
    }
    this.clanTag = val;
    this.clanDraft = val;
    this.validateAndStore();
    this.startClanCheck();
  }

  private handleUsernameChange(e: Event) {
    const input = e.target as HTMLInputElement;
    const originalValue = input.value;
    const val = originalValue.replace(/[[\]]/g, "");
    if (originalValue !== val) {
      input.value = val;
      // Show toast when brackets are removed
      window.dispatchEvent(
        new CustomEvent("show-message", {
          detail: {
            message: translateText("username.invalid_chars"),
            color: "red",
            duration: 2000,
          },
        }),
      );
    }
    this.baseUsername = val;
    // Typed by the player, so no longer ours to reseed over.
    this.usernameIsGenerated = false;
    this.validateAndStore();
  }

  private validateAndStore() {
    // The free-form field's own contents, not resolvedName(): resolution falls
    // through an emptied field to the persona or a generated name, and play
    // must stay blocked until the player puts a name back.
    const trimmedBase = this.baseUsername.trim();

    const clanTagResult = validateClanTag(this.clanTag);
    if (!clanTagResult.isValid) {
      this._isValid = false;
      this.validationError = clanTagResult.error ?? "";
      this.emitValidity();
      return;
    }

    const result = validateUsername(trimmedBase);
    this._isValid = result.isValid;
    if (result.isValid) {
      // Not on Poki or CrazyGames (see keepsName): keeping localStorage empty
      // means a logout (page reload) restores a guest username instead of the
      // account name.
      if (this.keepsName) {
        localStorage.setItem(usernameKey, trimmedBase);
        // Written with the name, never separately: a stale flag would either
        // strand a player on a generated name or overwrite one they chose.
        localStorage.setItem(
          usernameIsGeneratedKey,
          String(this.usernameIsGenerated),
        );
      }
      if (!this.onGamePortal) {
        localStorage.setItem(clanTagKey, this.getClanTag() ?? "");
      }
      this.validationError = "";
    } else {
      this.validationError = result.error ?? "";
    }
    this.emitValidity();
  }

  // Broadcast play-eligibility so action buttons can disable themselves.
  private emitValidity() {
    window.dispatchEvent(
      new CustomEvent("username-validity-change", {
        detail: { isValid: this.canPlay() },
      }),
    );
  }

  // Play-eligibility: syntax-valid and not blocked by clan membership.
  public canPlay(): boolean {
    return (
      this._isValid && this.clanTagOwnershipError !== "username.tag_not_member"
    );
  }
}
