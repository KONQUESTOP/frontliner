import { css, html, LitElement, nothing, svg, TemplateResult } from "lit";
import { customElement, query, state } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
import { onGamePortal } from "../PortalFlag";
import { getCurrentLanguage, textDirection, translateText } from "../Translate";
import {
  Bracket,
  BracketMatchId,
  groupTournaments,
  isoDate,
  MatchResult,
  RegionId,
  RegisteredTeam,
  SlotId,
  stageDates,
  stageFinished,
  Tournament,
  TournamentRegion,
  TournamentStage,
  TournamentStatus,
  teamStanding,
  tournamentById,
} from "./Tournaments";
import "./Signups";
import "./TournamentMatches";

type Tab = "overview" | "bracket" | "results" | "teams" | "info";

const TABS: readonly Tab[] = [
  "overview",
  "bracket",
  "results",
  "teams",
  "info",
];

type Lane = RegionId | "ir";
const LANES: readonly Lane[] = ["emea", "na", "apac", "ir"];
const REGIONS: readonly RegionId[] = ["emea", "na", "apac"];

/** Sections of the Info tab, in order. Each is a collapsible row. */
const INFO_SECTIONS = [
  "format",
  "schedule",
  "prizes",
  "settings",
  "rules",
  "maps",
  "registration",
] as const;
type InfoSection = (typeof INFO_SECTIONS)[number];

const MATCH_DAY_OFFSET = { friday: 0, saturday: 1, sunday: 2 } as const;

// Line icons (24×24, drawn with the current colour). Original artwork.
const ICONS = {
  trophy: svg`<path d="M8 4h8v5a4 4 0 0 1-8 0z"/><path d="M8 6H5.2a3 3 0 0 0 3 4.2M16 6h2.8a3 3 0 0 1-3 4.2"/><path d="M12 13v3.5M9 20.5h6M10 16.5h4v4h-4z"/>`,
  crown: svg`<path d="M3.5 8.5l4.2 3.8L12 6l4.3 6.3 4.2-3.8-1.8 9.5H5.3z"/><path d="M5.5 20.5h13"/>`,
  check: svg`<path d="M5 12.5l4.5 4.5L19 7.5"/>`,
  x: svg`<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>`,
  arrow: svg`<path d="M4.5 12h14M13 6.5l5.5 5.5-5.5 5.5"/>`,
  chevron: svg`<path d="M9 5.5l6.5 6.5L9 18.5"/>`,
  external: svg`<path d="M14 4.5h5.5V10M19.5 4.5 11 13M17 13.5v5a1 1 0 0 1-1 1H5.5a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h5"/>`,
  search: svg`<circle cx="10.5" cy="10.5" r="6.3"/><path d="M15.2 15.2 20.5 20.5"/>`,
  chat: svg`<path d="M4.5 5.5h15a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H10l-4.5 3.8V16.5h-1a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1z"/>`,
} as const;

type IconName = keyof typeof ICONS;

const icon = (name: IconName, cls = "") =>
  html`<svg
    class="ic ${cls}"
    viewBox="0 0 24 24"
    aria-hidden="true"
    focusable="false"
  >
    ${ICONS[name]}
  </svg>`;

const g = (key: string, params?: Record<string, string | number>) =>
  translateText(`tournaments.${key}`, params);

type MatchState = "done" | "next" | "later";

/** A card in the bracket tree. */
type TreeNode = BracketMatchId | SlotId | "champion";
type Cell = readonly [number, number, number];

/**
 * Wide tree: [column, first row, rows spanned]. Row 1 holds the column
 * headers. Columns: opening, qualifying, finals + playoff, Grand Final,
 * champion. Places that never sit in the Grand Final column are 0.
 */
const TREE_WIDE: Record<TreeNode, Cell> = {
  emea_opening: [1, 2, 2],
  emea_elite: [2, 2, 1],
  emea_cq: [2, 3, 1],
  emea_cf: [3, 3, 1],
  playoff: [3, 4, 2],
  na_regional: [2, 5, 1],
  apac_q: [2, 6, 1],
  apac_finals: [3, 6, 1],
  EMEA1: [4, 2, 1],
  EMEA2: [4, 3, 1],
  IR: [4, 4, 2],
  APAC1: [4, 6, 1],
  champion: [5, 2, 5],
  EMEA3: [0, 0, 0],
  NA1: [0, 0, 0],
  NA2: [0, 0, 0],
  NA3: [0, 0, 0],
};

/**
 * Phone tree, stacked top to bottom on a 4-column grid: [first column, row,
 * columns spanned]. Row 6 is the Grand Final heading.
 */
const TREE_PHONE: Record<TreeNode, Cell> = {
  emea_opening: [1, 1, 4],
  emea_elite: [1, 2, 2],
  emea_cq: [3, 2, 2],
  emea_cf: [1, 3, 2],
  na_regional: [3, 3, 2],
  playoff: [1, 4, 4],
  apac_q: [1, 5, 2],
  apac_finals: [3, 5, 2],
  EMEA1: [1, 7, 1],
  EMEA2: [2, 7, 1],
  APAC1: [3, 7, 1],
  IR: [4, 7, 1],
  champion: [1, 8, 4],
  EMEA3: [0, 0, 0],
  NA1: [0, 0, 0],
  NA2: [0, 0, 0],
  NA3: [0, 0, 0],
};

/** A–Z by tag, ignoring case. */
const byTag = (a: RegisteredTeam, b: RegisteredTeam) =>
  a.tag.localeCompare(b.tag, undefined, { sensitivity: "base" });

/**
 * Tournaments overlay: one card per tournament, and a short info page per
 * tournament (Overview, Bracket, Results, Teams, Info).
 */
@customElement("tournaments-page")
export class TournamentsPage extends LitElement {
  @state() private selected: Tournament | null = null;
  @state() private tab: Tab = "overview";
  /** Results tab: region filter. */
  @state() private resRegion: Lane | "all" = "all";
  /** Teams tab: region filter and search text. */
  @state() private teamRegion: RegionId | "all" = "all";
  @state() private teamQuery = "";
  /** A shared link's match (`#tournament=<id>&match=<id>`). */
  @state() private focusMatch: string | null = null;
  @query(".body") private body?: HTMLElement;
  @query(".panel") private panel?: HTMLElement;
  /** Element focused before the page opened; focus returns there on close. */
  private opener: HTMLElement | null = null;

  connectedCallback() {
    super.connectedCallback();
    this.opener =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    document.addEventListener("keydown", this.onKey);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    document.removeEventListener("keydown", this.onKey);
    if (this.opener?.isConnected) this.opener.focus();
    this.opener = null;
  }

  protected firstUpdated() {
    this.panel?.focus();
  }

  /** Moves focus to the panel after the view changes under it. */
  private refocus() {
    void this.updateComplete.then(() => this.panel?.focus());
  }

  /** Keeps Tab and Shift+Tab inside the dialog. */
  private trapTab(e: KeyboardEvent) {
    const items = [
      ...this.renderRoot.querySelectorAll<HTMLElement>(
        "button:not([disabled]):not([tabindex='-1']), a[href], input, summary, [tabindex]:not([tabindex='-1'])",
      ),
      // Skip what is not rendered (e.g. inside a closed <details>): focus()
      // on it does nothing and would leave Tab stuck.
    ].filter(
      (el) =>
        el.getClientRects().length > 0 &&
        !el.closest("details:not([open]) > :not(summary)"),
    );
    if (items.length === 0) return;
    // Move focus ourselves so it never leaves the dialog (WebKit's default Tab
    // also skips buttons, which would drop focus onto the page behind).
    e.preventDefault();
    const at = items.indexOf(this.shadowRoot?.activeElement as HTMLElement);
    const step = e.shiftKey ? -1 : 1;
    const next =
      at === -1
        ? e.shiftKey
          ? items.length - 1
          : 0
        : (at + step + items.length) % items.length;
    items[next].focus();
  }

  /**
   * Opens a tournament's info page directly, optionally on one of its
   * matches. A sign-up tournament (not in Tournaments.ts) opens in the
   * sign-ups list.
   */
  showTournament(id: string, match: string | null = null) {
    const t = tournamentById(id);
    if (t) {
      this.open(t);
      this.focusMatch = match;
      return;
    }
    void this.updateComplete.then(() =>
      this.renderRoot
        .querySelector("tournament-signups")
        ?.openTournament(id, match),
    );
  }

  /** The stages the host may label a match with: bracket matches + Grand Final. */
  private stagePresets(t: Tournament) {
    const b = t.bracket;
    if (!b) return [];
    return [
      ...this.matchIds(b).map((id) => ({
        id,
        label: this.k(t, b.matches[id].stage),
      })),
      { id: "grand_final", label: this.k(t, "stage_grand_final") },
    ];
  }

  /** The Matches area (TournamentMatches.ts): join, spectate, host panel. */
  private matchesArea(t: Tournament, bracketFilter: string[] | null = null) {
    return html`<section class="matches-area">
      <tournament-matches
        .tournament=${t.id}
        .tournamentName=${this.k(t, "short_name")}
        .teamSize=${2 /* every static tournament is Duos */}
        .stages=${this.stagePresets(t)}
        .bracketFilter=${bracketFilter}
        .focusMatch=${this.focusMatch}
        ?noHost=${bracketFilter !== null}
      ></tournament-matches>
    </section>`;
  }

  private onKey = (e: KeyboardEvent) => {
    if (e.key === "Tab") {
      this.trapTab(e);
      return;
    }
    if (e.key !== "Escape") return;
    if (this.selected) this.back();
    else this.remove();
  };

  private open(t: Tournament) {
    this.selected = t;
    this.focusMatch = null;
    this.tab = "overview";
    this.resRegion = "all";
    this.teamRegion = "all";
    this.teamQuery = "";
    this.body?.scrollTo({ top: 0 });
    this.refocus();
  }

  private back() {
    this.selected = null;
    this.body?.scrollTo({ top: 0 });
    this.refocus();
  }

  /** Arrow keys, Home and End move between tabs (roving tabindex). */
  private onTabKey = (e: KeyboardEvent) => {
    const at = TABS.indexOf(this.tab);
    const rtl =
      getComputedStyle(e.currentTarget as HTMLElement).direction === "rtl";
    const step = rtl ? -1 : 1;
    const next =
      e.key === "ArrowRight"
        ? at + step
        : e.key === "ArrowLeft"
          ? at - step
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? TABS.length - 1
              : null;
    if (next === null) return;
    e.preventDefault();
    this.goTab(TABS[(next + TABS.length) % TABS.length], true);
  };

  private goTab(tab: Tab, focusTab = false) {
    this.tab = tab;
    this.body?.scrollTo({ top: 0 });
    void this.updateComplete.then(() => {
      const active = this.renderRoot.querySelector<HTMLElement>(
        ".tabs button.active",
      );
      active?.scrollIntoView({ block: "nearest", inline: "nearest" });
      // Keep focus inside the dialog: the button that was used may be gone.
      if (focusTab) active?.focus();
      else this.panel?.focus({ preventScroll: true });
    });
  }

  // --- Shared pieces ---------------------------------------------------------

  private k(
    t: Tournament,
    key: string,
    params?: Record<string, string | number>,
  ) {
    return translateText(`${t.keyPrefix}.${key}`, params);
  }

  private formatDate(d: Date): string {
    try {
      return new Intl.DateTimeFormat(getCurrentLanguage(), {
        day: "numeric",
        month: "long",
      }).format(d);
    } catch {
      return d.toDateString();
    }
  }

  /** Compact date or date range, e.g. "Nov 20" or "Dec 4 – 6". */
  private shortRange(from: Date, to: Date): string {
    // Non-breaking spaces keep "Dec 4 – 6" on one line.
    return this.rawRange(from, to)
      .replace(/\s/g, " ")
      .replace(/[–-]/g, "⁠$&⁠");
  }

  private rawRange(from: Date, to: Date): string {
    try {
      const f = new Intl.DateTimeFormat(getCurrentLanguage(), {
        day: "numeric",
        month: "short",
      }) as Intl.DateTimeFormat & {
        formatRange?: (a: Date, b: Date) => string;
      };
      if (from.getTime() === to.getTime()) return f.format(from);
      return f.formatRange
        ? f.formatRange(from, to)
        : `${f.format(from)} – ${f.format(to)}`;
    } catch {
      return from.getTime() === to.getTime()
        ? from.toDateString()
        : `${from.toDateString()} – ${to.toDateString()}`;
    }
  }

  private stageRange(t: Tournament, key: string): string {
    const s = t.stages.find((x) => x.key === key);
    return s ? this.shortRange(...stageDates(s)) : "";
  }

  private stageFrom(t: Tournament, key: string): string {
    return t.stages.find((x) => x.key === key)?.from ?? "";
  }

  /** The next stages still to play (or playing today), sharing their dates. */
  private nextStages(t: Tournament): TournamentStage[] {
    const next = t.stages.find((s) => !stageFinished(s));
    if (!next) return [];
    return t.stages.filter((s) => s.from === next.from && s.to === next.to);
  }

  /**
   * Stage key of the next date to show. With a bracket it follows the
   * bracket's `done` flags, the same source as the next-match lines, so the
   * date and the matches listed under it always agree.
   */
  private nextKey(t: Tournament): string | undefined {
    const b = t.bracket;
    if (!b) return this.nextStages(t)[0]?.key;
    const ids = this.nextMatches(t, b);
    if (ids.length) return b.matches[ids[0]].stage;
    return b.champion ? undefined : b.grandFinalStage;
  }

  private laneName(t: Tournament, r: Lane) {
    return r === "ir" ? this.k(t, "region_ir") : g(`region_${r}`);
  }

  /**
   * A region's weekly start time in the viewer's own time zone, e.g.
   * "Friday 19:00 CET". Uses the next match weekend so the zone is right.
   */
  private localTime(t: Tournament, r: TournamentRegion): string {
    const base = this.nextStages(t)[0] ?? t.stages[t.stages.length - 1] ?? null;
    if (!base) return r.matchTime;
    const [y, m, d] = base.from.split("-").map(Number);
    const [hh, mm] = r.matchTime.split(":").map(Number);
    const at = new Date(
      Date.UTC(
        y,
        m - 1,
        d + MATCH_DAY_OFFSET[r.matchDay],
        hh - t.matchTimeUtcOffset,
        mm,
      ),
    );
    try {
      return new Intl.DateTimeFormat(getCurrentLanguage(), {
        weekday: "long",
        hour: "numeric",
        minute: "2-digit",
        timeZoneName: "short",
      }).format(at);
    } catch {
      return at.toString();
    }
  }

  private statusBadge(status: TournamentStatus) {
    return html`<span class="status ${status}">
      ${status === "live" ? html`<span class="dot"></span>` : nothing}
      ${g(`status_${status}`)}
    </span>`;
  }

  /** Original crest: a shield with a crown and crossed swords. */
  private crest(size = "") {
    return html`<svg
      class="crest ${size}"
      viewBox="0 0 64 72"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M32 3 58 12v22c0 17-11 29.5-26 35.5C17 63.5 6 51 6 34V12z"
        fill="#0f2442"
        stroke="#7dd3fc"
        stroke-width="2.6"
      />
      <path
        d="M21.5 22.5 26.5 27 32 19l5.5 8 5-4.5-2.2 11H23.7z"
        fill="#facc15"
      />
      <path
        d="M21 56 42.5 37M43 56 21.5 37"
        stroke="#e0f2fe"
        stroke-width="3"
        stroke-linecap="round"
      />
    </svg>`;
  }

  /** Done, next (the earliest matches still to play) or later. */
  private matchState(
    t: Tournament,
    b: Bracket,
    id: BracketMatchId | "grand_final",
  ): MatchState {
    if (id === "grand_final" ? b.champion : b.matches[id].done) return "done";
    const pending = Object.values(b.matches)
      .filter((m) => !m.done)
      .map((m) => this.stageFrom(t, m.stage))
      .sort();
    const from =
      id === "grand_final"
        ? this.stageFrom(t, b.grandFinalStage)
        : this.stageFrom(t, b.matches[id].stage);
    const first = pending[0] ?? this.stageFrom(t, b.grandFinalStage);
    return from === first ? "next" : "later";
  }

  private matchIds(b: Bracket): BracketMatchId[] {
    return Object.keys(b.matches) as BracketMatchId[];
  }

  /** The matches played next, in region order. */
  private nextMatches(t: Tournament, b: Bracket): BracketMatchId[] {
    return this.matchIds(b).filter(
      (id) => !b.matches[id].done && this.matchState(t, b, id) === "next",
    );
  }

  /** Regions with nothing left to play before the Grand Final. */
  private doneRegions(b: Bracket): RegionId[] {
    return REGIONS.filter((r) =>
      this.matchIds(b)
        .filter((id) => b.matches[id].region === r)
        .every((id) => b.matches[id].done),
    );
  }

  /** Plain name of a match, e.g. "EMEA final". */
  private plain(t: Tournament, id: BracketMatchId) {
    return this.k(t, `plain_${id}`);
  }

  /** Plain name of a place, e.g. "EMEA 2nd". */
  private slotName(t: Tournament, id: SlotId) {
    return this.k(t, `slot_${id}`);
  }

  private teamName(t: Tournament, tag: string): string | undefined {
    return t.teams?.find((x) => x.tag === tag)?.name;
  }

  /** A team chip: just the tag (the full name is a tooltip). */
  private teamChip(t: Tournament, tag: string, cls = "", extra?: unknown) {
    const name = this.teamName(t, tag);
    return html`<span class="tag ${cls}" title=${name ?? nothing}
      ><b>${tag}</b>${extra ?? nothing}</span
    >`;
  }

  /** Places with a team first, open "?" places last. */
  private decidedFirst(b: Bracket, ids: readonly SlotId[]): SlotId[] {
    return [
      ...ids.filter((id) => b.slots[id].team),
      ...ids.filter((id) => !b.slots[id].team),
    ];
  }

  /** A place's team, or a plain "?" chip while it is still open. */
  private slotChip(t: Tournament, b: Bracket, id: SlotId) {
    const s = b.slots[id];
    if (s.team) return this.teamChip(t, s.team);
    return html`<span class="tag open" title=${this.slotName(t, id)}
      ><b>${s.tbc ? this.k(t, "tbc") : "?"}</b></span
    >`;
  }

  // Inside CrazyGames: no links that leave the game.
  private discordButton(t: Tournament) {
    return t.links.discord && !onGamePortal()
      ? html`<a
          class="btn small"
          href=${t.links.discord}
          target="_blank"
          rel="noopener noreferrer"
          >${icon("chat")}${g("discord_join")}</a
        >`
      : nothing;
  }

  private organiserLink(t: Tournament) {
    return t.resultsUrl && !onGamePortal()
      ? html`<a
          class="ext"
          href=${t.resultsUrl}
          target="_blank"
          rel="noopener noreferrer"
          >${g("organiser_site")} ${icon("external")}</a
        >`
      : nothing;
  }

  /** One row of region chips (scrolls sideways if it ever gets too long). */
  private regionChips<T extends string>(
    options: readonly T[],
    current: T,
    label: (o: T) => string,
    pick: (o: T) => void,
  ) {
    return html`<div
      class="filters scroll-x"
      role="group"
      aria-label=${g("filter_label")}
    >
      ${options.map(
        (o) =>
          html`<button
            class="filter ${o}"
            aria-pressed=${current === o}
            @click=${() => pick(o)}
          >
            ${label(o)}
          </button>`,
      )}
    </div>`;
  }

  // --- List ------------------------------------------------------------------

  private renderList() {
    const groups = groupTournaments();
    const all = [...groups.live, ...groups.upcoming, ...groups.finished];
    if (all.length === 0) {
      return html`<div class="pane list">
        <p class="empty">${g("empty")}</p>
        <tournament-signups></tournament-signups>
      </div>`;
    }
    return html`<div class="pane list">
      ${groups.live.map((t) => this.renderCard(t))}
      ${(["upcoming", "finished"] as const)
        .filter((s) => groups[s].length > 0)
        .map(
          (s) =>
            html`<h2 class="group-title">${g(`group_${s}`)}</h2>
              ${groups[s].map((t) => this.renderCard(t))}`,
        )}
      <tournament-signups></tournament-signups>
    </div>`;
  }

  /** The tournament card: a calm, glowing centrepiece with three facts. */
  private renderCard(t: Tournament) {
    const next = this.nextKey(t);
    const champion = t.bracket?.champion;
    const facts: [string | TemplateResult, string][] = [
      [g("fact_prize"), t.prizePool],
      next
        ? [
            html`<span class="lbl-long">${g("fact_next")}</span
              ><span class="lbl-short">${g("fact_next_short")}</span>`,
            this.stageRange(t, next),
          ]
        : [g("fact_champion"), champion ?? g("tbd")],
      [g("fact_teams"), String(t.teamCount)],
    ];
    return html`<button
      class="t-card glow-frame ${t.status}"
      @click=${() => this.open(t)}
    >
      <span class="frame-spin" aria-hidden="true"></span>
      <span class="t-inner">
        ${this.statusBadge(t.status)} ${this.crest("lg")}
        <span class="t-name">${this.k(t, "name")}</span>
        <span class="facts">
          ${facts.map(
            ([label, value]) =>
              html`<span class="fact">
                <span class="fact-label">${label}</span>
                <span class="fact-value">${value}</span>
              </span>`,
          )}
        </span>
        <span class="btn">
          ${g("view")} <span class="arw">${icon("arrow")}</span>
        </span>
      </span>
    </button>`;
  }

  // --- Info page -------------------------------------------------------------

  private renderInfo(t: Tournament) {
    const pane =
      this.tab === "overview"
        ? this.renderOverview(t)
        : this.tab === "bracket"
          ? this.renderBracket(t)
          : this.tab === "results"
            ? this.renderResults(t)
            : this.tab === "teams"
              ? this.renderTeams(t)
              : this.renderInfoTab(t);
    return html`<div class="tabs-bar">
        <nav class="tabs" role="tablist" @keydown=${this.onTabKey}>
          ${TABS.map(
            (tab) =>
              html`<button
                role="tab"
                id="tab-${tab}"
                aria-controls="tabpanel"
                aria-selected=${this.tab === tab}
                tabindex=${this.tab === tab ? 0 : -1}
                class=${this.tab === tab ? "active" : ""}
                @click=${() => this.goTab(tab)}
              >
                ${g(`tab_${tab}`)}
              </button>`,
          )}
        </nav>
      </div>
      ${keyed(
        this.tab,
        html`<div
          class="pane ${this.tab === "bracket" ? "tree-pane" : ""}"
          id="tabpanel"
          role="tabpanel"
          aria-labelledby="tab-${this.tab}"
        >
          ${pane}
        </div>`,
      )}`;
  }

  // --- Overview --------------------------------------------------------------

  /** What's next: one line per match, with what it decides. */
  private nextLines(t: Tournament, b: Bracket) {
    const ids = this.nextMatches(t, b);
    const done = this.doneRegions(b);
    return html`<ul class="next-list">
      ${ids.map(
        (id) =>
          html`<li class=${b.matches[id].region}>
            <span class="swatch"></span>
            <span class="next-text">
              <b>${this.plain(t, id)}</b>
              <span class="muted">${this.k(t, `stake_${id}`)}</span>
            </span>
          </li>`,
      )}
      ${done.map(
        (r) => html`<li class="done-note">${this.k(t, `done_${r}`)}</li>`,
      )}
    </ul>`;
  }

  private renderOverview(t: Tournament) {
    const b = t.bracket;
    const nextKey = this.nextKey(t);
    const next = b ? [] : this.nextStages(t);
    return html`
      <p class="lead">${this.k(t, "about")}</p>
      <section class="next-card">
        ${
          nextKey
            ? html`<span class="label">${g("next_title")}</span>
                <span class="big-date">${this.stageRange(t, nextKey)}</span>
                ${
                  b
                    ? this.nextLines(t, b)
                    : html`<ul class="next-list">
                        ${next.map(
                          (s) =>
                            html`<li class=${s.region}>
                              <span class="swatch"></span
                              ><b>${this.k(t, s.key)}</b>
                            </li>`,
                        )}
                      </ul>`
                }`
            : html`<span class="label">${g("fact_champion")}</span>
                <span class="big-date">${b?.champion ?? g("tbd")}</span>`
        }
        ${
          b && nextKey && nextKey !== b.grandFinalStage
            ? html`<p class="then">
                ${icon("crown")}
                ${g("then_final", {
                  date: this.stageRange(t, b.grandFinalStage),
                })}
              </p>`
            : nothing
        }
        ${
          b
            ? html`<button class="btn" @click=${() => this.goTab("bracket")}>
                ${g("see_bracket")} <span class="arw">${icon("arrow")}</span>
              </button>`
            : nothing
        }
      </section>
      ${this.matchesArea(t)} ${b ? this.grandFinalBox(t, b) : nothing}
      <section class="prize-row">
        <span class="prize-ic">${icon("trophy")}</span>
        <span>
          <span class="label">${g("prize_title")}</span>
          <span class="prize-amount">${t.prizePool}</span>
          <span class="muted"
            >${this.k(t, "prize_short", { share: t.prizeShare })}</span
          >
        </span>
      </section>
    `;
  }

  // --- Bracket ---------------------------------------------------------------

  /** A place on a match card: "NA 2nd · ZIL", "EMEA 3rd · ?". */
  private slotPill(t: Tournament, b: Bracket, id: SlotId) {
    const s = b.slots[id];
    const state = s.team ? "won" : s.tbc ? "tbc" : "open";
    return html`<span class="sp ${s.region} ${state}">
      <span class="sp-id">${this.slotName(t, id)}</span>
      <span class="sp-team"
        >${s.team ?? (s.tbc ? this.k(t, "tbc") : "?")}${
          s.team ? html` ${icon("check", "tick")}` : nothing
        }</span
      >
    </span>`;
  }

  private stateChip(state: MatchState) {
    return html`<span class="bst ${state}"
      >${state === "done" ? icon("check") : nothing}${g(`br_${state}`)}</span
    >`;
  }

  /** Where a tree card sits, as CSS variables for the wide and phone grids. */
  private place(id: TreeNode) {
    const [c, r, s] = TREE_WIDE[id];
    const [pc, pr, ps] = TREE_PHONE[id];
    return `--c:${c};--r:${r};--s:${s};--pc:${pc};--pr:${pr};--ps:${ps}`;
  }

  private matchCard(t: Tournament, b: Bracket, id: BracketMatchId) {
    const m = b.matches[id];
    const state = this.matchState(t, b, id);
    const region =
      m.region === "ir" ? this.k(t, "region_ir") : g(`region_${m.region}`);
    return html`<div
      class="bm ${m.region} ${state}"
      data-node=${id}
      style=${this.place(id)}
    >
      <div class="bm-top">
        <span class="bm-name">${this.k(t, `br_m_${id}`)}</span>
        ${this.stateChip(state)}
      </div>
      <div class="bm-date">
        <span class="swatch"></span>${region} · ${this.stageRange(t, m.stage)}
      </div>
      ${
        m.inputs
          ? html`<div class="sps">
              ${this.decidedFirst(b, m.inputs).map((s) => this.slotPill(t, b, s))}
            </div>`
          : nothing
      }
      ${
        m.entrants && !m.done
          ? html`<div class="teams">
              ${m.entrants.map(
                (tag) =>
                  html`<span
                    class="team"
                    title=${this.teamName(t, tag) ?? nothing}
                    >${tag}</span
                  >`,
              )}
            </div>`
          : nothing
      }
      ${
        m.slots && !m.inputs
          ? html`<div class="sps">
              ${m.slots.map((s) => this.slotPill(t, b, s))}
            </div>`
          : nothing
      }
    </div>`;
  }

  /** A Grand Final place: the qualified team, or where it is decided. */
  private gfSlot(t: Tournament, b: Bracket, id: SlotId) {
    const s = b.slots[id];
    const won = s.team !== null;
    return html`<div
      class="gfs ${s.region} ${won ? "won" : "open"}"
      data-node=${id}
      style=${this.place(id)}
    >
      <span class="gfs-id"
        ><span class="swatch"></span>${this.slotName(t, id)}</span
      >
      <span class="gfs-team"
        >${s.team ?? (s.tbc ? this.k(t, "tbc") : "?")}</span
      >
      ${
        won
          ? html`<span class="badge"
              >${icon("check")}${g("br_qualified")}</span
            >`
          : html`<span class="gfs-from"
              >${g("br_from", { match: this.k(t, `br_m_${s.from}`) })}</span
            >`
      }
    </div>`;
  }

  private championCard(t: Tournament, b: Bracket) {
    return html`<div
      class="chp ${b.champion ? "won" : ""}"
      data-node="champion"
      style=${this.place("champion")}
    >
      <span class="chp-crown">${icon("crown")}</span>
      <span class="chp-label">${g("fact_champion")}</span>
      <span class="chp-team">${b.champion ?? g("tbd")}</span>
      <span class="chp-date">${this.stageRange(t, b.grandFinalStage)}</span>
    </div>`;
  }

  private renderBracket(t: Tournament) {
    const b = t.bracket;
    if (!b) return nothing;
    const next = this.nextMatches(t, b);
    const heads: [string, string][] = [
      [g("br_col_opening"), this.stageRange(t, "stage_emea_opening")],
      [g("br_col_qualifying"), ""],
      [g("br_col_finals"), ""],
      [this.k(t, "stage_grand_final"), this.stageRange(t, b.grandFinalStage)],
      [g("fact_champion"), ""],
    ];
    return html`
      <div class="tree-top">
        ${
          next.length
            ? html`<span class="next-chip"
                >${g("next_on", {
                  date: this.stageRange(t, b.matches[next[0]].stage),
                })}</span
              >`
            : nothing
        }
        <div class="legend">
          <span><i class="lg done"></i>${g("br_legend_done")}</span>
          <span><i class="lg pending"></i>${g("br_legend_pending")}</span>
          <span><i class="lg gold"></i>${g("br_legend_qualified")}</span>
        </div>
      </div>
      <div class="tree" role="region" aria-label=${g("tab_bracket")}>
        <div
          class="bk-grid"
          @mouseover=${this.onWireHover}
          @mouseleave=${this.onWireLeave}
          @focusin=${this.onWireHover}
          @focusout=${this.onWireLeave}
        >
          <svg class="wires" aria-hidden="true"></svg>
          ${heads.map(
            ([title, date], i) =>
              html`<div class="bk-head" style="--c:${i + 1}">
                <span>${title}</span
                >${date ? html`<small>${date}</small>` : nothing}
              </div>`,
          )}
          <div class="gf-bg"></div>
          <div class="gf-ph">
            ${icon("crown")}${this.k(t, "stage_grand_final")}
            <small>${this.stageRange(t, b.grandFinalStage)}</small>
          </div>
          ${(["na", "apac"] as const).map(
            (r, i) =>
              html`<div class="lane ${r}" style="--r:${5 + i}">
                <span class="swatch"></span>${g(`region_${r}`)}
              </div>`,
          )}
          ${this.matchIds(b).map((id) => this.matchCard(t, b, id))}
          ${b.grandFinal.map((id) => this.gfSlot(t, b, id))}
          ${this.championCard(t, b)}
        </div>
      </div>
      ${this.matchesArea(t)}
      <button class="ghost tree-more" @click=${() => this.goTab("results")}>
        ${g("see_results")} <span class="arw">${icon("arrow")}</span>
      </button>
    `;
  }

  // Connector lines are measured from the laid-out cards, so they follow any
  // text length, language or screen width; a ResizeObserver redraws them.
  private wireObserver?: ResizeObserver;
  private wiredGrid: HTMLElement | null = null;

  protected updated() {
    const grid = this.renderRoot.querySelector<HTMLElement>(".bk-grid");
    if (grid !== this.wiredGrid) {
      this.wireObserver?.disconnect();
      this.wireObserver = undefined;
      this.wiredGrid = grid;
      if (grid && typeof ResizeObserver !== "undefined") {
        this.wireObserver = new ResizeObserver(() => this.drawWires(grid));
        this.wireObserver.observe(grid);
      }
    }
    if (grid) this.drawWires(grid);
  }

  private drawWires(grid: HTMLElement) {
    const b = this.selected?.bracket;
    const wires = grid.querySelector("svg.wires");
    if (!b || !wires || grid.offsetWidth === 0) return;
    // Phone: the tree is stacked and only neighbouring rows are joined; a
    // Grand Final place further down names its match instead.
    const phone =
      getComputedStyle(grid).getPropertyValue("--phone").trim() === "1";
    // Right-to-left: measure in a mirrored space, then flip the drawing back.
    const rtl = getComputedStyle(grid).direction === "rtl";
    const width = grid.scrollWidth;
    const height = grid.scrollHeight;
    const box = (id: string) => {
      const el = grid.querySelector<HTMLElement>(`[data-node="${id}"]`);
      if (!el) return null;
      let x = 0;
      let y = 0;
      for (
        let n: HTMLElement | null = el;
        n && n !== grid;
        n = n.offsetParent as HTMLElement | null
      ) {
        x += n.offsetLeft;
        y += n.offsetTop;
      }
      const w = el.offsetWidth;
      return { x: rtl ? width - x - w : x, y, w, h: el.offsetHeight };
    };
    type Box = NonNullable<ReturnType<typeof box>>;
    interface Wire {
      from: string;
      to: string;
      cls: string;
      a: Box;
      c: Box;
      side: boolean; // true: side to side; false: bottom to top
    }
    const list: Wire[] = [];
    const add = (from: TreeNode, to: TreeNode, cls: string) => {
      if (phone && TREE_PHONE[to][1] - TREE_PHONE[from][1] > 1) return;
      const a = box(from);
      const c = box(to);
      if (!a || !c) return;
      const side = phone ? Math.abs(a.y - c.y) < 4 : c.x >= a.x + a.w - 1;
      list.push({ from, to, cls, a, c, side });
    };
    for (const [id, m] of Object.entries(b.matches) as [
      BracketMatchId,
      Bracket["matches"][BracketMatchId],
    ][]) {
      for (const to of m.to) {
        const slot = to in b.slots ? b.slots[to as SlotId] : undefined;
        add(id, to, !m.done ? "pending" : slot?.team ? "gold" : "done");
      }
    }
    for (const id of b.grandFinal) {
      const won = b.champion !== null && b.slots[id].team === b.champion;
      add(id, "champion", won ? "gold" : b.champion ? "done" : "pending");
    }
    // Spread several lines leaving or entering the same side of a card.
    const offset = (
      key: (w: Wire) => string,
      w: Wire,
      along: (w: Wire) => number,
    ) => {
      const group = list.filter((o) => o.side === w.side && key(o) === key(w));
      group.sort((p, q) => along(p) - along(q));
      const i = group.indexOf(w);
      return (i - (group.length - 1) / 2) * (w.side ? 12 : 16);
    };
    const parts: string[] = [];
    for (const w of list) {
      const { a, c } = w;
      let d: string;
      let x2: number;
      let y2: number;
      if (w.side) {
        const x1 = a.x + a.w;
        const y1 =
          a.y +
          a.h / 2 +
          offset(
            (o) => o.from,
            w,
            (o) => o.c.y + o.c.h / 2,
          );
        x2 = c.x;
        y2 =
          c.y +
          c.h / 2 +
          offset(
            (o) => o.to,
            w,
            (o) => o.a.y + o.a.h / 2,
          );
        const dx = Math.max(12, (x2 - x1) / 2);
        d = `M${x1} ${y1} C${x1 + dx} ${y1} ${x2 - dx} ${y2} ${x2} ${y2}`;
      } else {
        const x1 =
          a.x +
          a.w / 2 +
          offset(
            (o) => o.from,
            w,
            (o) => o.c.x + o.c.w / 2,
          );
        const y1 = a.y + a.h;
        x2 =
          c.x +
          c.w / 2 +
          offset(
            (o) => o.to,
            w,
            (o) => o.a.x + o.a.w / 2,
          );
        y2 = c.y;
        const dy = Math.max(6, (y2 - y1) / 2);
        d = `M${x1} ${y1} C${x1} ${y1 + dy} ${x2} ${y2 - dy} ${x2} ${y2}`;
      }
      parts.push(
        `<path class="w ${w.cls}" data-a="${w.from}" data-b="${w.to}" d="${d}"/>` +
          `<circle class="wd ${w.cls}" data-a="${w.from}" data-b="${w.to}" cx="${x2}" cy="${y2}" r="3"/>`,
      );
    }
    wires.setAttribute("width", String(width));
    wires.setAttribute("height", String(height));
    wires.setAttribute("viewBox", `0 0 ${width} ${height}`);
    wires.innerHTML = rtl
      ? `<g transform="matrix(-1 0 0 1 ${width} 0)">${parts.join("")}</g>`
      : parts.join("");
  }

  /** Highlights the lines into and out of the hovered card. */
  private onWireHover = (e: Event) => {
    const grid = e.currentTarget as HTMLElement;
    const node = (e.target as HTMLElement).closest<HTMLElement>("[data-node]");
    const id = node?.dataset.node ?? null;
    const wires = grid.querySelector("svg.wires");
    if (!wires) return;
    wires.classList.toggle("focus", id !== null);
    for (const el of wires.querySelectorAll<SVGElement>("[data-a]")) {
      el.classList.toggle(
        "hl",
        id !== null && (el.dataset.a === id || el.dataset.b === id),
      );
    }
  };

  private onWireLeave = (e: Event) => {
    const wires = (e.currentTarget as HTMLElement).querySelector("svg.wires");
    wires?.classList.remove("focus");
  };

  private grandFinalBox(t: Tournament, b: Bracket) {
    const filled = b.grandFinal.filter((id) => b.slots[id].team).length;
    return html`<section class="gf">
      <div class="gf-head">
        <span class="gf-title"
          >${icon("crown")}${this.k(t, "stage_grand_final")}</span
        >
        <span class="muted"
          >${this.stageRange(t, b.grandFinalStage)} ·
          ${g("places_filled", { n: filled, total: b.grandFinal.length })}</span
        >
      </div>
      <div class="gf-slots">
        ${b.grandFinal.map((id) => {
          const s = b.slots[id];
          const name = s.team ? this.teamName(t, s.team) : undefined;
          return html`<div class="gf-slot ${s.region} ${s.team ? "won" : ""}">
            <span class="gf-id">${this.slotName(t, id)}</span>
            <span class="gf-team"
              >${s.team ?? (s.tbc ? this.k(t, "tbc") : "?")}</span
            >
            ${
              name
                ? html`<span class="gf-from">${name}</span>`
                : s.team
                  ? nothing
                  : html`<span class="gf-from"
                      >${g("gf_from", { match: this.plain(t, s.from) })}</span
                    >`
            }
          </div>`;
        })}
      </div>
      ${
        b.champion
          ? html`<div class="champ">
              ${icon("crown")}${g("fact_champion")}: <b>${b.champion}</b>
            </div>`
          : nothing
      }
    </section>`;
  }

  // --- Results ---------------------------------------------------------------

  private renderResults(t: Tournament) {
    const list = t.results ?? [];
    const b = t.bracket;
    const shown = LANES.filter(
      (r) => this.resRegion === "all" || this.resRegion === r,
    );
    return html`
      ${this.regionChips<Lane | "all">(
        ["all", ...LANES],
        this.resRegion,
        (f) => g(`filter_${f}`),
        (f) => (this.resRegion = f),
      )}
      ${shown.map((r) => {
        const items = list.filter((x) => x.region === r);
        if (items.length === 0) return nothing;
        // One row per bracket stage, newest first (RESULTS order).
        const stages: BracketMatchId[] = [];
        for (const x of items) {
          if (!stages.includes(x.bracket)) stages.push(x.bracket);
        }
        const upcoming = stages.filter((id) =>
          items.some((x) => x.bracket === id && !x.done),
        );
        const finished = stages.filter((id) => !upcoming.includes(id));
        return html`<section class="res-region ${r}">
          <h4><span class="swatch"></span>${this.laneName(t, r)}</h4>
          ${upcoming.map((id) => this.resNext(t, id))}
          ${
            upcoming.length === 0 && b && r !== "ir"
              ? html`<p class="res-next done">
                  <span class="done-ic">${icon("check")}</span>
                  <span>${this.k(t, `done_${r}`)}</span>
                </p>`
              : nothing
          }
          ${finished.map((id) =>
            this.resultStage(
              t,
              id,
              items.filter((x) => x.bracket === id),
            ),
          )}
        </section>`;
      })}
      <footer class="updates">
        <p class="muted">${g("lists_note")}</p>
        ${this.organiserLink(t)}
      </footer>
    `;
  }

  /**
   * Teams from this stage that reached the next match (`next`) or went
   * straight to a Grand Final place (`gf`).
   */
  private through(
    t: Tournament,
    id: BracketMatchId,
    rows: readonly MatchResult[],
  ): { next: string[]; gf: string[] } {
    const b = t.bracket;
    if (!b) return { next: [], gf: [] };
    const next = new Set<string>();
    const gf = new Set<string>();
    for (const to of b.matches[id].to) {
      if (to in b.matches) {
        const m = b.matches[to as BracketMatchId];
        for (const x of m.entrants ?? []) next.add(x);
        for (const s of m.inputs ?? []) {
          const team = b.slots[s].team;
          if (team) next.add(team);
        }
        for (const r of t.results ?? []) {
          if (r.bracket === to) for (const [x] of r.teams) next.add(x);
        }
      } else {
        const team = b.slots[to as SlotId].team;
        if (team) (b.grandFinal.includes(to as SlotId) ? gf : next).add(team);
      }
    }
    // Oldest round first, so teams read in the order they went through.
    const played = [
      ...new Set([...rows].reverse().flatMap((r) => r.teams.map(([x]) => x))),
    ];
    return {
      next: played.filter((x) => next.has(x) && !gf.has(x)),
      gf: played.filter((x) => gf.has(x)),
    };
  }

  /** Entrants of a match that no earlier stage sent there. */
  private addedTeams(t: Tournament, id: BracketMatchId): string[] {
    const b = t.bracket;
    if (!b) return [];
    const fed = new Set<string>();
    for (const src of this.matchIds(b)) {
      if (!b.matches[src].to.includes(id)) continue;
      const rows = (t.results ?? []).filter((r) => r.bracket === src);
      for (const x of this.through(t, src, rows).next) fed.add(x);
    }
    return (b.matches[id].entrants ?? []).filter((x) => !fed.has(x));
  }

  /** A region's next match: date, name and the teams playing in it. */
  private resNext(t: Tournament, id: BracketMatchId) {
    const b = t.bracket;
    const m = b?.matches[id];
    const added = this.addedTeams(t, id);
    return html`<div class="res-next">
      <p class="res-next-head">
        <span class="next-chip"
          >${g("next_on", {
            date: m ? this.stageRange(t, m.stage) : "",
          })}</span
        >
        <b>${b ? this.plain(t, id) : this.k(t, `br_m_${id}`)}</b>
      </p>
      ${
        b && m
          ? html`<div class="pills">
              ${this.decidedFirst(b, m.inputs ?? []).map((s) => this.slotChip(t, b, s))}
              ${(m.entrants ?? []).map((tag) => this.teamChip(t, tag))}
            </div>`
          : nothing
      }
      ${
        added.length
          ? html`<p class="note">
              ${g("added_by_org", { teams: added.join(", ") })}
            </p>`
          : nothing
      }
      ${(t.results ?? []).flatMap((r) =>
        r.bracket === id && !r.done && r.note
          ? [html`<p class="note">${this.k(t, r.note)}</p>`]
          : [],
      )}
    </div>`;
  }

  private resultStage(
    t: Tournament,
    id: BracketMatchId,
    rows: readonly MatchResult[],
  ) {
    const seeding = rows.every((r) => r.format === "opening");
    const through = seeding ? { next: [], gf: [] } : this.through(t, id, rows);
    const went = [
      through.next.length
        ? g("through", { teams: through.next.join(", ") })
        : "",
      through.gf.length
        ? g("through_gf", { teams: through.gf.join(", ") })
        : "",
    ]
      .filter(Boolean)
      .join(" · ");
    const stage = t.bracket?.matches[id]?.stage;
    return html`<details class="res">
      <summary>
        <span class="res-ic">${icon("check")}</span>
        <span class="res-main">
          <b>${this.k(t, `br_m_${id}`)}</b>
          <span class="muted"
            >${[
              stage ? this.stageRange(t, stage) : "",
              seeding ? g("seeded") : went,
            ]
              .filter(Boolean)
              .join(" · ")}</span
          >
        </span>
        <span class="chev">${icon("chevron")}</span>
      </summary>
      <div class="res-body">
        ${rows.map((r) => this.resultRow(t, r, rows.length > 1))}
      </div>
    </details>`;
  }

  private resultRow(t: Tournament, r: MatchResult, labelled: boolean) {
    const q = new Set(r.qualified ?? []);
    // An opening match only seeds the field: its teams have no wins to show.
    const wins = r.done && r.format !== "opening";
    return html`<div class="match">
      ${
        labelled
          ? html`<span class="match-name"
              >${r.round ? this.k(t, r.round) : this.k(t, `res_${r.name}`)}</span
            >`
          : nothing
      }
      <div class="pills">
        ${r.teams.map(([tag, n]) =>
          this.teamChip(
            t,
            tag,
            q.has(tag) ? "win" : "",
            wins
              ? html`<span
                  class="wins"
                  aria-label=${g("results_wins", { count: n })}
                  >${n}</span
                >`
              : undefined,
          ),
        )}
      </div>
      ${r.note ? html`<p class="note">${this.k(t, r.note)}</p>` : nothing}
    </div>`;
  }

  // --- Teams -----------------------------------------------------------------

  /**
   * A team's status: still in (with where it plays next), out, or neither
   * (no badge) while the sources do not say, e.g. a disputed place.
   */
  private status(
    t: Tournament,
    team: RegisteredTeam,
  ): { live: boolean; out: boolean; view: TemplateResult | typeof nothing } {
    const b = t.bracket;
    const s = b ? teamStanding(team, b, t.results ?? []) : null;
    if (b && s?.kind === "slot") {
      if (s.grandFinal) {
        return {
          live: true,
          out: false,
          view: html`<span class="st st-gf"
            >${icon("crown")}${g("team_gf")}</span
          >`,
        };
      }
      const into = this.matchIds(b).find((id) =>
        b.matches[id].inputs?.includes(s.slot),
      );
      return {
        live: true,
        out: false,
        view: html`<span class="st st-go"
          >${g("team_next", {
            match: into ? this.plain(t, into) : this.slotName(t, s.slot),
          })}</span
        >`,
      };
    }
    if (s?.kind === "tbc") {
      return {
        live: true,
        out: false,
        view: html`<span class="st st-go">${g("team_tbc")}</span>`,
      };
    }
    if (b && s?.kind === "match") {
      return {
        live: true,
        out: false,
        view: html`<span class="st st-go"
          >${g("team_next", { match: this.plain(t, s.match) })}</span
        >`,
      };
    }
    if (s === null) return { live: false, out: false, view: nothing };
    return {
      live: false,
      out: true,
      view: html`<span class="st st-out">${g("team_out")}</span>`,
    };
  }

  private renderTeams(t: Tournament) {
    const teams = t.teams ?? [];
    const q = this.teamQuery.trim().toLowerCase();
    const found = teams.filter(
      (x) =>
        (this.teamRegion === "all" || x.region === this.teamRegion) &&
        (!q || [x.tag, x.name ?? ""].some((v) => v.toLowerCase().includes(q))),
    );
    return html`
      <div class="team-tools">
        ${this.regionChips<RegionId | "all">(
          ["all", ...REGIONS],
          this.teamRegion,
          (f) => g(`filter_${f}`),
          (f) => (this.teamRegion = f),
        )}
        <label class="search">
          ${icon("search")}
          <input
            type="search"
            autocomplete="off"
            spellcheck="false"
            aria-label=${g("teams_search")}
            placeholder=${g("teams_search")}
            .value=${this.teamQuery}
            @input=${(e: Event) =>
              (this.teamQuery = (e.target as HTMLInputElement).value)}
          />
        </label>
      </div>
      ${
        found.length === 0
          ? html`<p class="empty">${g("teams_none")}</p>`
          : nothing
      }
      ${t.regions.map((r) => {
        const own = found
          .filter((x) => x.region === r.id)
          .map((x) => ({ team: x, ...this.status(t, x) }))
          .sort(
            (a, c) =>
              Number(c.live) - Number(a.live) ||
              Number(a.out) - Number(c.out) ||
              byTag(a.team, c.team),
          );
        if (own.length === 0) return nothing;
        const live = own.filter((x) => x.live).length;
        return html`<section class="team-region ${r.id}">
          <h4>
            <span class="swatch"></span>${translateText(`${r.nameKey}`)}
            <span class="muted"
              >${g("teams_count", { live, total: own.length })}</span
            >
          </h4>
          <ul class="team-list">
            ${own.map(
              (x) =>
                html`<li class=${x.out ? "out" : ""}>
                  <span class="team-name"
                    ><b>${x.team.tag}</b>${
                      x.team.name
                        ? html`<span class="muted">${x.team.name}</span>`
                        : nothing
                    }</span
                  >
                  ${x.view}
                </li>`,
            )}
          </ul>
        </section>`;
      })}
      <p class="note center">${g("lists_note")}</p>
    `;
  }

  // --- Info tab --------------------------------------------------------------

  private renderInfoTab(t: Tournament) {
    return html`
      <div class="sections">
        ${INFO_SECTIONS.map(
          (s) =>
            html`<details class="sec">
              <summary>
                <b>${g(`info_${s}`)}</b>
                <span class="chev">${icon("chevron")}</span>
              </summary>
              <div class="sec-body">${this.infoSection(t, s)}</div>
            </details>`,
        )}
      </div>
      <footer class="updates">
        <p class="muted">${g("updates")}</p>
        <div class="links">
          ${this.organiserLink(t)} ${this.discordButton(t)}
        </div>
      </footer>
    `;
  }

  private lines(t: Tournament, keys: readonly string[]) {
    return html`<ul class="lines">
      ${keys.map((key) => html`<li>${this.k(t, key)}</li>`)}
    </ul>`;
  }

  private infoSection(t: Tournament, s: InfoSection): TemplateResult {
    const k = (key: string, p?: Record<string, string | number>) =>
      this.k(t, key, p);
    switch (s) {
      case "format":
        return html`<dl class="kv">
          ${LANES.map(
            (r) =>
              html`<div class=${r}>
                <dt><span class="swatch"></span>${this.laneName(t, r)}</dt>
                <dd>${k(`format_${r}`)}</dd>
              </div>`,
          )}
          <div class="all">
            <dt><span class="swatch"></span>${k("stage_grand_final")}</dt>
            <dd>${k("format_final")}</dd>
          </div>
        </dl>`;
      case "schedule":
        return html`<dl class="kv">
            ${t.regions.map(
              (r) =>
                html`<div class=${r.id}>
                  <dt>
                    <span class="swatch"></span>${translateText(r.nameKey)}
                  </dt>
                  <dd>${this.localTime(t, r)}</dd>
                </div>`,
            )}
          </dl>
          ${this.lines(t, ["schedule_1", "schedule_2"])}`;
      case "prizes":
        return html`<ul class="lines">
          <li>${k("prize_1", { pool: t.prizePool, share: t.prizeShare })}</li>
          <li>
            ${k("prize_2", {
              a: t.plutPlacements[0],
              b: t.plutPlacements[1],
              c: t.plutPlacements[2],
            })}
          </li>
          <li>${k("prize_3")}</li>
          <li>${k("prize_4")}</li>
        </ul>`;
      case "settings": {
        const min = (n: number) => k("minutes", { min: n });
        const rows: [string, number, number][] = [
          ["set_length", 30, 20],
          ["set_immunity", 1, 2],
          ["set_overtime", 15, 10],
        ];
        return html`<p>${k("settings_all")}</p>
          <table class="cmp">
            <thead>
              <tr>
                <th></th>
                <th>${k("col_opening")}</th>
                <th>${k("col_other")}</th>
              </tr>
            </thead>
            <tbody>
              ${rows.map(
                ([key, a, b]) =>
                  html`<tr>
                    <th>${k(key)}</th>
                    <td>${min(a)}</td>
                    <td>${min(b)}</td>
                  </tr>`,
              )}
            </tbody>
          </table>`;
      }
      case "rules":
        return this.lines(t, ["rule_1", "rule_2", "rule_3", "rule_4"]);
      case "maps":
        return html`<dl class="kv">
          ${t.regions.map(
            (r) =>
              html`<div class=${r.id}>
                <dt><span class="swatch"></span>${translateText(r.nameKey)}</dt>
                <dd>
                  ${r.maps.map((m) => translateText(`map.${m}`)).join(", ")}
                </dd>
              </div>`,
          )}
          <div class="all">
            <dt><span class="swatch"></span>${k("maps_special")}</dt>
            <dd>
              ${t.specialMaps.map((m) => translateText(`map.${m}`)).join(", ")}
            </dd>
          </div>
        </dl>`;
      case "registration":
        return html`<ul class="lines">
          <li>
            ${
              t.registrationOpen
                ? k("reg_open")
                : k("reg_closed", {
                    date: this.formatDate(isoDate(t.registrationClosedOn)),
                    count: t.teamCount,
                  })
            }
          </li>
          <li>${k("reg_roster")}</li>
        </ul>`;
    }
  }

  render() {
    const t = this.selected;
    return html`<div class="backdrop" @click=${() => this.remove()}></div>
      <div
        class="panel"
        role="dialog"
        aria-modal="true"
        tabindex="-1"
        aria-label=${t ? this.k(t, "short_name") : g("title")}
        dir=${textDirection()}
      >
        <header>
          ${
            t
              ? html`<button
                    class="icon-btn"
                    @click=${() => this.back()}
                    aria-label=${g("back")}
                    title=${g("back")}
                  >
                    <span class="arw back">${icon("arrow")}</span>
                  </button>
                  <h1 class="hdr-title info">
                    ${this.statusBadge(t.status)}
                    <span class="hdr-name">${this.k(t, "short_name")}</span>
                  </h1>`
              : html`<h1 class="hdr-title">${icon("trophy")}${g("title")}</h1>`
          }
          <button
            class="icon-btn"
            @click=${() => this.remove()}
            aria-label=${g("close")}
          >
            ${icon("x")}
          </button>
        </header>
        <div class="body">${t ? this.renderInfo(t) : this.renderList()}</div>
      </div>`;
  }

  static styles = css`
    .matches-area {
      margin: 16px 0;
    }
    :host {
      --blue: #0084d1;
      --aqua: #3fa9f5;
      --cyan: #7dd3fc;
      --surface: #0a1322;
      --card: rgb(255 255 255 / 0.04);
      --card-2: rgb(255 255 255 / 0.07);
      --line: rgb(255 255 255 / 0.09);
      --line-2: rgb(255 255 255 / 0.16);
      --text: rgb(255 255 255 / 0.92);
      --muted: rgb(255 255 255 / 0.6);
      --emea: #3fa9f5;
      --na: #f97316;
      --apac: #34d399;
      --ir: #c084fc;
      --all: #facc15;
      --live: #ef4444;
      --gold: #facc15;
      --good: #86efac;
      --ease: cubic-bezier(0.2, 0.8, 0.2, 1);
      position: fixed;
      inset: 0;
      z-index: 100000;
      display: grid;
      place-items: center;
      font-family: Inter, Arial, sans-serif;
      color: var(--text);
    }
    *,
    *::before,
    *::after {
      box-sizing: border-box;
    }
    button {
      font: inherit;
      color: inherit;
    }
    p,
    h1,
    h2,
    h3,
    h4,
    ul,
    ol,
    dl,
    dd {
      margin: 0;
      padding: 0;
    }
    ul,
    ol {
      list-style: none;
    }
    :focus-visible {
      outline: 2px solid var(--cyan);
      outline-offset: 2px;
    }
    .ic {
      width: 1em;
      height: 1em;
      flex-shrink: 0;
      fill: none;
      stroke: currentColor;
      stroke-width: 1.9;
      stroke-linecap: round;
      stroke-linejoin: round;
      vertical-align: -0.125em;
    }
    .muted {
      color: var(--muted);
    }
    .swatch {
      display: inline-block;
      width: 10px;
      height: 10px;
      border-radius: 3px;
      background: var(--c, var(--aqua));
      flex-shrink: 0;
    }
    .emea {
      --c: var(--emea);
    }
    .na {
      --c: var(--na);
    }
    .apac {
      --c: var(--apac);
    }
    .ir {
      --c: var(--ir);
    }
    .all {
      --c: var(--all);
    }

    /* Frame */
    .backdrop {
      position: absolute;
      inset: 0;
      background: rgb(2 6 15 / 0.7);
      backdrop-filter: blur(8px);
      -webkit-backdrop-filter: blur(8px);
      animation: fade 0.3s var(--ease);
    }
    .panel {
      position: relative;
      display: flex;
      flex-direction: column;
      width: min(920px, calc(100vw - 32px));
      height: min(860px, calc(100dvh - 32px));
      background:
        radial-gradient(
          70% 40% at 50% 0%,
          rgb(0 132 209 / 0.12),
          transparent 70%
        ),
        linear-gradient(180deg, #0c172a, var(--surface) 40%);
      border: 1px solid var(--line);
      border-radius: 20px;
      box-shadow: 0 30px 80px rgb(0 0 0 / 0.6);
      overflow: hidden;
      animation: panel-in 0.35s var(--ease);
    }
    .panel:focus {
      outline: none;
    }
    header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 20px;
      border-bottom: 1px solid var(--line);
    }
    .hdr-title {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      font-size: 15px;
      font-weight: 800;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      color: rgb(255 255 255 / 0.8);
    }
    .hdr-title .ic {
      color: var(--gold);
      font-size: 18px;
    }
    .hdr-title.info {
      flex: 1;
      min-width: 0;
      gap: 12px;
      font-size: 17px;
      letter-spacing: 0;
      text-transform: none;
      color: #fff;
    }
    .hdr-name {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .icon-btn,
    .ghost {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      height: 38px;
      min-width: 38px;
      padding: 0 14px;
      border-radius: 10px;
      border: 1px solid var(--line);
      background: var(--card);
      color: rgb(255 255 255 / 0.85);
      font-size: 14px;
      font-weight: 700;
      cursor: pointer;
      transition: background 0.2s var(--ease);
    }
    .icon-btn {
      padding: 0;
      font-size: 18px;
    }
    .icon-btn:hover,
    .ghost:hover {
      background: rgb(255 255 255 / 0.1);
      color: #fff;
    }
    .arw {
      display: inline-flex;
    }
    .arw.back {
      transform: scaleX(-1);
    }
    [dir="rtl"] .arw {
      transform: scaleX(-1);
    }
    [dir="rtl"] .arw.back {
      transform: none;
    }
    [dir="rtl"] .chev {
      transform: scaleX(-1);
    }
    .body {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      overflow-x: hidden;
      padding: 24px 28px 32px;
      scrollbar-width: thin;
      scrollbar-color: rgb(255 255 255 / 0.15) transparent;
    }
    .pane {
      display: flex;
      flex-direction: column;
      gap: 20px;
      max-width: 760px;
      margin: 0 auto;
      animation: pane-in 0.3s var(--ease);
    }
    .empty {
      padding: 20px;
      border-radius: 14px;
      border: 1px dashed var(--line);
      color: var(--muted);
      font-size: 15px;
      text-align: center;
    }
    .label {
      display: block;
      font-size: 12px;
      font-weight: 800;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: var(--muted);
    }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 10px;
      height: 48px;
      padding: 0 26px;
      border: 0;
      border-radius: 12px;
      background: linear-gradient(180deg, #1597e6, var(--blue));
      color: #fff;
      font-size: 15px;
      font-weight: 800;
      letter-spacing: 0.04em;
      text-decoration: none;
      cursor: pointer;
      box-shadow: 0 6px 20px rgb(0 132 209 / 0.3);
      transition: filter 0.2s var(--ease);
    }
    .btn:hover {
      filter: brightness(1.12);
    }
    .btn.small {
      height: 40px;
      padding: 0 18px;
      font-size: 14px;
    }
    .ext {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      align-self: center;
      color: var(--cyan);
      font-size: 14px;
      font-weight: 700;
      text-decoration: none;
    }
    .ext:hover {
      text-decoration: underline;
    }

    /* Status pill */
    .dot {
      position: relative;
      display: inline-block;
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--live);
    }
    .dot::after {
      content: "";
      position: absolute;
      inset: 0;
      border-radius: 50%;
      background: var(--live);
      animation: pulse 2s var(--ease) infinite;
    }
    .status {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 26px;
      padding: 0 12px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 800;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      background: rgb(255 255 255 / 0.08);
      border: 1px solid var(--line);
    }
    .status.live {
      background: rgb(239 68 68 / 0.14);
      border-color: rgb(239 68 68 / 0.45);
      color: #fecaca;
    }

    /* Crest */
    .crest {
      flex-shrink: 0;
      width: 44px;
      height: 50px;
      filter: drop-shadow(0 0 10px rgb(63 169 245 / 0.35));
    }
    .crest.lg {
      width: 64px;
      height: 72px;
    }

    /* List: one calm glowing card */
    .pane.list {
      max-width: 560px;
      padding-top: clamp(8px, 5vh, 56px);
    }
    .group-title {
      margin-top: 12px;
      font-size: 13px;
      font-weight: 800;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      text-align: center;
      color: var(--muted);
    }
    .glow-frame {
      position: relative;
      isolation: isolate;
      display: block;
      width: 100%;
      overflow: hidden;
      padding: 1.5px;
      border: 0;
      border-radius: 22px;
      background: rgb(125 211 252 / 0.16);
      box-shadow:
        0 0 0 1px rgb(63 169 245 / 0.12),
        0 0 36px rgb(63 169 245 / 0.16);
      cursor: pointer;
      text-align: center;
      transition: transform 0.25s var(--ease);
    }
    .glow-frame:hover {
      transform: translateY(-2px);
    }
    .frame-spin {
      position: absolute;
      inset: 0;
      z-index: -1;
      container-type: size;
      pointer-events: none;
    }
    .frame-spin::before {
      content: "";
      position: absolute;
      left: 50%;
      top: 50%;
      width: calc(100cqw + 100cqh);
      aspect-ratio: 1;
      background: conic-gradient(
        from 0deg,
        transparent 0 10%,
        rgb(63 169 245 / 0.75) 20%,
        transparent 32% 58%,
        rgb(250 204 21 / 0.6) 70%,
        transparent 80%
      );
      transform: translate(-50%, -50%);
      animation: spin 14s linear infinite;
    }
    .t-inner {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 18px;
      padding: 32px 28px 30px;
      border-radius: 20.5px;
      background:
        radial-gradient(
          90% 60% at 50% 0%,
          rgb(0 132 209 / 0.22),
          transparent 70%
        ),
        linear-gradient(170deg, #13243f, #0a1424 75%);
    }
    .t-name {
      font-size: 26px;
      font-weight: 900;
      line-height: 1.2;
      color: #fff;
      text-wrap: balance;
    }
    .facts {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      width: 100%;
      border-top: 1px solid var(--line);
      border-bottom: 1px solid var(--line);
    }
    .fact {
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      gap: 6px;
      padding: 16px 6px;
    }
    .fact + .fact {
      border-inline-start: 1px solid var(--line);
    }
    .lbl-short {
      display: none;
    }
    .fact-label {
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      color: var(--muted);
    }
    .fact-value {
      font-size: 20px;
      font-weight: 800;
      color: #fff;
    }
    .fact:first-child .fact-value {
      color: var(--gold);
    }

    /* Info page: tabs stay on top while the page scrolls */
    .tabs-bar {
      position: sticky;
      top: -24px;
      z-index: 3;
      margin: -24px -28px 20px;
      padding: 16px 28px 12px;
      background: #0b1628;
      box-shadow: 0 12px 14px -12px rgb(0 0 0 / 0.7);
    }
    .tabs {
      display: flex;
      gap: 4px;
      max-width: 760px;
      margin: 0 auto;
      padding: 4px;
      border-radius: 14px;
      background: rgb(255 255 255 / 0.04);
      border: 1px solid var(--line);
      overflow-x: auto;
      scrollbar-width: none;
    }
    .tabs::-webkit-scrollbar {
      display: none;
    }
    .tabs button {
      flex: 1 0 auto;
      height: 42px;
      padding: 0 14px;
      border: 0;
      border-radius: 10px;
      background: transparent;
      color: var(--muted);
      font-size: 15px;
      font-weight: 700;
      cursor: pointer;
      white-space: nowrap;
      transition:
        background 0.2s var(--ease),
        color 0.2s var(--ease);
    }
    .tabs button:hover {
      color: #fff;
    }
    .tabs button.active {
      background: rgb(63 169 245 / 0.18);
      color: #fff;
    }

    /* Overview */
    .lead {
      font-size: 17px;
      line-height: 1.55;
      color: rgb(255 255 255 / 0.85);
    }
    .next-card {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 12px;
      padding: 24px;
      border-radius: 18px;
      border: 1px solid rgb(63 169 245 / 0.35);
      background:
        radial-gradient(
          80% 80% at 100% 0%,
          rgb(0 132 209 / 0.2),
          transparent 70%
        ),
        var(--card);
      box-shadow: 0 0 30px rgb(63 169 245 / 0.1);
    }
    .big-date {
      font-size: 34px;
      font-weight: 900;
      line-height: 1.1;
      color: #fff;
    }
    .next-list {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .next-list li {
      display: flex;
      align-items: flex-start;
      gap: 12px;
      font-size: 17px;
    }
    .next-list .swatch {
      margin-top: 6px;
    }
    .next-text {
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .next-text .muted {
      font-size: 14px;
      line-height: 1.4;
    }
    .next-list li.done-note {
      font-size: 14px;
      line-height: 1.4;
      color: var(--muted);
    }
    .then {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 15px;
      color: var(--muted);
    }
    .then .ic {
      color: var(--gold);
    }
    .next-card .btn {
      margin-top: 6px;
    }
    .prize-row {
      display: flex;
      align-items: center;
      gap: 16px;
      padding: 20px 24px;
      border-radius: 18px;
      border: 1px solid rgb(250 204 21 / 0.3);
      background: rgb(250 204 21 / 0.05);
    }
    .prize-row > span:last-child {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      column-gap: 12px;
      row-gap: 2px;
      font-size: 15px;
    }
    .prize-row .label {
      flex-basis: 100%;
    }
    .prize-ic {
      display: grid;
      place-items: center;
      width: 48px;
      height: 48px;
      border-radius: 14px;
      background: rgb(250 204 21 / 0.12);
      color: var(--gold);
      font-size: 24px;
      flex-shrink: 0;
    }
    .prize-amount {
      font-size: 28px;
      font-weight: 900;
      color: var(--gold);
    }

    /* Bracket */
    .gf {
      padding: 20px;
      border-radius: 18px;
      border: 1px solid rgb(250 204 21 / 0.3);
      background: rgb(250 204 21 / 0.04);
    }
    .gf-head {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      justify-content: space-between;
      gap: 6px 12px;
      margin-bottom: 14px;
      font-size: 14px;
    }
    .gf-title {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font-size: 18px;
      font-weight: 900;
      color: var(--gold);
    }
    .gf-slots {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 10px;
    }
    .gf-slot {
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-width: 0;
      padding: 12px;
      border-radius: 12px;
      border: 1px dashed var(--line-2);
      background: rgb(0 0 0 / 0.15);
    }
    .gf-slot.won {
      border: 1px solid rgb(250 204 21 / 0.6);
      background: rgb(250 204 21 / 0.08);
    }
    .gf-id {
      font-size: 12px;
      font-weight: 800;
      letter-spacing: 0.08em;
      color: var(--c);
    }
    .gf-team {
      font-size: 20px;
      font-weight: 900;
      color: var(--muted);
    }
    .gf-slot.won .gf-team {
      color: #fff;
    }
    .gf-from {
      font-size: 13px;
      color: var(--muted);
    }
    .champ {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-top: 14px;
      font-size: 16px;
      color: var(--gold);
    }
    .res-region,
    .team-region {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    h4 {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 16px;
      font-weight: 800;
      color: #fff;
    }
    h4 .muted {
      font-size: 14px;
      font-weight: 600;
    }
    .done-ic {
      display: inline-flex;
      margin-top: 3px;
      color: var(--good);
    }
    .next-chip {
      display: inline-flex;
      align-self: flex-start;
      align-items: center;
      height: 22px;
      padding: 0 9px;
      border-radius: 999px;
      background: var(--cyan);
      color: #04263d;
      font-size: 11px;
      font-weight: 900;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      white-space: nowrap;
    }
    .pills {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .tag {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-height: 30px;
      padding: 0 10px;
      border-radius: 8px;
      background: var(--card-2);
      border: 1px solid var(--line);
      font-size: 14px;
      font-weight: 700;
      white-space: nowrap;
    }
    .tag.open {
      color: var(--muted);
      border-style: dashed;
    }
    .tag.win {
      border-color: rgb(134 239 172 / 0.6);
      background: rgb(134 239 172 / 0.12);
      color: var(--good);
    }
    .wins {
      min-width: 18px;
      padding: 0 5px;
      border-radius: 5px;
      background: rgb(0 0 0 / 0.3);
      font-size: 12px;
      text-align: center;
      color: rgb(255 255 255 / 0.85);
    }

    /* Results */
    .filters {
      display: flex;
      gap: 8px;
      overflow-x: auto;
      scrollbar-width: none;
    }
    .filters::-webkit-scrollbar {
      display: none;
    }
    .filter {
      display: inline-flex;
      align-items: center;
      height: 38px;
      padding: 0 16px;
      border-radius: 999px;
      border: 1px solid var(--line);
      background: var(--card);
      color: var(--muted);
      font-size: 14px;
      font-weight: 700;
      white-space: nowrap;
      flex-shrink: 0;
      cursor: pointer;
    }
    .filter[aria-pressed="true"] {
      border-color: var(--c, var(--aqua));
      background: rgb(255 255 255 / 0.08);
      color: #fff;
    }
    details {
      border-radius: 14px;
      border: 1px solid var(--line);
      background: var(--card);
    }
    .res-next {
      display: flex;
      flex-direction: column;
      gap: 12px;
      padding: 14px 16px;
      border-radius: 14px;
      border: 1px solid rgb(63 169 245 / 0.35);
      background: rgb(63 169 245 / 0.06);
      font-size: 15px;
      color: rgb(255 255 255 / 0.85);
    }
    .res-next.done {
      flex-direction: row;
      align-items: flex-start;
      gap: 10px;
      border-color: var(--line);
      background: var(--card);
      color: var(--muted);
    }
    .res-next.done .done-ic {
      margin-top: 2px;
    }
    .res-next-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px 12px;
    }
    .res-next-head b {
      font-size: 16px;
      color: #fff;
    }
    summary {
      display: flex;
      align-items: center;
      gap: 12px;
      min-height: 56px;
      padding: 10px 16px;
      cursor: pointer;
      list-style: none;
    }
    summary::-webkit-details-marker {
      display: none;
    }
    .chev {
      display: inline-flex;
      margin-inline-start: auto;
      color: var(--muted);
      transition: transform 0.2s var(--ease);
    }
    details[open] > summary .chev {
      transform: rotate(90deg);
    }
    .res-ic {
      display: grid;
      place-items: center;
      width: 22px;
      height: 22px;
      border-radius: 50%;
      border: 2px solid var(--line-2);
      flex-shrink: 0;
      font-size: 13px;
    }
    .res .res-ic {
      border-color: var(--good);
      color: var(--good);
    }
    .res-main {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
      font-size: 15px;
    }
    .res-main .muted {
      font-size: 13px;
    }
    .res-body {
      display: flex;
      flex-direction: column;
      gap: 14px;
      padding: 4px 16px 16px;
    }
    .match {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .match-name {
      font-size: 13px;
      font-weight: 700;
      color: var(--muted);
    }
    .note {
      font-size: 13px;
      line-height: 1.5;
      color: var(--muted);
    }
    .note.center {
      text-align: center;
    }

    /* Teams */
    .team-tools {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .search {
      display: flex;
      align-items: center;
      gap: 10px;
      height: 48px;
      padding: 0 16px;
      border-radius: 12px;
      border: 1px solid var(--line-2);
      background: rgb(0 0 0 / 0.2);
      color: var(--muted);
      font-size: 18px;
    }
    .search input {
      flex: 1;
      min-width: 0;
      border: 0;
      background: transparent;
      color: #fff;
      font: inherit;
      font-size: 16px;
      outline: none;
    }
    .search:focus-within {
      border-color: var(--cyan);
    }
    .team-list {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 8px;
    }
    .team-list li {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      min-height: 48px;
      padding: 8px 14px;
      border-radius: 12px;
      border: 1px solid var(--line);
      background: var(--card);
    }
    .team-list li.out {
      background: transparent;
    }
    .team-list li.out .team-name b {
      color: rgb(255 255 255 / 0.6);
    }
    .team-name {
      display: flex;
      align-items: baseline;
      gap: 8px;
      min-width: 0;
      font-size: 15px;
    }
    .team-name .muted {
      overflow: hidden;
      font-size: 13px;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .st {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      flex-shrink: 0;
      font-size: 13px;
      font-weight: 700;
      white-space: nowrap;
    }
    .st-gf {
      color: var(--gold);
    }
    .st-go {
      color: var(--cyan);
    }
    .st-out {
      color: rgb(255 255 255 / 0.45);
      font-weight: 600;
    }

    /* Info tab */
    .sections {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .sec summary {
      font-size: 16px;
    }
    .sec-body {
      display: flex;
      flex-direction: column;
      gap: 12px;
      padding: 0 18px 18px;
      font-size: 15px;
      line-height: 1.55;
    }
    .lines {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .lines li {
      position: relative;
      padding-inline-start: 18px;
    }
    .lines li::before {
      content: "";
      position: absolute;
      top: 0.65em;
      inset-inline-start: 2px;
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--aqua);
    }
    .kv {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .kv > div {
      display: grid;
      grid-template-columns: 170px 1fr;
      gap: 12px;
    }
    .kv dt {
      display: flex;
      align-items: center;
      gap: 8px;
      align-self: start;
      font-weight: 700;
      line-height: 1.55;
    }
    .kv dt .swatch {
      margin-top: 1px;
    }
    .kv dd {
      color: rgb(255 255 255 / 0.8);
    }
    .cmp {
      border-collapse: collapse;
      font-size: 14px;
    }
    .cmp th,
    .cmp td {
      padding: 8px 14px 8px 0;
      text-align: start;
      border-bottom: 1px solid var(--line);
    }
    .cmp thead th {
      font-size: 12px;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--muted);
    }
    .updates {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 12px;
      margin-top: 8px;
      text-align: center;
      font-size: 14px;
      line-height: 1.5;
    }
    .links {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: center;
      gap: 16px;
    }

    /* Bracket tree */
    .pane.tree-pane {
      max-width: 960px;
    }
    .tree-top {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px 16px;
    }
    .legend {
      display: flex;
      flex-wrap: wrap;
      gap: 6px 14px;
      font-size: 12px;
      color: var(--muted);
    }
    .legend span {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .lg {
      width: 22px;
      height: 0;
      border-top: 2px solid rgb(255 255 255 / 0.45);
    }
    .lg.pending {
      border-top: 2px dashed rgb(255 255 255 / 0.3);
    }
    .lg.gold {
      border-top-color: var(--gold);
    }
    .tree {
      overflow-x: auto;
      margin: 0 -8px;
      padding: 8px;
      scrollbar-width: thin;
      scrollbar-color: rgb(255 255 255 / 0.2) transparent;
    }
    .bk-grid {
      --phone: 0;
      position: relative;
      display: grid;
      grid-template-columns:
        minmax(0, 0.85fr) minmax(0, 1fr) minmax(0, 1.1fr) minmax(0, 0.95fr)
        minmax(0, 0.62fr);
      column-gap: 30px;
      row-gap: 14px;
      align-items: center;
      min-width: 780px;
    }
    .bk-grid > :not(.wires) {
      grid-column: var(--c);
      grid-row: var(--r) / span var(--s, 1);
    }
    .wires {
      position: absolute;
      inset: 0;
      z-index: 0;
      overflow: visible;
      pointer-events: none;
    }
    .w {
      fill: none;
      stroke: rgb(255 255 255 / 0.4);
      stroke-width: 2;
      stroke-linecap: round;
      transition:
        stroke 0.25s var(--ease),
        opacity 0.25s var(--ease);
    }
    .w.pending {
      stroke: rgb(255 255 255 / 0.24);
      stroke-dasharray: 5 6;
    }
    .w.gold {
      stroke: var(--gold);
    }
    .wd {
      fill: rgb(255 255 255 / 0.55);
      transition: opacity 0.25s var(--ease);
    }
    .wd.pending {
      fill: rgb(255 255 255 / 0.3);
    }
    .wd.gold {
      fill: var(--gold);
    }
    .wires.focus .w,
    .wires.focus .wd {
      opacity: 0.25;
    }
    .wires.focus .w.hl,
    .wires.focus .wd.hl {
      opacity: 1;
    }
    .wires.focus .w.hl:not(.gold) {
      stroke: var(--aqua);
    }
    .bk-head {
      display: flex;
      flex-direction: column;
      gap: 3px;
      align-self: stretch;
      padding-bottom: 6px;
      border-bottom: 1px solid var(--line);
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      color: rgb(255 255 255 / 0.55);
      --r: 1;
    }
    .bk-head small {
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.02em;
      text-transform: none;
      color: rgb(255 255 255 / 0.4);
    }
    .bk-grid > .gf-bg {
      grid-column: 4;
      grid-row: 2 / span 5;
      align-self: stretch;
      margin: -10px -12px;
      border-radius: 16px;
      border: 1px dashed rgb(250 204 21 / 0.3);
      background: linear-gradient(
        180deg,
        rgb(250 204 21 / 0.07),
        rgb(250 204 21 / 0.02)
      );
    }
    .bk-grid > .gf-ph {
      display: none;
    }
    .lane {
      --c: 1;
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 10px 12px;
      border-radius: 12px;
      border: 1px dashed var(--line);
      font-size: 12px;
      font-weight: 800;
      letter-spacing: 0.08em;
      text-transform: uppercase;
    }
    .lane.na,
    .lane.apac {
      grid-column: 1;
    }
    .lane .swatch,
    .bm-date .swatch,
    .gfs-id .swatch {
      background: var(--c-region);
    }
    .bm,
    .gfs,
    .lane {
      --c-region: var(--aqua);
    }
    .bm.emea,
    .gfs.emea {
      --c-region: var(--emea);
    }
    .bm.na,
    .lane.na {
      --c-region: var(--na);
    }
    .bm.apac,
    .gfs.apac,
    .lane.apac {
      --c-region: var(--apac);
    }
    .bm.ir,
    .gfs.ir {
      --c-region: var(--ir);
    }
    .bm {
      position: relative;
      z-index: 1;
      display: flex;
      flex-direction: column;
      gap: 7px;
      min-width: 0;
      padding: 10px 12px;
      border-radius: 12px;
      border: 1px solid var(--line);
      border-inline-start: 3px solid var(--c-region);
      background: #101c31;
      transition:
        border-color 0.25s var(--ease),
        box-shadow 0.25s var(--ease);
    }
    .bm:hover {
      border-color: color-mix(in srgb, var(--c-region) 60%, transparent);
      border-inline-start-color: var(--c-region);
    }
    .bm.done {
      background: #0d1729;
    }
    .bm.next {
      border-color: rgb(125 211 252 / 0.55);
      border-inline-start-color: var(--c-region);
      box-shadow:
        0 0 0 1px rgb(63 169 245 / 0.35),
        0 0 22px rgb(63 169 245 / 0.16);
    }
    .bm-top {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 6px;
    }
    .bm-name {
      min-width: 0;
      font-size: 13px;
      font-weight: 800;
      line-height: 1.25;
      overflow-wrap: anywhere;
    }
    .bm-date {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 11.5px;
      font-weight: 600;
      color: rgb(255 255 255 / 0.6);
    }
    .bm-date .swatch {
      width: 8px;
      height: 8px;
    }
    .bst {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      flex-shrink: 0;
      padding: 2px 6px;
      border-radius: 6px;
      border: 1px solid var(--line);
      font-size: 9.5px;
      font-weight: 800;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      white-space: nowrap;
      color: rgb(255 255 255 / 0.55);
    }
    .bst.done {
      color: var(--good);
      border-color: rgb(134 239 172 / 0.35);
      background: rgb(134 239 172 / 0.08);
    }
    .bst.next {
      color: #04263d;
      border-color: transparent;
      background: var(--cyan);
    }
    .teams,
    .sps {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
    }
    .team {
      padding: 2px 6px;
      border-radius: 5px;
      background: rgb(255 255 255 / 0.07);
      border: 1px solid var(--line);
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 0.02em;
    }
    .sp {
      --c-region: #fff;
      display: inline-flex;
      align-items: stretch;
      max-width: 100%;
      overflow: hidden;
      border-radius: 6px;
      border: 1px solid color-mix(in srgb, var(--c-region) 45%, transparent);
      font-size: 11px;
      font-weight: 800;
      white-space: nowrap;
    }
    .sp.emea {
      --c-region: var(--emea);
    }
    .sp.na {
      --c-region: var(--na);
    }
    .sp.apac {
      --c-region: var(--apac);
    }
    .sp.ir {
      --c-region: var(--ir);
    }
    .sp-id {
      padding: 2px 6px;
      background: color-mix(in srgb, var(--c-region) 20%, transparent);
    }
    .sp-team {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      padding: 2px 6px;
      color: rgb(255 255 255 / 0.55);
    }
    .sp.won {
      border-color: rgb(250 204 21 / 0.6);
    }
    .sp.won .sp-team {
      color: #fde68a;
    }
    .tick {
      color: var(--gold);
    }
    .gfs {
      position: relative;
      z-index: 1;
      display: flex;
      flex-direction: column;
      gap: 3px;
      min-width: 0;
      padding: 10px 12px;
      border-radius: 12px;
      border: 1px dashed rgb(255 255 255 / 0.22);
      background: #111b2c;
    }
    .gfs.won {
      border: 1px solid rgb(250 204 21 / 0.65);
      background:
        radial-gradient(
          120% 120% at 0% 0%,
          rgb(250 204 21 / 0.18),
          transparent 70%
        ),
        #15192a;
      box-shadow: 0 0 22px rgb(250 204 21 / 0.12);
    }
    .gfs-id {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 10.5px;
      font-weight: 800;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: color-mix(in srgb, var(--c-region) 80%, white);
    }
    .gfs-team {
      font-size: 17px;
      font-weight: 900;
      line-height: 1.2;
      color: rgb(255 255 255 / 0.7);
      overflow-wrap: anywhere;
    }
    .gfs.won .gfs-team {
      color: #fde68a;
    }
    .gfs-from {
      font-size: 11.5px;
      line-height: 1.35;
      color: var(--muted);
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      align-self: flex-start;
      margin-top: 2px;
      padding: 2px 7px;
      border-radius: 6px;
      background: var(--gold);
      color: #1a1405;
      font-size: 9.5px;
      font-weight: 900;
      letter-spacing: 0.08em;
      text-transform: uppercase;
    }
    .chp {
      position: relative;
      z-index: 1;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 4px;
      padding: 16px 10px;
      border-radius: 16px;
      border: 1px solid rgb(250 204 21 / 0.45);
      background:
        radial-gradient(
          90% 80% at 50% 0%,
          rgb(250 204 21 / 0.2),
          transparent 75%
        ),
        #15192a;
      text-align: center;
    }
    .chp-crown {
      font-size: 32px;
      color: var(--gold);
    }
    .chp-label {
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      color: #fde68a;
    }
    .chp-team {
      font-size: 14px;
      font-weight: 800;
      color: rgb(255 255 255 / 0.8);
    }
    .chp.won .chp-team {
      font-size: 18px;
      color: #fde68a;
    }
    .chp-date {
      font-size: 11px;
      color: var(--muted);
    }
    .tree-more {
      align-self: flex-start;
    }

    /* Wide screens: a wider panel. */
    @media (min-width: 1200px) {
      .panel {
        width: min(1080px, calc(100vw - 32px));
      }
      .pane:not(.list),
      .tabs {
        max-width: 960px;
      }
    }

    /* Phones: full screen, one column. */
    @media (max-width: 640px) {
      .panel {
        width: 100vw;
        height: 100dvh;
        border: 0;
        border-radius: 0;
      }
      header {
        padding: 10px 16px;
      }
      .body {
        padding: 18px 16px 28px;
      }
      .pane {
        gap: 16px;
      }
      .t-inner {
        padding: 26px 18px 22px;
        gap: 16px;
      }
      .t-name {
        font-size: 22px;
      }
      .fact-label {
        font-size: 11px;
        letter-spacing: 0.06em;
      }
      .lbl-long {
        display: none;
      }
      .lbl-short {
        display: inline;
      }
      .fact-value {
        font-size: 17px;
      }
      .btn {
        width: 100%;
      }
      .links .btn {
        width: auto;
      }
      header {
        gap: 8px;
      }
      .hdr-title.info {
        gap: 8px;
        font-size: 15px;
      }
      .hdr-title.info .status {
        height: 22px;
        padding: 0 8px;
        gap: 5px;
        font-size: 11px;
        letter-spacing: 0.08em;
      }
      .tabs-bar {
        top: -18px;
        margin: -18px -16px 16px;
        padding: 12px 16px 10px;
      }
      .tabs {
        gap: 2px;
      }
      .tabs button {
        flex: 1 1 auto;
        padding: 0 4px;
        font-size: 13.5px;
      }
      .lead {
        font-size: 16px;
      }
      .next-card {
        padding: 20px;
      }
      .big-date {
        font-size: 30px;
      }
      .next-list li {
        font-size: 16px;
      }
      .prize-row {
        padding: 18px;
      }
      .gf-slots {
        grid-template-columns: 1fr 1fr;
      }
      .team-list {
        grid-template-columns: 1fr;
      }
      .filter {
        padding: 0 12px;
      }
      .kv > div {
        grid-template-columns: 1fr;
        gap: 2px;
      }
      .cmp th,
      .cmp td {
        padding-inline-end: 10px;
      }
    }

    /* Bracket tree, stacked: rows flow top to bottom into the Grand Final. */
    @media (max-width: 899px) {
      .tree {
        overflow: visible;
        margin: 0;
        padding: 0;
      }
      .bk-grid {
        --phone: 1;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        column-gap: 10px;
        row-gap: 26px;
        align-items: stretch;
        min-width: 0;
      }
      .bk-grid > :not(.wires) {
        grid-column: var(--pc) / span var(--ps);
        grid-row: var(--pr);
      }
      .bk-grid > .bk-head,
      .bk-grid > .lane {
        display: none;
      }
      .bk-grid > .gf-bg {
        grid-column: 1 / -1;
        grid-row: 6 / span 3;
        margin: -10px -6px -10px;
      }
      .bk-grid > .gf-ph {
        grid-column: 1 / -1;
        grid-row: 6;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 4px 8px;
        margin-bottom: -14px;
        font-size: 14px;
        font-weight: 900;
        color: var(--gold);
      }
      .gf-ph small {
        font-size: 12px;
        font-weight: 600;
        color: var(--muted);
      }
      .gfs {
        padding: 8px 6px;
        align-items: center;
        text-align: center;
      }
      .gfs-id {
        font-size: 9px;
        letter-spacing: 0.04em;
        flex-wrap: wrap;
        justify-content: center;
        gap: 4px;
      }
      .gfs-id .swatch {
        display: none;
      }
      .gfs-team {
        font-size: 15px;
      }
      .gfs-from {
        font-size: 10px;
      }
      .badge {
        align-self: center;
        padding: 2px 5px;
        font-size: 8.5px;
        letter-spacing: 0.04em;
      }
      .chp {
        flex-direction: row;
        flex-wrap: wrap;
        justify-content: center;
        column-gap: 10px;
        padding: 12px;
      }
      .chp-crown {
        font-size: 26px;
      }
    }

    @keyframes fade {
      from {
        opacity: 0;
      }
    }
    @keyframes panel-in {
      from {
        opacity: 0;
        transform: translateY(10px) scale(0.985);
      }
    }
    @keyframes pane-in {
      from {
        opacity: 0;
        transform: translateY(4px);
      }
    }
    @keyframes spin {
      to {
        transform: translate(-50%, -50%) rotate(1turn);
      }
    }
    @keyframes pulse {
      0% {
        transform: scale(1);
        opacity: 0.8;
      }
      100% {
        transform: scale(2.6);
        opacity: 0;
      }
    }

    @media (prefers-reduced-motion: reduce) {
      .backdrop,
      .panel,
      .pane,
      .dot::after,
      .frame-spin::before {
        animation: none !important;
      }
      .frame-spin::before {
        transform: translate(-50%, -50%) rotate(35deg);
      }
      .glow-frame:hover {
        transform: none;
      }
    }

    @media (forced-colors: active) {
      .res-ic,
      .swatch {
        forced-color-adjust: none;
      }
    }
  `;
}

/** Opens the Tournaments page (one at a time), optionally on a tournament. */
export function openTournaments(id?: string, match?: string | null): void {
  let page = document.querySelector("tournaments-page");
  if (!page) {
    page = document.createElement("tournaments-page");
    document.body.appendChild(page);
  }
  if (id) {
    const p = page;
    void p.updateComplete.then(() => p.showTournament(id, match ?? null));
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "tournaments-page": TournamentsPage;
  }
}
