import { css, html, LitElement, nothing, svg, TemplateResult } from "lit";
import { customElement, query, state } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
import { getCurrentLanguage, textDirection, translateText } from "../Translate";
import {
  Bracket,
  BracketMatchId,
  groupTournaments,
  isoDate,
  MatchResult,
  matchDayToday,
  RegionId,
  RegisteredTeam,
  SlotId,
  stageDates,
  stageFinished,
  stageToday,
  Tournament,
  TournamentStage,
  TournamentStatus,
  teamStanding,
  tournamentById,
  tournamentStartDate,
  tournamentWeek,
} from "./Tournaments";

type Tab =
  | "overview"
  | "bracket"
  | "results"
  | "teams"
  | "format"
  | "rules"
  | "schedule"
  | "maps"
  | "registration"
  | "prizes";

const TABS: readonly Tab[] = [
  "overview",
  "bracket",
  "results",
  "teams",
  "format",
  "rules",
  "schedule",
  "maps",
  "registration",
  "prizes",
];

/**
 * Where each bracket card sits: [column, first row, rows spanned]. Row 1 is
 * the column headers. Columns: opening, qualifying, finals + playoff, Grand
 * Final, champion.
 */
const BRACKET_LAYOUT: Record<
  BracketMatchId | SlotId,
  [number, number, number]
> = {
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
  // Places that never sit in the Grand Final column.
  EMEA3: [0, 0, 0],
  NA1: [0, 0, 0],
  NA2: [0, 0, 0],
  NA3: [0, 0, 0],
};

/** Match formats, as keys of their badge/name/text strings. */
type Fmt = "match" | "sd" | "ft2w" | "ft2wp" | "ft2wpp" | "bo3";

/** Where an outcome line sends teams: Grand Final, playoff, on, out, note. */
type Out = "gf" | "po" | "adv" | "out" | "info";

interface FormatStep {
  /** Key stem, e.g. "emea_opening" → emea_opening_name / _field / _o1 … */
  id: string;
  fmts: readonly Fmt[];
  note?: boolean;
  outs: readonly Out[];
}

/** Each region's path through the format (updated handbook). */
const FORMAT_STEPS: Record<RegionId, readonly FormatStep[]> = {
  emea: [
    { id: "emea_opening", fmts: ["match"], outs: ["adv", "adv"] },
    { id: "emea_elite", fmts: ["ft2w"], outs: ["gf", "adv"] },
    { id: "emea_cq", fmts: ["sd"], outs: ["adv", "info", "out"] },
    {
      id: "emea_cf",
      fmts: ["ft2wp", "ft2wpp"],
      note: true,
      outs: ["gf", "po"],
    },
  ],
  na: [
    { id: "na_regional", fmts: ["ft2wp"], outs: ["po", "adv"] },
    { id: "na_third", fmts: ["sd"], outs: ["po", "po"] },
  ],
  apac: [
    { id: "apac_rqp", fmts: ["match"], outs: ["adv", "info"] },
    { id: "apac_ft2w", fmts: ["ft2wp"], outs: ["adv", "adv"] },
    { id: "apac_sd", fmts: ["sd"], outs: ["adv"] },
    { id: "apac_finals", fmts: ["ft2w"], outs: ["gf"] },
  ],
};

/** Ft2W+ scenarios: [id, after game n, outcome lines]. */
const SCENARIOS: readonly [string, number, number][] = [
  ["a", 2, 2],
  ["b", 3, 2],
  ["c", 4, 2],
  ["d", 4, 3],
];

// Line icons (24×24, drawn with the current colour). Original artwork.
const ICONS = {
  trophy: svg`<path d="M8 4h8v5a4 4 0 0 1-8 0z"/><path d="M8 6H5.2a3 3 0 0 0 3 4.2M16 6h2.8a3 3 0 0 1-3 4.2"/><path d="M12 13v3.5M9 20.5h6M10 16.5h4v4h-4z"/>`,
  users: svg`<circle cx="9" cy="8.5" r="3.2"/><path d="M3.5 19.5a5.5 5.5 0 0 1 11 0"/><circle cx="17" cy="9.5" r="2.5"/><path d="M15.8 14.3a4.6 4.6 0 0 1 5 4.7"/>`,
  duo: svg`<circle cx="8" cy="8.5" r="2.8"/><circle cx="16" cy="8.5" r="2.8"/><path d="M3 19a5 5 0 0 1 10 0M11 19a5 5 0 0 1 10 0"/>`,
  globe: svg`<circle cx="12" cy="12" r="8.8"/><path d="M3.2 12h17.6M12 3.2c2.6 2.6 3.6 5.6 3.6 8.8s-1 6.2-3.6 8.8c-2.6-2.6-3.6-5.6-3.6-8.8s1-6.2 3.6-8.8z"/>`,
  calendar: svg`<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>`,
  clock: svg`<circle cx="12" cy="12" r="8.8"/><path d="M12 7.2V12l3.2 2"/>`,
  timer: svg`<circle cx="12" cy="13.5" r="7.5"/><path d="M12 9.5v4l2.6 1.6M9.5 2.8h5M18.5 6.5l1.4-1.4"/>`,
  crown: svg`<path d="M3.5 8.5l4.2 3.8L12 6l4.3 6.3 4.2-3.8-1.8 9.5H5.3z"/><path d="M5.5 20.5h13"/>`,
  check: svg`<path d="M5 12.5l4.5 4.5L19 7.5"/>`,
  x: svg`<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>`,
  arrow: svg`<path d="M4.5 12h14M13 6.5l5.5 5.5-5.5 5.5"/>`,
  flag: svg`<path d="M5.5 21V3.8M5.5 4.5h11.5l-2.4 4 2.4 4H5.5"/>`,
  pin: svg`<path d="M12 21s-6.2-5.6-6.2-11a6.2 6.2 0 0 1 12.4 0c0 5.4-6.2 11-6.2 11z"/><circle cx="12" cy="10" r="2.2"/>`,
  star: svg`<path d="M12 3.2l2.7 5.5 6 .9-4.4 4.2 1.1 6-5.4-2.9-5.4 2.9 1.1-6-4.4-4.2 6-.9z"/>`,
  gift: svg`<rect x="3.5" y="8.5" width="17" height="4" rx="1"/><path d="M5 12.5v8h14v-8M12 8.5v12M12 8.5c-1.5-3.8-5.5-4.5-5.5-2s3 2 5.5 2zm0 0c1.5-3.8 5.5-4.5 5.5-2s-3 2-5.5 2z"/>`,
  wallet: svg`<path d="M4 7.5V18a2 2 0 0 0 2 2h14V9.5H6a2 2 0 0 1-2-2zm0 0a2 2 0 0 1 2-2h11.5v4"/><circle cx="16.3" cy="14.8" r="1.1"/>`,
  coin: svg`<circle cx="12" cy="12" r="8.6"/><circle cx="12" cy="12" r="4.6"/><path d="M12 3.4v2M12 18.6v2"/>`,
  lock: svg`<rect x="5" y="10.5" width="14" height="10" rx="2.2"/><path d="M8.2 10.5V8a3.8 3.8 0 0 1 7.6 0v2.5M12 14.5v2.5"/>`,
  mail: svg`<rect x="3" y="5.5" width="18" height="13" rx="2.2"/><path d="M3.8 7.2 12 13l8.2-5.8"/>`,
  chat: svg`<path d="M4.5 5.5h15a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H10l-4.5 3.8V16.5h-1a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1z"/>`,
  shield: svg`<path d="M12 3.2l7.8 2.9v6c0 4.5-3.3 7.9-7.8 8.9-4.5-1-7.8-4.4-7.8-8.9v-6z"/><path d="M8.6 12.2l2.4 2.4 4.4-4.6"/>`,
  ban: svg`<circle cx="12" cy="12" r="8.6"/><path d="M5.9 5.9l12.2 12.2"/>`,
  alert: svg`<path d="M12 3.8l9 15.7H3z"/><path d="M12 10v4.5M12 17.2v.3"/>`,
  eye: svg`<path d="M3.5 3.5l17 17M10.4 6.2A9 9 0 0 1 12 6c5 0 8.8 6 8.8 6a15 15 0 0 1-2.6 3.1M6.4 7.7C4.3 9.3 3.2 12 3.2 12S7 18 12 18c1.4 0 2.6-.4 3.7-1"/>`,
  swap: svg`<path d="M4 8.5h15l-3.5-3.5M20 15.5H5l3.5 3.5"/>`,
  id: svg`<rect x="3" y="5" width="18" height="14" rx="2.2"/><circle cx="8.6" cy="11" r="2"/><path d="M5.6 16a3 3 0 0 1 6 0M14 10h4.2M14 13.5h3"/>`,
  userPlus: svg`<circle cx="9.5" cy="8.5" r="3.3"/><path d="M3.5 19.5a6 6 0 0 1 12 0M18.5 8v6M15.5 11h6"/>`,
  hourglass: svg`<path d="M6.5 3.5h11M6.5 20.5h11M8 3.5v2.8c0 2.2 4 3.5 4 5.7s-4 3.5-4 5.7v2.8M16 3.5v2.8c0 2.2-4 3.5-4 5.7s4 3.5 4 5.7v2.8"/>`,
  plusClock: svg`<path d="M20.5 12a8.5 8.5 0 1 1-4-7.2"/><path d="M12 7.5V12l3 2M19 3v5M16.5 5.5h5"/>`,
  swords: svg`<path d="M4 4l9.5 9.5M4 4h3.5M4 4v3.5M20 4l-9.5 9.5M20 4h-3.5M20 4v3.5M7 14.5l2.5 2.5M17 14.5 14.5 17M6.8 19.6 4.4 17.2M17.2 19.6l2.4-2.4"/>`,
  info: svg`<circle cx="12" cy="12" r="8.6"/><path d="M12 11v5.5M12 7.8v.4"/>`,
  medal: svg`<circle cx="12" cy="15" r="5.2"/><path d="M8.7 11 6.3 3.5h3.9L12 8.2l1.8-4.7h3.9L15.3 11M12 13v4"/>`,
  sparkle: svg`<path d="M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9L12 17.5l-1.9-5.1L5 10.5l5.1-1.9zM18.5 15.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/>`,
  bolt: svg`<path d="M13.2 3 5.5 13.2h6l-1 7.8 8-10.3h-6z"/>`,
  search: svg`<circle cx="10.5" cy="10.5" r="6.3"/><path d="M15.2 15.2 20.5 20.5"/>`,
  layers: svg`<path d="M12 3.5 21 8l-9 4.5L3 8zM3 12.2l9 4.5 9-4.5M3 16.2l9 4.5 9-4.5"/>`,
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

type Cell = string | TemplateResult;

/**
 * Tournaments overlay: a list grouped by status, and an info page per
 * tournament with its format, rules, schedule, maps, registration and prizes.
 */
@customElement("tournaments-page")
export class TournamentsPage extends LitElement {
  @state() private selected: Tournament | null = null;
  @state() private tab: Tab = "overview";
  /** Results tab: region filter, and the bracket stage it was opened from. */
  @state() private resRegion: RegionId | "ir" | "all" = "all";
  @state() private resFocus: BracketMatchId | null = null;
  /** Teams tab: search text and the tag of the expanded team. */
  @state() private teamQuery = "";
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
    this.wireObserver?.disconnect();
    this.wireObserver = undefined;
    this.wiredGrid = null;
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
        "button:not([disabled]):not([tabindex='-1']), a[href], [tabindex]:not([tabindex='-1'])",
      ),
    ];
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

  /** Opens a tournament's info page directly. */
  showTournament(id: string) {
    const t = tournamentById(id);
    if (t) this.open(t);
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
    this.tab = "overview";
    this.body?.scrollTo({ top: 0 });
    this.refocus();
  }

  private back() {
    this.selected = null;
    this.body?.scrollTo({ top: 0 });
    this.refocus();
  }

  private setTab(tab: Tab, e: Event) {
    this.tab = tab;
    this.resFocus = null;
    this.body?.scrollTo({ top: 0 });
    (e.currentTarget as HTMLElement).scrollIntoView({
      block: "nearest",
      inline: "nearest",
      behavior: "smooth",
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
        year: "numeric",
      }).format(d);
    } catch {
      return d.toDateString();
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
      class="crest crest-${size}"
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
        d="M32 10.5 51.5 17v17c0 12.6-8 22-19.5 27-11.5-5-19.5-14.4-19.5-27V17z"
        fill="none"
        stroke="rgb(255 255 255 / 0.12)"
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
      <path
        d="M23 47.5l6 5.5M41 47.5l-6 5.5"
        stroke="#3fa9f5"
        stroke-width="3"
        stroke-linecap="round"
      />
    </svg>`;
  }

  private chip(name: IconName, label: Cell, cls = "") {
    return html`<span class="chip ${cls}">${icon(name)}${label}</span>`;
  }

  private chips(t: Tournament) {
    return html`<div class="chips">
      ${this.chip("trophy", g("prize_pool_chip", { amount: t.prizePool }), "gold")}
      ${this.chip("users", g("teams_count", { count: t.teamCount }))}
      ${this.chip("duo", g(`mode_${t.mode}`))}
      ${this.chip("globe", g("regions_count", { count: t.regions.length }))}
      ${
        t.status === "live"
          ? this.chip("calendar", g("week", { week: tournamentWeek(t) }))
          : nothing
      }
    </div>`;
  }

  private matchDays(t: Tournament) {
    const today = t.status === "live" ? matchDayToday() : null;
    return html`<div class="days">
      ${t.regions.map(
        (r) =>
          html`<span class="day ${r.id} ${r.matchDay === today ? "now" : ""}">
            <span class="swatch"></span>
            <b>${translateText(r.nameKey)}</b>
            <span>${g(`day_${r.matchDay}`)}</span>
            ${
              r.matchDay === today
                ? html`<span class="today">${g("today")}</span>`
                : nothing
            }
          </span>`,
      )}
    </div>`;
  }

  /** The next stages still to play, grouped by their shared dates. */
  private nextStages(t: Tournament): TournamentStage[] {
    const next = t.stages.find((s) => !stageFinished(s) && !stageToday(s));
    if (!next) return [];
    return t.stages.filter((s) => s.from === next.from && s.to === next.to);
  }

  private stageRegion(t: Tournament, s: TournamentStage) {
    return s.region === "ir" || s.region === "all"
      ? this.k(t, `region_${s.region}`)
      : g(`region_${s.region}`);
  }

  /** "Next up · 4–6 Dec · Contender Final · Regional Finals · …" */
  private nextUp(t: Tournament) {
    const next = this.nextStages(t);
    if (next.length === 0) return nothing;
    return html`<div class="next-up">
      <span class="next-label">${icon("bolt")}${g("next_up")}</span>
      <span class="next-date">${this.shortRange(...stageDates(next[0]))}</span>
      <span class="next-stages">
        ${next.map(
          (s) =>
            html`<span class="next-stage ${s.region}"
              ><span class="swatch"></span>${this.k(t, s.key)}</span
            >`,
        )}
      </span>
    </div>`;
  }

  private section(title: Cell, content: Cell | Cell[], cls = "") {
    return html`<section class="card ${cls}">
      <div class="card-title">${title}</div>
      ${content}
    </section>`;
  }

  /** A section title with a leading icon. */
  private head(name: IconName, title: string) {
    return html`<span class="head-ic">${icon(name)}</span>${title}`;
  }

  private callout(title: string, text: Cell, kind = "", name?: IconName) {
    return html`<div class="callout ${kind}">
      ${name ? html`<span class="callout-ic">${icon(name)}</span>` : nothing}
      <div>
        <div class="callout-title">${title}</div>
        <p>${text}</p>
      </div>
    </div>`;
  }

  private q(id: string, region: RegionId | "ir", tag?: string) {
    return html`<span class="q ${region}"
      >${id}${tag ? html`<small>${tag}</small>` : nothing}</span
    >`;
  }

  private discordButton(t: Tournament) {
    return t.links.discord
      ? html`<a
          class="primary discord"
          href=${t.links.discord}
          target="_blank"
          rel="noopener noreferrer"
          >${icon("chat")}${g("discord_join")}</a
        >`
      : html`<button class="primary discord" disabled aria-disabled="true">
          ${icon("chat")}${g("discord_soon")}
        </button>`;
  }

  // --- List ------------------------------------------------------------------

  private renderList() {
    const groups = groupTournaments();
    const empty = (["upcoming", "finished"] as const).filter(
      (s) => groups[s].length === 0,
    );
    return html`<div class="pane list">
      <div class="list-hero">
        <span class="kicker">${g("list_kicker")}</span>
        <h1 class="list-title">${g("title")}</h1>
        <p class="pane-intro">${g("intro")}</p>
      </div>
      <section class="group">
        <div class="group-title">
          <span class="dot"></span>${g("group_live")}
          <span class="count">${groups.live.length}</span>
        </div>
        ${
          groups.live.length === 0
            ? html`<div class="empty">${g("empty_live")}</div>`
            : groups.live.map((t) => this.renderFeature(t))
        }
      </section>
      ${(["upcoming", "finished"] as const)
        .filter((s) => groups[s].length > 0)
        .map(
          (s) =>
            html`<section class="group">
              <div class="group-title">
                ${g(`group_${s}`)}
                <span class="count">${groups[s].length}</span>
              </div>
              ${groups[s].map((t) => this.renderFeature(t))}
            </section>`,
        )}
      ${
        empty.length
          ? html`<div class="empty-row">
              ${empty.map(
                (s) =>
                  html`<span class="empty-pill"
                    ><b>${g(`group_${s}`)}</b
                    ><span class="count">0</span>${g(`empty_${s}`)}</span
                  >`,
              )}
            </div>`
          : nothing
      }
    </div>`;
  }

  /** The tournament card: a glowing, framed centrepiece. */
  private renderFeature(t: Tournament) {
    return html`<button
      class="t-card glow-frame ${t.status}"
      @click=${() => this.open(t)}
    >
      <span class="frame-spin" aria-hidden="true"></span>
      <span class="t-inner">
        <span class="shine" aria-hidden="true"></span>
        <span class="t-top">
          ${this.statusBadge(t.status)}
          <span class="org">${g("hosted_by", { organiser: t.organiser })}</span>
        </span>
        <span class="t-brand">
          ${this.crest("lg")}
          <span class="t-titles">
            <span class="kicker"
              >${g("presents", { organiser: t.organiser })}</span
            >
            <span class="t-name">${this.k(t, "name")}</span>
            <span class="t-sub">${this.k(t, "subtitle")}</span>
          </span>
        </span>
        ${this.chips(t)} ${t.status === "live" ? this.nextUp(t) : nothing}
        <span class="mini-title">${g("match_days")}</span>
        ${this.matchDays(t)}
        <span class="t-foot">
          <span class="muted small"
            >${g("started_on", {
              date: this.formatDate(tournamentStartDate(t)),
            })}</span
          >
          <span class="cta"
            >${g("view_tournament")}
            <span class="arw">${icon("arrow")}</span></span
          >
        </span>
      </span>
    </button>`;
  }

  // --- Bracket ---------------------------------------------------------------

  /** Compact date or date range, e.g. "20 Nov" or "4–6 Dec". */
  private shortRange(from: Date, to: Date): string {
    // Non-breaking spaces keep "4 – 6 Dec" on one line.
    return this.rawRange(from, to)
      .replace(/\s/g, "\u00a0")
      .replace(/[–-]/g, "\u2060$&\u2060");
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

  /** Done, up next (the earliest matches still to play) or awaiting. */
  private matchState(
    t: Tournament,
    b: Bracket,
    id: BracketMatchId | "grand_final",
  ): "done" | "next" | "awaiting" {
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
    return from === first ? "next" : "awaiting";
  }

  private stateChip(state: "done" | "next" | "awaiting", t: Tournament) {
    const label = this.k(t, `br_${state}`);
    return html`<span class="st ${state}"
      >${state === "done" ? "✓ " : nothing}${label}</span
    >`;
  }

  private slotLabel(t: Tournament, id: SlotId): string {
    return id === "IR" ? this.k(t, "br_ir_short") : id;
  }

  /** Inline place pill on a match card: "NA2 ZIL ✓", "NA1 TBC". */
  private slotPill(t: Tournament, b: Bracket, id: SlotId) {
    const s = b.slots[id];
    const state = s.team ? "won" : s.tbc ? "tbc" : "open";
    return html`<span class="sp ${s.region} ${state}">
      <span class="sp-id">${this.slotLabel(t, id)}</span>
      <span class="sp-team"
        >${
          s.team
            ? html`${s.team} <span class="tick" aria-hidden="true">✓</span>`
            : s.tbc
              ? this.k(t, "br_tbc")
              : this.k(t, "br_awaiting")
        }</span
      >
    </span>`;
  }

  /** A Grand Final place: qualified team, or what it is waiting on. */
  private gfSlot(t: Tournament, b: Bracket, id: SlotId, style = "") {
    const s = b.slots[id];
    const from = b.matches[s.from];
    const won = s.team !== null;
    return html`<div
      class="gfs ${s.region} ${won ? "won" : "open"}"
      data-node=${id}
      style=${style}
    >
      <span class="gfs-id"
        ><span class="swatch"></span>${this.slotLabel(t, id)}</span
      >
      ${
        won
          ? html`<span class="gfs-team">${s.team}</span>
              <span class="badge">✓ ${this.k(t, "br_qualified")}</span>`
          : html`<span class="gfs-team muted-team"
                >${s.tbc ? this.k(t, "br_tbc") : this.k(t, "br_awaiting")}</span
              >
              <span class="gfs-from"
                >${this.k(t, "br_awaiting_from", {
                  match: this.k(t, `br_m_${s.from}`),
                  date: this.stageRange(t, from.stage),
                })}</span
              >`
      }
    </div>`;
  }

  private crown() {
    return html`<svg class="crown" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M2.5 18.5h19l1-11-6 4.5L12 4 7.5 12l-6-4.5z" />
      <rect x="2.5" y="19.8" width="19" height="2.2" rx="1" />
    </svg>`;
  }

  private champion(t: Tournament, b: Bracket, style = "") {
    return html`<div
      class="champ ${b.champion ? "won" : ""}"
      data-node="champion"
      style=${style}
    >
      ${this.crown()}
      <span class="champ-label">${this.k(t, "br_col_champion")}</span>
      <span class="champ-team"
        >${b.champion ?? this.k(t, "br_champion_tbd")}</span
      >
      <span class="champ-date">${this.stageRange(t, b.grandFinalStage)}</span>
    </div>`;
  }

  /** Overview preview: the Grand Final pyramid with the champion on top. */
  private renderRace(t: Tournament, b: Bracket) {
    const filled = b.grandFinal.filter((id) => b.slots[id].team).length;
    return this.section(
      html`${this.k(t, "br_race_title")}
        <span class="title-date"
          >${this.k(t, "stage_grand_final")} ·
          ${this.stageRange(t, b.grandFinalStage)}</span
        >`,
      html`<p class="muted">${this.k(t, "br_race_text", { count: filled })}</p>
        <div class="pyr">
          ${this.champion(t, b)}
          <svg
            class="pyr-lines"
            viewBox="0 0 400 40"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            ${b.grandFinal
              .map((id, i) => ({
                won: b.slots[id].team !== null,
                x: 50 + i * 100,
              }))
              // Qualified (gold) lines last, so they draw over dashed ones.
              .sort((p, q) => Number(p.won) - Number(q.won))
              .map(
                ({ won, x }) =>
                  svg`<path class=${won ? "won" : ""} d="M200 0 V18 H${x} V40" />`,
              )}
          </svg>
          <div class="pyr-base">
            ${b.grandFinal.map((id) => this.gfSlot(t, b, id))}
          </div>
        </div>
        <button
          class="ghost view-bracket"
          @click=${() => this.goTab("bracket")}
        >
          ${this.k(t, "br_view")} <span class="arw">→</span>
        </button>`,
      "race",
    );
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
    this.resFocus = null;
    this.body?.scrollTo({ top: 0, behavior: "smooth" });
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

  private matchCard(t: Tournament, b: Bracket, id: BracketMatchId) {
    const m = b.matches[id];
    const state = this.matchState(t, b, id);
    const [col, row, span] = BRACKET_LAYOUT[id];
    return html`<div
      class="bm ${m.region} ${state}"
      data-node=${id}
      style="grid-column:${col};grid-row:${row} / span ${span}"
    >
      <div class="bm-top">
        <span class="bm-name">${this.k(t, `br_m_${id}`)}</span>
        ${this.stateChip(state, t)}
      </div>
      <div class="bm-date">
        <span class="rtag ${m.region}"></span>${this.stageRange(t, m.stage)}
      </div>
      ${
        m.inputs
          ? html`<div class="sps">
              ${m.inputs.map((s) => this.slotPill(t, b, s))}
            </div>`
          : nothing
      }
      ${
        m.entrants
          ? html`<div class="teams">
              ${m.entrants.map((team) => html`<span class="team">${team}</span>`)}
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
      ${
        m.entrantsSource
          ? html`<span class="bm-src">${this.k(t, m.entrantsSource)}</span>`
          : nothing
      }
      <p class="bm-note">${this.k(t, `br_n_${id}`)}</p>
      ${
        t.results?.some((r) => r.bracket === id)
          ? html`<button
              class="bm-link"
              @click=${() => this.showResults(m.region, id)}
            >
              ${icon("swords")}${this.k(t, "res_view")}
              <span class="arw">${icon("arrow")}</span>
            </button>`
          : nothing
      }
    </div>`;
  }

  /** Opens the Results tab at the matches of one bracket stage. */
  private showResults(region: RegionId | "ir", id: BracketMatchId) {
    this.tab = "results";
    this.resRegion = region;
    this.resFocus = id;
    void this.updateComplete.then(() => {
      this.renderRoot
        .querySelector<HTMLElement>(".res.hl")
        ?.scrollIntoView({ block: "start", behavior: "smooth" });
      this.renderRoot
        .querySelector<HTMLElement>(".tabs button.active")
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
      this.panel?.focus({ preventScroll: true });
    });
  }

  private renderBracket(t: Tournament) {
    const b = t.bracket;
    if (!b) return nothing;
    const k = (key: string) => this.k(t, key);
    const heads: [string, string][] = [
      [k("br_col_opening"), this.stageRange(t, "stage_emea_opening")],
      [
        k("br_col_qualifying"),
        `${this.stageRange(t, "stage_na_regional")} · ${this.stageRange(
          t,
          "stage_emea_contender_q",
        )}`,
      ],
      [k("br_col_finals"), this.stageRange(t, "stage_playoff")],
      [k("br_col_gf"), this.stageRange(t, b.grandFinalStage)],
      [k("br_col_champion"), ""],
    ];
    const gfState = this.matchState(t, b, "grand_final");
    return html`<section class="card bracket-card">
      <div class="card-title">${k("br_title")}</div>
      <p class="muted">${k("br_intro")}</p>
      <div class="legend">
        <span><i class="lg done"></i>${k("br_legend_done")}</span>
        <span><i class="lg pending"></i>${k("br_legend_pending")}</span>
        <span><i class="lg gold"></i>${k("br_legend_qualified")}</span>
      </div>
      <p class="scroll-hint">
        ${k("br_scroll_hint")} <span class="arw">→</span>
      </p>
      <div
        class="bk-scroll"
        tabindex="0"
        role="region"
        aria-label=${k("br_title")}
        @scroll=${(e: Event) => this.updateFade(e.currentTarget as HTMLElement)}
      >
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
              html`<div class="bk-head" style="grid-column:${i + 1};grid-row:1">
                <span>${title}</span>${
                  i === 3
                    ? html`<small class="head-row"
                        >${date} ${this.stateChip(gfState, t)}</small
                      >`
                    : date
                      ? html`<small>${date}</small>`
                      : nothing
                }
              </div>`,
          )}
          <div class="gf-bg" style="grid-column:4;grid-row:2 / span 5"></div>
          <div class="lane na" style="grid-column:1;grid-row:5">
            <b><span class="swatch"></span>${g("region_na")}</b>
            <span>${k("br_lane_na")}</span>
          </div>
          <div class="lane apac" style="grid-column:1;grid-row:6">
            <b><span class="swatch"></span>${g("region_apac")}</b>
            <span>${k("br_lane_apac")}</span>
          </div>
          ${(Object.keys(b.matches) as BracketMatchId[]).map((id) =>
            this.matchCard(t, b, id),
          )}
          ${b.grandFinal.map((id) => {
            const [col, row, span] = BRACKET_LAYOUT[id];
            return this.gfSlot(
              t,
              b,
              id,
              `grid-column:${col};grid-row:${row} / span ${span}`,
            );
          })}
          ${this.champion(t, b, "grid-column:5;grid-row:2 / span 5")}
        </div>
      </div>
    </section>`;
  }

  // Connector lines are measured from the laid-out cards, so they follow any
  // text length or language; a ResizeObserver redraws them on size changes.
  private wireObserver?: ResizeObserver;
  private wiredGrid: HTMLElement | null = null;

  protected updated() {
    const grid = this.renderRoot.querySelector<HTMLElement>(".bk-grid");
    if (grid !== this.wiredGrid) {
      this.wireObserver?.disconnect();
      this.wireObserver = undefined;
      this.wiredGrid = grid;
      if (grid) {
        this.wireObserver = new ResizeObserver(() => this.drawWires(grid));
        this.wireObserver.observe(grid);
      }
    }
    if (grid) this.drawWires(grid);
  }

  private drawWires(grid: HTMLElement) {
    const b = this.selected?.bracket;
    const wires = grid.querySelector("svg.wires");
    if (!b || !wires) return;
    this.updateFade(grid.parentElement);
    // In right-to-left languages the columns run right to left: measure in a
    // mirrored space so the lines are laid out as left to right, then flip
    // the drawing back.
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
      side: boolean; // true: right → left; false: bottom → top
    }
    const list: Wire[] = [];
    const add = (from: string, to: string, cls: string) => {
      const a = box(from);
      const c = box(to);
      if (a && c)
        list.push({ from, to, cls, a, c, side: c.x >= a.x + a.w - 1 });
    };
    for (const [id, m] of Object.entries(b.matches)) {
      for (const to of m.to) {
        const slot = (b.slots as Record<string, { team: string | null }>)[to];
        add(id, to, !m.done ? "pending" : slot?.team ? "gold" : "done");
      }
    }
    for (const id of b.grandFinal) {
      // Lines into the champion stay "still to play" until the final is won;
      // then the winner's line turns gold.
      const won = b.champion !== null && b.slots[id].team === b.champion;
      add(id, "champion", won ? "gold" : b.champion ? "done" : "pending");
    }
    // Spread several lines leaving or entering the same side of a card.
    const offset = (
      key: (w: Wire) => string,
      w: Wire,
      along: (w: Wire) => number,
    ) => {
      const group = list.filter((o) => o.side && key(o) === key(w));
      group.sort((p, q) => along(p) - along(q));
      const i = group.indexOf(w);
      return (i - (group.length - 1) / 2) * 12;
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
        const dx = Math.max(16, (x2 - x1) / 2);
        d = `M${x1} ${y1} C${x1 + dx} ${y1} ${x2 - dx} ${y2} ${x2} ${y2}`;
      } else {
        const x1 = a.x + a.w / 2;
        const y1 = a.y + a.h;
        x2 = c.x + c.w / 2;
        y2 = c.y;
        const dy = Math.max(8, (y2 - y1) / 2);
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

  /** Drops the phone fade once the bracket is scrolled to its far end. */
  private updateFade(scroller: HTMLElement | null) {
    if (!scroller) return;
    // scrollLeft runs negative in right-to-left layouts.
    const end =
      Math.abs(scroller.scrollLeft) + scroller.clientWidth >=
      scroller.scrollWidth - 1;
    scroller.classList.toggle("at-end", end);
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

  // --- Results ---------------------------------------------------------------

  private regionName(t: Tournament, r: RegionId | "ir") {
    return r === "ir" ? this.k(t, "region_ir") : g(`region_${r}`);
  }

  private resultCard(t: Tournament, r: MatchResult) {
    const k = (key: string, p?: Record<string, string | number>) =>
      this.k(t, key, p);
    const q = new Set(r.qualified ?? []);
    // An opening match only seeds the field: its teams have no wins to show.
    const wins = r.done && r.format !== "opening";
    const fmt = r.format === "opening" ? "match" : r.format;
    return html`<article
      class="res ${r.region} ${r.done ? "done" : "upcoming"} ${
        this.resFocus === r.bracket ? "hl" : ""
      }"
    >
      <div class="res-top">
        <div class="res-titles">
          <span class="res-name">${k(`res_${r.name}`)}</span>
          ${r.round ? html`<span class="res-round">${k(r.round)}</span>` : nothing}
        </div>
        <span class="res-badges">
          <span class="fmt ${fmt}"
            >${r.format === "opening" ? k("res_fmt_opening") : k(`fmt_badge_${r.format}`)}</span
          >
          <span class="st ${r.done ? "done" : "next"}"
            >${r.done ? "✓ " : nothing}${k(r.done ? "res_complete" : "res_upcoming")}</span
          >
        </span>
      </div>
      <ul class="res-teams ${wins ? "" : "plain"}">
        ${r.teams.map(
          ([tag, n]) =>
            html`<li class=${q.has(tag) ? "q-won" : ""}>
              <span class="res-tag">${tag}</span>
              ${
                wins
                  ? html`<span
                      class="res-wins ${n > 0 ? "has" : ""}"
                      aria-label=${k("res_wins", { count: n })}
                      >${n}</span
                    >`
                  : nothing
              }
            </li>`,
        )}
        ${(r.awaiting ?? []).map(
          (slot) =>
            html`<li class="res-slot">
              <span class="res-tag">${slot}</span>
              <span class="res-await">${k("br_awaiting")}</span>
            </li>`,
        )}
      </ul>
      ${
        r.qualified?.length
          ? html`<div class="res-out">
              ${icon("check")}${k("res_qualified", {
                teams: r.qualified.join(" · "),
              })}
            </div>`
          : nothing
      }
      ${r.note ? html`<p class="res-note">${icon("info")}${k(r.note)}</p>` : nothing}
    </article>`;
  }

  private renderResults(t: Tournament) {
    const k = (key: string, p?: Record<string, string | number>) =>
      this.k(t, key, p);
    const list = t.results ?? [];
    const regions: (RegionId | "ir")[] = ["emea", "na", "apac", "ir"];
    const filters: (RegionId | "ir" | "all")[] = ["all", ...regions];
    const shown = regions.filter(
      (r) => this.resRegion === "all" || this.resRegion === r,
    );
    return html`<section class="card res-card">
      <div class="res-head">
        <div class="card-title">${this.head("swords", k("res_title"))}</div>
        ${
          t.resultsUrl
            ? html`<a
                class="res-live"
                href=${t.resultsUrl}
                target="_blank"
                rel="noopener noreferrer"
                ><span class="dot" aria-hidden="true"></span>${k("res_live")}
                <span class="arw">${icon("arrow")}</span></a
              >`
            : nothing
        }
      </div>
      <div class="filters" role="group" aria-label=${k("res_filter_label")}>
        ${filters.map(
          (f) =>
            html`<button
              class="filter ${f}"
              aria-pressed=${this.resRegion === f}
              @click=${() => {
                this.resRegion = f;
                this.resFocus = null;
              }}
            >
              ${f === "all" ? nothing : html`<span class="swatch"></span>`}
              ${f === "all" ? k("res_filter_all") : this.regionName(t, f)}
            </button>`,
        )}
      </div>
      ${shown.map((r) => {
        const items = list.filter((x) => x.region === r);
        if (items.length === 0) return nothing;
        const done = items.filter((x) => x.done).length;
        return html`<div class="res-region ${r}">
          <div class="res-rh">
            <span class="swatch"></span><b>${this.regionName(t, r)}</b>
            <span class="res-count"
              >${k("res_count", { done, total: items.length })}</span
            >
          </div>
          <div class="res-grid">${items.map((x) => this.resultCard(t, x))}</div>
        </div>`;
      })}
    </section>`;
  }

  // --- Teams -----------------------------------------------------------------

  private standingBadge(t: Tournament, team: RegisteredTeam) {
    const b = t.bracket;
    if (!b) return nothing;
    const s = teamStanding(team, b, t.results ?? []);
    if (!s) return nothing;
    const [cls, label] =
      s.kind === "slot"
        ? s.grandFinal
          ? ["gf", this.k(t, "team_gf", { slot: s.slot })]
          : ["ir", this.k(t, "team_ir", { slot: s.slot })]
        : s.kind === "match"
          ? ["match", this.k(t, `br_m_${s.match}`)]
          : ["out", this.k(t, "team_out")];
    return html`<span class="tm-badge ${cls}"
      >${cls === "gf" ? icon("crown") : cls === "out" ? nothing : icon("arrow")}${label}</span
    >`;
  }

  private teamCard(t: Tournament, team: RegisteredTeam) {
    return html`<div class="tm ${team.region}">
      <div class="tm-head">
        <span class="tm-tag">${team.tag}</span>
        ${team.name ? html`<span class="tm-name">${team.name}</span>` : nothing}
        <span class="tm-meta">${this.standingBadge(t, team)}</span>
      </div>
    </div>`;
  }

  private renderTeams(t: Tournament) {
    const k = (key: string, p?: Record<string, string | number>) =>
      this.k(t, key, p);
    const teams = t.teams ?? [];
    const query = this.teamQuery.trim().toLowerCase();
    const match = (x: RegisteredTeam) =>
      !query ||
      [x.tag, x.name ?? ""].some((v) => v.toLowerCase().includes(query));
    const found = teams.filter(match);
    return html`<section class="card teams-card">
      <div class="card-title">${this.head("users", k("teams_title"))}</div>
      <p class="muted">${k("teams_intro", { count: teams.length })}</p>
      <div class="tm-search">
        <label for="team-search">${k("teams_search_label")}</label>
        <span class="tm-input">
          ${icon("search")}
          <input
            id="team-search"
            type="search"
            autocomplete="off"
            spellcheck="false"
            placeholder=${k("teams_search_placeholder")}
            .value=${this.teamQuery}
            @input=${(e: Event) =>
              (this.teamQuery = (e.target as HTMLInputElement).value)}
          />
        </span>
      </div>
      ${
        found.length === 0
          ? html`<p class="tm-empty">${k("teams_none")}</p>`
          : nothing
      }
      ${t.regions.map((r) => {
        const own = found.filter((x) => x.region === r.id);
        if (own.length === 0) return nothing;
        const total = teams.filter((x) => x.region === r.id).length;
        return html`<div class="tm-region ${r.id}">
          <div class="res-rh">
            <span class="swatch"></span><b>${translateText(r.nameKey)}</b>
            <span class="res-count"
              >${
                query
                  ? k("teams_shown", { n: own.length, total })
                  : g("teams_count", { count: total })
              }</span
            >
          </div>
          <div class="tm-grid">${own.map((x) => this.teamCard(t, x))}</div>
        </div>`;
      })}
    </section>`;
  }

  // --- Info page -------------------------------------------------------------

  private renderInfoHeader(t: Tournament) {
    const tiles: [IconName, string, string, string?][] = [
      ["trophy", g("prize_pool"), t.prizePool],
      ["users", g("teams"), String(t.teamCount)],
      ["duo", g("mode"), g(`mode_${t.mode}`)],
      [
        "globe",
        g("regions"),
        String(t.regions.length),
        // Short codes: the full names don't fit a tile.
        t.regions.map((r) => r.id.toUpperCase()).join(" · "),
      ],
    ];
    if (t.status === "live") {
      tiles.push([
        "calendar",
        g("current_week"),
        g("week", { week: tournamentWeek(t) }),
      ]);
    }
    const b = t.bracket;
    if (b) {
      tiles.push([
        "crown",
        g("grand_final"),
        this.stageRange(t, b.grandFinalStage),
        g("finalists", {
          n: b.grandFinal.filter((id) => b.slots[id].team).length,
          total: b.grandFinal.length,
        }),
      ]);
    }
    return html`<div
      class="hero glow-frame ${t.status} ${
        this.tab === "overview" ? "" : "compact"
      }"
    >
      <span class="frame-spin" aria-hidden="true"></span>
      <div class="hero-inner">
        <span class="shine" aria-hidden="true"></span>
        <div class="hero-brand">
          ${this.crest("xl")}
          <div class="hero-titles">
            <div class="hero-top">
              ${this.statusBadge(t.status)}
              <span class="kicker"
                >${g("presents", { organiser: t.organiser })}</span
              >
            </div>
            <h2>${this.k(t, "name")}</h2>
            <div class="t-sub">${this.k(t, "subtitle")}</div>
          </div>
        </div>
        <div class="stats">
          ${tiles.map(
            ([name, label, value, sub]) =>
              html`<div class="stat ${name === "trophy" ? "gold" : ""}">
                <span class="stat-ic">${icon(name)}</span>
                <span class="stat-text">
                  <span class="stat-label">${label}</span>
                  <span class="stat-value">${value}</span>
                  ${sub ? html`<span class="stat-sub">${sub}</span>` : nothing}
                </span>
              </div>`,
          )}
        </div>
        ${t.status === "live" ? this.nextUp(t) : nothing}
      </div>
    </div>`;
  }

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
              : this.tab === "format"
                ? this.renderFormat(t)
                : this.tab === "rules"
                  ? this.renderRules(t)
                  : this.tab === "schedule"
                    ? this.renderSchedule(t)
                    : this.tab === "maps"
                      ? this.renderMaps(t)
                      : this.tab === "registration"
                        ? this.renderRegistration(t)
                        : this.renderPrizes(t);
    return html`${this.renderInfoHeader(t)}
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
              @click=${(e: Event) => this.setTab(tab, e)}
            >
              ${g(`tab_${tab}`)}
            </button>`,
        )}
      </nav>
      ${keyed(
        this.tab,
        html`<div
          class="pane"
          id="tabpanel"
          role="tabpanel"
          aria-labelledby="tab-${this.tab}"
        >
          ${pane}
        </div>`,
      )}
      ${this.renderFooter(t)}`;
  }

  // --- Overview --------------------------------------------------------------

  private renderOverview(t: Tournament) {
    const k = (key: string, p?: Record<string, string | number>) =>
      this.k(t, key, p);
    const facts: [IconName, string, string, string][] = [
      [
        "layers",
        k("fact_brackets"),
        k("fact_brackets_value"),
        k("fact_brackets_note"),
      ],
      [
        "users",
        k("fact_entrants"),
        k("fact_entrants_value"),
        k("fact_entrants_note"),
      ],
      [
        "flag",
        k("fact_qualifier"),
        k("fact_qualifier_value"),
        k("fact_qualifier_note"),
      ],
      [
        "trophy",
        k("fact_prize"),
        t.prizePool,
        k("fact_prize_note", { share: t.prizeShare }),
      ],
    ];
    const direct = k("route_direct");
    const toPlayoff = k("route_to_playoff");
    const region = (id: RegionId, slots: TemplateResult, caption: string) =>
      html`<div class="flow-region ${id}">
        <div class="fr-head">
          <span class="swatch"></span><b>${g(`region_${id}`)}</b>
          ${
            g(`region_${id}_full`) !== g(`region_${id}`)
              ? html`<span class="fr-full">${g(`region_${id}_full`)}</span>`
              : nothing
          }
        </div>
        <div class="qs">${slots}</div>
        <p class="fr-cap">${caption}</p>
      </div>`;
    return html`
      ${this.section(
        this.head("flag", k("road_title")),
        html`<p class="lead">${k("road_text")}</p>
          <div class="flow">
            <div class="flow-col">
              <div class="flow-step"><span>1</span>${k("road_regions")}</div>
              ${region(
                "emea",
                html`${this.q("EMEA1", "emea", direct)}
                ${this.q("EMEA2", "emea", direct)}
                ${this.q("EMEA3", "emea", toPlayoff)}`,
                k("road_emea"),
              )}
              ${region(
                "na",
                html`${this.q("NA1", "na", toPlayoff)}
                ${this.q("NA2", "na", toPlayoff)}
                ${this.q("NA3", "na", toPlayoff)}`,
                k("road_na"),
              )}
              ${region("apac", this.q("APAC1", "apac", direct), k("road_apac"))}
            </div>
            <div class="flow-arrow" aria-hidden="true">${icon("arrow")}</div>
            <div class="flow-col mid">
              <div class="flow-step"><span>2</span>${k("stage_playoff")}</div>
              <div class="flow-box ir">
                <div class="qs">
                  ${this.q("EMEA3", "emea")} ${this.q("NA1", "na")}
                  ${this.q("NA2", "na")} ${this.q("NA3", "na")}
                </div>
                <p class="fr-cap">${k("road_playoff_text")}</p>
                <div class="flow-out">
                  ${icon("arrow")} ${this.q(k("route_winner"), "ir")}
                </div>
              </div>
            </div>
            <div class="flow-arrow" aria-hidden="true">${icon("arrow")}</div>
            <div class="flow-col">
              <div class="flow-step gold">
                <span>3</span>${k("stage_grand_final")}
              </div>
              <div class="flow-box gf">
                <ol class="gf-slots">
                  ${(
                    [
                      ["EMEA1", "emea"],
                      ["EMEA2", "emea"],
                      ["APAC1", "apac"],
                      [k("route_winner"), "ir"],
                    ] as [string, RegionId | "ir"][]
                  ).map(
                    ([id, r], i) =>
                      html`<li class="slot ${r}">
                        <span class="slot-num">0${i + 1}</span>
                        <span class="slot-name">${id}</span>
                      </li>`,
                  )}
                </ol>
                <div class="flow-champ">
                  ${icon("crown")}<span>${k("road_final_text")}</span>
                </div>
              </div>
            </div>
          </div>`,
        "road",
      )}
      ${t.bracket ? this.renderRace(t, t.bracket) : nothing}
      <div class="facts">
        ${facts.map(
          ([name, label, value, note]) =>
            html`<div class="fact ${name === "trophy" ? "gold" : ""}">
              <span class="fact-ic">${icon(name)}</span>
              <span class="fact-value">${value}</span>
              <span class="fact-label">${label}</span>
              <span class="fact-note">${note}</span>
            </div>`,
        )}
      </div>
      ${this.callout(k("read_first_title"), k("read_first_text"), "warn", "info")}
    `;
  }

  // --- Format ----------------------------------------------------------------

  private fmtBadge(t: Tournament, f: Fmt) {
    return html`<span class="fmt ${f}">${this.k(t, `fmt_badge_${f}`)}</span>`;
  }

  private outIcon(o: Out) {
    const name: IconName =
      o === "gf"
        ? "crown"
        : o === "out"
          ? "x"
          : o === "info"
            ? "info"
            : "arrow";
    return html`<span class="out-ic ${o}">${icon(name)}</span>`;
  }

  private renderSteps(t: Tournament, region: RegionId) {
    const k = (key: string) => this.k(t, key);
    const steps = FORMAT_STEPS[region];
    return html`<section class="card region-card ${region}">
      <div class="rc-head">
        <span class="rc-name"
          ><span class="swatch"></span>${g(`region_${region}`)}</span
        >
        <span class="rc-goal">${k(`${region}_goal`)}</span>
      </div>
      <ol class="steps" style="--n:${steps.length}">
        ${steps.map(
          (s, i) =>
            html`<li class="step">
              <div class="step-top">
                <span class="step-n"
                  ><span class="sr-only"
                    >${this.k(t, "step", { n: i + 1 })}</span
                  ><span aria-hidden="true">${i + 1}</span></span
                >
                <span class="fmts"
                  >${s.fmts.map((f) => this.fmtBadge(t, f))}</span
                >
              </div>
              <div class="step-name">${k(`${s.id}_name`)}</div>
              <div class="step-field">
                ${icon("users")}${k(`${s.id}_field`)}
              </div>
              ${s.note ? html`<div class="step-note">${k(`${s.id}_note`)}</div>` : nothing}
              <ul class="outs">
                ${s.outs.map(
                  (o, j) =>
                    html`<li class=${o}>
                      ${this.outIcon(o)}<span>${k(`${s.id}_o${j + 1}`)}</span>
                    </li>`,
                )}
              </ul>
            </li>`,
        )}
      </ol>
    </section>`;
  }

  private renderFormat(t: Tournament) {
    const k = (key: string) => this.k(t, key);
    const entrants: [string, RegionId, string][] = [
      ["EMEA3", "emea", k("playoff_emea3")],
      ["NA1", "na", k("playoff_na1")],
      ["NA2", "na", k("playoff_na2")],
      ["NA3", "na", k("playoff_na3")],
    ];
    const field: [string, RegionId | "ir", string][] = [
      ["EMEA1", "emea", k("gf_emea1")],
      ["EMEA2", "emea", k("gf_emea2")],
      ["APAC1", "apac", k("gf_apac1")],
      [k("route_winner"), "ir", k("gf_ir")],
    ];
    return html`
      <p class="pane-intro center">${k("format_intro")}</p>
      ${this.renderSteps(t, "emea")} ${this.renderSteps(t, "na")}
      ${this.renderSteps(t, "apac")}
      <div class="duo-grid">
        ${this.section(
          html`<span class="rtag ir"></span>${k("playoff_title")}`,
          html`<div class="merge">
            <ul class="merge-in">
              ${entrants.map(
                ([id, r, text]) =>
                  html`<li>${this.q(id, r)}<span>${text}</span></li>`,
              )}
            </ul>
            <div class="merge-arrow" aria-hidden="true">${icon("arrow")}</div>
            <div class="merge-out ir">
              ${this.fmtBadge(t, "ft2w")}
              <b>${k("route_winner")}</b>
              <span>${k("playoff_text")}</span>
            </div>
          </div>`,
          "ir-card",
        )}
        ${this.section(
          html`<span class="head-ic gold">${icon("crown")}</span
            >${k("gf_title")}`,
          html`<ol class="field">
              ${field.map(
                ([id, r, text], i) =>
                  html`<li class="slot ${r}">
                    <span class="slot-num">0${i + 1}</span>
                    <span class="slot-name">${id}</span>
                    <span class="slot-from">${text}</span>
                  </li>`,
              )}
            </ol>
            <div class="tbd">${icon("hourglass")}${k("gf_format_tbd")}</div>`,
          "gf-card",
        )}
      </div>
      ${this.section(
        k("removed_title"),
        html`<ul class="struck">
          ${[1, 2, 3].map(
            (n) => html`<li>${icon("x")}<s>${k(`removed_${n}`)}</s></li>`,
          )}
        </ul>`,
        "removed",
      )}
    `;
  }

  // --- Rules -----------------------------------------------------------------

  private renderRules(t: Tournament) {
    const k = (key: string, params?: Record<string, string | number>) =>
      this.k(t, key, params);
    const min = (n: number) => k("val_minutes", { min: n });
    const glossary: [Fmt, number, boolean][] = [
      ["sd", 1, false],
      ["ft2w", 2, true],
      ["ft2wp", 2, false],
      ["ft2wpp", 2, true],
      ["bo3", 2, true],
    ];
    const settings: [IconName, string, string, string][] = [
      ["duo", k("set_team_mode"), k("val_duos"), k("val_duos")],
      ["flag", k("set_nations"), k("val_off"), k("val_off")],
      ["eye", k("set_anonymous"), k("val_on"), k("val_on")],
      ["hourglass", k("set_length"), min(30), min(20)],
      ["shield", k("set_immunity"), min(1), min(2)],
      ["plusClock", k("set_overtime"), min(15), min(10)],
    ];
    return html`
      ${this.section(
        this.head("swords", k("rules_formats_title")),
        html`<p class="muted">${k("rules_formats_intro")}</p>
          <div class="gloss">
            ${glossary.map(
              ([f, pips, used]) =>
                html`<div class="gl ${f}">
                  <div class="gl-top">
                    ${this.fmtBadge(t, f)}
                    <span class="pips" aria-hidden="true"
                      >${Array.from(
                        { length: pips },
                        () => html`<i></i>`,
                      )}${f === "bo3" ? html`<i class="off"></i>` : nothing}</span
                    >
                  </div>
                  <b>${k(`fmt_${f}_name`)}</b>
                  <p>${k(`fmt_${f}`)}</p>
                  ${
                    used
                      ? html`<p class="gl-used">
                          <span>${k("used_in")}</span> ${k(`fmt_${f}_used`)}
                        </p>`
                      : nothing
                  }
                </div>`,
            )}
          </div>`,
      )}
      ${this.section(
        html`${this.head("layers", k("scen_title"))}${this.fmtBadge(t, "ft2wp")}`,
        html`<p class="muted">${k("scen_intro")}</p>
          <div class="scens">
            ${SCENARIOS.map(
              ([id, games, lines]) =>
                html`<div class="scen ${id}">
                  <div class="scen-top">
                    <span
                      class="scen-id"
                      title=${k("scen_label", { id: id.toUpperCase() })}
                      ><span class="sr-only"
                        >${k("scen_label", { id: id.toUpperCase() })}</span
                      ><span aria-hidden="true">${id.toUpperCase()}</span></span
                    >
                    <span class="scen-when"
                      >${k("scen_after", { n: games })}</span
                    >
                  </div>
                  <div class="games" aria-hidden="true">
                    ${Array.from(
                      { length: 4 },
                      (_, i) =>
                        html`<i class=${i < games ? "on" : ""}>${i + 1}</i>`,
                    )}
                  </div>
                  <div class="scen-if">${k(`scen_${id}_if`)}</div>
                  <ul class="scen-out">
                    ${Array.from(
                      { length: lines },
                      (_, i) =>
                        html`<li>
                          ${icon("arrow")}<span
                            >${k(`scen_${id}_${i + 1}`)}</span
                          >
                        </li>`,
                    )}
                  </ul>
                </div>`,
            )}
          </div>`,
      )}
      ${this.section(
        html`${this.head("swap", k("ft2wpp_title"))}${this.fmtBadge(t, "ft2wpp")}`,
        html`<ul class="ticks">
          ${[1, 2, 3, 4].map(
            (n) =>
              html`<li>${icon("check")}<span>${k(`ft2wpp_${n}`)}</span></li>`,
          )}
        </ul>`,
      )}
      ${this.section(
        this.head("bolt", k("settings_title")),
        html`<div class="cmp" role="table">
            <div class="cmp-row cmp-head" role="row">
              <span role="columnheader"></span>
              <span role="columnheader">${k("col_opening")}</span>
              <span role="columnheader">${k("col_other")}</span>
            </div>
            ${settings.map(
              ([name, label, a, b]) =>
                html`<div class="cmp-row ${a !== b ? "diff" : ""}" role="row">
                  <span class="cmp-label" role="rowheader"
                    >${icon(name)}${label}</span
                  >
                  <span class="cmp-val" role="cell">${a}</span>
                  <span class="cmp-val" role="cell">${b}</span>
                </div>`,
            )}
          </div>
          <p class="muted note">${icon("eye")}${k("anon_note")}</p>`,
      )}
      <div class="duo-grid">
        ${this.section(
          this.head("alert", k("tech_title")),
          html`<ul class="ticks plain">
            ${(
              [
                ["bolt", "tech_1"],
                ["shield", "tech_2"],
                ["chat", "tech_3"],
              ] as [IconName, string][]
            ).map(
              ([name, key]) =>
                html`<li>${icon(name)}<span>${k(key)}</span></li>`,
            )}
          </ul>`,
        )}
        ${this.section(
          this.head("shield", k("conduct_title")),
          html`<ul class="dos">
            <li class="do">${icon("check")}<span>${k("conduct_do")}</span></li>
            <li class="dont">
              ${icon("ban")}<span>${k("conduct_no_1")}</span>
            </li>
            <li class="dont">
              ${icon("ban")}<span>${k("conduct_no_2")}</span>
            </li>
            <li class="warn">
              ${icon("alert")}<span>${k("conduct_penalty")}</span>
            </li>
            <li class="dont">${icon("x")}<span>${k("conduct_cheat")}</span></li>
          </ul>`,
        )}
      </div>
    `;
  }

  // --- Schedule --------------------------------------------------------------

  private renderSchedule(t: Tournament) {
    const k = (key: string, params?: Record<string, string | number>) =>
      this.k(t, key, params);
    const today = t.status === "live" ? matchDayToday() : null;
    return html`
      ${this.renderTimeline(t)}
      ${this.section(
        this.head("calendar", k("weekly_title")),
        html`<div class="weekly">
            ${t.regions.map(
              (r) =>
                html`<div
                  class="wk ${r.id} ${r.matchDay === today ? "now" : ""}"
                >
                  <span class="wk-day">${g(`day_${r.matchDay}`)}</span>
                  <span class="wk-time">${icon("clock")}${r.matchTime}</span>
                  <span class="wk-region"
                    ><span class="swatch"></span
                    >${translateText(r.nameKey)}</span
                  >
                  ${
                    r.matchDay === today
                      ? html`<span class="today">${g("today")}</span>`
                      : nothing
                  }
                </div>`,
            )}
          </div>
          <p class="muted note">${icon("info")}${k("times_note")}</p>`,
      )}
      ${this.section(
        this.head("timer", k("entry_title")),
        html`<p class="muted">${k("entry_intro")}</p>
          <ol class="checkin">
            ${(
              [
                ["chat", "entry_1"],
                ["timer", "entry_2"],
                ["x", "entry_3"],
                ["eye", "entry_4"],
              ] as [IconName, string][]
            ).map(
              ([name, key], i) =>
                html`<li class=${i === 2 ? "bad" : ""}>
                  <span class="ci-ic">${icon(name)}</span>
                  <span>${k(key)}</span>
                </li>`,
            )}
          </ol>`,
      )}
    `;
  }

  private renderTimeline(t: Tournament) {
    const k = (key: string, p?: Record<string, string | number>) =>
      this.k(t, key, p);
    // One node per set of dates; stages that share dates share a node.
    const nodes: TournamentStage[][] = [];
    for (const s of t.stages) {
      const same = nodes.find((n) => n[0].from === s.from && n[0].to === s.to);
      if (same) same.push(s);
      else nodes.push([s]);
    }
    const next = this.nextStages(t)[0];
    const state = (n: TournamentStage[]) =>
      n.every((s) => stageFinished(s))
        ? "done"
        : n.some((s) => stageToday(s))
          ? "today"
          : n[0] === next
            ? "next"
            : "upcoming";
    const items: (TournamentStage[] | "today")[] = [...nodes];
    // Between two match weekends: mark today on the line.
    if (
      t.status === "live" &&
      !nodes.some((n) => state(n) === "today") &&
      next
    ) {
      items.splice(
        items.indexOf(nodes.find((n) => n[0] === next)!),
        0,
        "today",
      );
    }
    const week = tournamentWeek(t);
    return this.section(
      html`${this.head("calendar", k("timeline_title"))}
      ${
        t.status === "live"
          ? html`<span class="title-week"
              ><span class="dot"></span>${g("week", { week })}</span
            >`
          : nothing
      }`,
      html`<p class="muted">
          ${k("week_started", { date: this.formatDate(tournamentStartDate(t)) })}
          · ${k("timeline_intro")}
        </p>
        <ol class="tl">
          ${items.map((n) => {
            if (n === "today") {
              return html`<li class="tl-node marker">
                <span class="tl-date"
                  >${this.shortRange(new Date(), new Date())}</span
                >
                <span class="tl-dot"></span>
                <span class="tl-body"
                  ><span class="today">${g("today")}</span></span
                >
              </li>`;
            }
            const st = state(n);
            const label =
              st === "done"
                ? k("stage_done")
                : st === "today"
                  ? k("stage_today")
                  : st === "next"
                    ? k("stage_next")
                    : k("stage_upcoming");
            return html`<li
              class="tl-node ${st} ${n[0].region === "all" ? "final" : ""}"
            >
              <span class="tl-date"
                >${this.shortRange(...stageDates(n[0]))}</span
              >
              <span class="tl-dot"
                >${
                  st === "done"
                    ? icon("check")
                    : n[0].region === "all"
                      ? icon("crown")
                      : nothing
                }</span
              >
              <span class="tl-body">
                <span class="tl-state ${st}">${label}</span>
                ${n.map(
                  (s) =>
                    html`<span class="tl-stage ${s.region}"
                      ><span class="swatch"></span
                      ><span
                        ><b>${k(s.key)}</b
                        ><small>${this.stageRegion(t, s)}</small></span
                      ></span
                    >`,
                )}
              </span>
            </li>`;
          })}
        </ol>`,
      "timeline",
    );
  }

  // --- Maps ------------------------------------------------------------------

  private renderMaps(t: Tournament) {
    const k = (key: string, p?: Record<string, string | number>) =>
      this.k(t, key, p);
    return html`
      <h3 class="card-title pane-title">
        ${this.head("pin", k("maps_title"))}
      </h3>
      <div class="map-grid">
        ${t.regions.map(
          (r) =>
            html`<section class="card map-col ${r.id}">
              <div class="map-head">
                <span class="rc-name"
                  ><span class="swatch"></span>${translateText(r.nameKey)}</span
                >
                <span class="map-count"
                  >${k("maps_count", { count: r.maps.length })}</span
                >
              </div>
              <div class="map-chips">
                ${r.maps.map(
                  (m) =>
                    html`<span class="map-chip"
                      >${icon("pin")}${translateText(`map.${m}`)}</span
                    >`,
                )}
              </div>
            </section>`,
        )}
      </div>
      ${this.section(
        this.head("star", k("special_title")),
        html`<div class="map-chips">
            ${t.specialMaps.map(
              (m) =>
                html`<span class="map-chip special"
                  >${icon("star")}${translateText(`map.${m}`)}</span
                >`,
            )}
          </div>
          <p class="muted note">${icon("info")}${k("special_rule")}</p>`,
        "special",
      )}
    `;
  }

  // --- Registration ----------------------------------------------------------

  private renderRegistration(t: Tournament) {
    const k = (key: string) => this.k(t, key);
    const email = t.links.registrationEmail;
    const rules: [IconName, string][] = [
      ["userPlus", "registration"],
      ["globe", "region"],
      ["users", "eligibility"],
      ["duo", "subs"],
      ["swap", "rotation"],
      ["id", "details"],
    ];
    const forms: [IconName, string, string[]][] = [
      ["flag", "req_team", ["req_team_name", "req_team_region"]],
      ["duo", "req_players", ["req_player_id", "req_player_discord"]],
      ["userPlus", "req_sub", ["req_player_id", "req_player_discord"]],
    ];
    return html`
      ${
        t.registrationOpen
          ? nothing
          : html`<div class="closed-banner">
              <span class="cb-ic">${icon("lock")}</span>
              <div>
                <div class="cb-title">${k("reg_status_closed")}</div>
                <p>
                  ${this.k(t, "reg_status_closed_text", {
                    date: this.formatDate(isoDate(t.registrationClosedOn)),
                    count: t.teamCount,
                  })}
                </p>
              </div>
              <span class="cb-count"
                >${icon("users")}${g("teams_count", { count: t.teamCount })}</span
              >
            </div>`
      }
      ${this.section(
        this.head("check", k("roster_title")),
        html`<p class="muted">${k("roster_intro")}</p>
          <ul class="rules">
            ${rules.map(
              ([name, r]) =>
                html`<li>
                  <span class="rule-ic">${icon(name)}</span>
                  <span
                    ><b>${k(`rule_${r}`)}</b
                    ><span>${k(`rule_${r}_text`)}</span></span
                  >
                </li>`,
            )}
          </ul>`,
      )}
      ${this.section(
        this.head("id", k("required_title")),
        html`<div class="forms">
          ${forms.map(
            ([name, title, fields]) =>
              html`<div class="form-card">
                <div class="fc-head">${icon(name)}${k(title)}</div>
                <ul>
                  ${fields.map((f) => html`<li>${icon("check")}${k(f)}</li>`)}
                </ul>
              </div>`,
          )}
        </div>`,
      )}
      ${this.section(
        this.head("mail", k("method_title")),
        html`<a class="email" href="mailto:${email}">${icon("mail")}${email}</a>
          <p class="muted">${k("method_text")}</p>`,
      )}
    `;
  }

  // --- Prizes ----------------------------------------------------------------

  private renderPrizes(t: Tournament) {
    const k = (key: string, params?: Record<string, string | number>) =>
      this.k(t, key, params);
    const methods: [IconName, string, boolean][] = [
      ["gift", "pay_steam", false],
      ["gift", "pay_google", false],
      ["gift", "pay_apple", false],
      ["wallet", "pay_paypal", true],
      ["coin", "pay_crypto", true],
    ];
    const max = Math.max(...t.plutPlacements);
    return html`<section class="card trophy-card glow-frame gold-frame">
        <span class="frame-spin" aria-hidden="true"></span>
        <div class="trophy-inner">
          <span class="shine" aria-hidden="true"></span>
          <div class="trophy-art" aria-hidden="true">${icon("trophy")}</div>
          <div class="card-title center">${k("prize_title")}</div>
          <div class="prize-amount">${t.prizePool}</div>
          <div class="prize-label">${icon("medal")}${k("prize_first")}</div>
          <p class="muted">${k("prize_total")}</p>
          <div class="split">
            ${[1, 2].map(
              (n) =>
                html`<div class="half">
                  <span class="half-ic">${icon("users")}</span>
                  <span class="half-who">${k("prize_player", { n })}</span>
                  <b>${t.prizeShare}</b>
                </div>`,
            )}
          </div>
        </div>
      </section>
      ${this.section(
        this.head("wallet", k("prize_methods_title")),
        html`<div class="pay">
            ${methods.map(
              ([name, key, caveat]) =>
                html`<div class="pay-tile ${caveat ? "cav" : ""}">
                  <span class="pay-ic">${icon(name)}</span>
                  <b>${k(key)}</b>
                  ${
                    caveat
                      ? html`<small>${icon("info")}${k("pay_caveat")}</small>`
                      : nothing
                  }
                </div>`,
            )}
          </div>
          <p class="muted note">${icon("users")}${k("prize_contrib")}</p>`,
      )}
      <div class="duo-grid">
        ${this.section(
          this.head("medal", k("plut_title")),
          html`<p class="muted">${k("plut_note")}</p>
            <div class="podium">
              ${(["plut_second", "plut_third", "plut_fourth"] as const).map(
                (key, i) =>
                  html`<div class="pod p${i + 2}">
                    <span class="pod-amt"
                      >${k("plut_amount", { amount: t.plutPlacements[i] })}</span
                    >
                    <span
                      class="pod-bar"
                      style="height:${30 + (t.plutPlacements[i] / max) * 70}px"
                      ><b>${i + 2}</b></span
                    >
                    <span class="pod-place">${k(key)}</span>
                  </div>`,
              )}
            </div>`,
        )}
        ${this.section(
          this.head("sparkle", k("plut_quests")),
          html`<div class="quest">
            <span class="quest-ic">${icon("star")}</span>
            <b>${k("plut_quest_reward")}</b>
            <p class="muted">${k("plut_quests_text")}</p>
          </div>`,
          "quest-card",
        )}
      </div>`;
  }

  private renderFooter(t: Tournament) {
    return html`<footer class="updates">
      <span class="up-ic">${icon("chat")}</span>
      <div>
        <div class="card-title">${g("footer_title")}</div>
        <p class="text">${g("footer_updates")}</p>
        <p class="muted small">${g("footer_precedence")}</p>
      </div>
      ${this.discordButton(t)}
    </footer>`;
  }

  render() {
    const t = this.selected;
    return html`<div class="backdrop" @click=${() => this.remove()}></div>
      <div
        class="panel"
        role="dialog"
        aria-modal="true"
        tabindex="-1"
        aria-label=${g("title")}
        dir=${textDirection()}
      >
        <header>
          ${
            t
              ? html`<button class="ghost" @click=${() => this.back()}>
                  <span class="arw back">${icon("arrow")}</span> ${g("back")}
                </button>`
              : html`<span class="hdr-brand"
                  >${icon("trophy")}${g("title")}</span
                >`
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
    :host {
      --blue: #0084d1;
      --aqua: #3fa9f5;
      --cyan: #7dd3fc;
      --surface: #0a1322;
      --card: rgb(255 255 255 / 0.035);
      --card-2: rgb(255 255 255 / 0.06);
      --line: rgb(255 255 255 / 0.09);
      --line-2: rgb(255 255 255 / 0.16);
      --muted: rgb(255 255 255 / 0.6);
      --emea: #3fa9f5;
      --na: #f97316;
      --apac: #34d399;
      --ir: #c084fc;
      --live: #ef4444;
      --gold: #facc15;
      --gold-soft: #fde68a;
      --good: #86efac;
      --ease: cubic-bezier(0.2, 0.8, 0.2, 1);
      position: fixed;
      inset: 0;
      z-index: 100000;
      display: grid;
      place-items: center;
      font-family: Inter, Arial, sans-serif;
      color: #fff;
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
    p {
      margin: 0;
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
    .backdrop {
      position: absolute;
      inset: 0;
      background: rgb(2 6 15 / 0.65);
      backdrop-filter: blur(8px);
      -webkit-backdrop-filter: blur(8px);
      animation: fade 0.3s var(--ease);
    }
    .panel {
      position: relative;
      display: flex;
      flex-direction: column;
      width: min(1100px, calc(100vw - 32px));
      height: min(900px, calc(100dvh - 32px));
      background:
        radial-gradient(
          70% 40% at 50% 0%,
          rgb(0 132 209 / 0.16),
          transparent 70%
        ),
        linear-gradient(180deg, #0c172a, var(--surface) 40%);
      border: 1px solid var(--line);
      border-radius: 20px;
      box-shadow:
        0 30px 80px rgb(0 0 0 / 0.6),
        0 0 0 1px rgb(63 169 245 / 0.06);
      overflow: hidden;
      animation: panel-in 0.4s var(--ease);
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
      background: rgb(6 12 24 / 0.5);
    }
    .hdr-brand {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      font-weight: 800;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: rgb(255 255 255 / 0.7);
    }
    .hdr-brand .ic {
      color: var(--gold);
      font-size: 16px;
    }
    .icon-btn,
    .ghost {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      height: 34px;
      min-width: 34px;
      padding: 0 12px;
      border-radius: 10px;
      border: 1px solid var(--line);
      background: var(--card);
      color: rgb(255 255 255 / 0.8);
      font-size: 13px;
      font-weight: 700;
      cursor: pointer;
      transition:
        background 0.2s var(--ease),
        color 0.2s var(--ease),
        border-color 0.2s var(--ease);
    }
    .icon-btn {
      padding: 0;
      font-size: 16px;
    }
    .ghost {
      text-transform: uppercase;
      letter-spacing: 0.08em;
      font-size: 12px;
    }
    .icon-btn:hover,
    .ghost:hover {
      background: rgb(255 255 255 / 0.1);
      border-color: var(--line-2);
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
    .body {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      overflow-x: hidden;
      padding: 18px 20px 24px;
      scrollbar-width: thin;
      scrollbar-color: rgb(255 255 255 / 0.15) transparent;
    }
    .pane {
      display: flex;
      flex-direction: column;
      gap: 16px;
      animation: pane-in 0.35s var(--ease);
    }
    .pane-intro {
      color: var(--muted);
      font-size: 14px;
      line-height: 1.5;
    }
    .center {
      text-align: center;
      justify-content: center;
    }
    .muted {
      color: var(--muted);
      font-size: 13px;
      line-height: 1.5;
    }
    .small {
      font-size: 12px;
    }
    .text,
    .lead {
      font-size: 14px;
      line-height: 1.6;
      color: rgb(255 255 255 / 0.85);
    }
    .lead {
      font-size: 15px;
      font-weight: 600;
      color: #fff;
    }
    .note {
      display: flex;
      align-items: flex-start;
      gap: 8px;
      margin-top: 4px;
    }
    .note .ic {
      margin-top: 3px;
      color: var(--cyan);
    }
    .kicker {
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 0.2em;
      text-transform: uppercase;
      color: var(--cyan);
    }

    /* Status badge + live dot */
    .dot {
      position: relative;
      display: inline-block;
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--live);
      flex-shrink: 0;
    }
    .dot::after {
      content: "";
      position: absolute;
      inset: 0;
      border-radius: 50%;
      background: var(--live);
      animation: pulse 1.6s var(--ease) infinite;
    }
    .status {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 24px;
      padding: 0 10px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      background: rgb(255 255 255 / 0.08);
      border: 1px solid var(--line);
      flex-shrink: 0;
    }
    .status.live {
      background: rgb(239 68 68 / 0.16);
      border-color: rgb(239 68 68 / 0.5);
      color: #fecaca;
      box-shadow: 0 0 14px rgb(239 68 68 / 0.25);
    }
    .status.upcoming {
      color: #bae6fd;
      border-color: rgb(63 169 245 / 0.4);
    }

    /* Glowing frame: a slowly turning gradient behind a 1.5px gap. */
    .glow-frame {
      position: relative;
      isolation: isolate;
      display: block;
      overflow: hidden;
      padding: 1.5px;
      border: 0;
      border-radius: 20px;
      background: rgb(125 211 252 / 0.18);
      /* Static glow: an animated box-shadow would repaint every frame. */
      box-shadow:
        0 0 0 1px rgb(63 169 245 / 0.18),
        0 0 40px rgb(63 169 245 / 0.22),
        0 0 84px rgb(250 204 21 / 0.08);
    }
    /* A size container over the frame, so the turning square inside can be
       just big enough to cover the frame's diagonal. */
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
      width: hypot(100cqw, 100cqh);
      aspect-ratio: 1;
      background: conic-gradient(
        from 0deg,
        transparent 0 6%,
        rgb(63 169 245 / 0.9) 16%,
        #a5f3fc 21%,
        transparent 32% 50%,
        rgb(250 204 21 / 0.9) 66%,
        #fef3c7 70%,
        transparent 80%
      );
      transform: translate(-50%, -50%);
      animation: spin 8s linear infinite;
    }
    .shine {
      position: absolute;
      inset: 0;
      z-index: 0;
      pointer-events: none;
      background: linear-gradient(
        112deg,
        transparent 38%,
        rgb(255 255 255 / 0.07) 50%,
        transparent 62%
      );
      transform: translateX(-100%);
      animation: sweep 7s ease-in-out infinite;
    }
    .t-inner,
    .hero-inner,
    .trophy-inner {
      position: relative;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      border-radius: 18.5px;
      background:
        radial-gradient(
          90% 70% at 100% 0%,
          rgb(0 132 209 / 0.32),
          transparent 60%
        ),
        radial-gradient(
          60% 60% at 0% 100%,
          rgb(250 204 21 / 0.07),
          transparent 70%
        ),
        linear-gradient(160deg, #13243f, #0a1424 70%);
    }
    .t-inner > *:not(.shine),
    .hero-inner > *:not(.shine),
    .trophy-inner > *:not(.shine) {
      position: relative;
      z-index: 1;
    }
    .crest {
      flex-shrink: 0;
      width: 58px;
      height: 66px;
      filter: drop-shadow(0 0 14px rgb(63 169 245 / 0.45));
    }
    .crest.crest-xl {
      width: 78px;
      height: 88px;
    }

    /* List */
    .pane.list {
      max-width: 820px;
      margin: 0 auto;
      gap: 22px;
    }
    .list-hero {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 8px;
      padding: 18px 0 4px;
      text-align: center;
    }
    .list-title {
      margin: 0;
      font-size: 44px;
      font-weight: 900;
      line-height: 1;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      background: linear-gradient(180deg, #fff 30%, #9bd4ff);
      -webkit-background-clip: text;
      background-clip: text;
      color: transparent;
      filter: drop-shadow(0 0 22px rgb(63 169 245 / 0.35));
    }
    .list-hero .pane-intro {
      max-width: 520px;
    }
    .group {
      display: flex;
      flex-direction: column;
      align-items: stretch;
      gap: 12px;
    }
    .group-title {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      font-size: 12px;
      font-weight: 800;
      letter-spacing: 0.16em;
      text-transform: uppercase;
      color: rgb(255 255 255 / 0.65);
    }
    .count {
      min-width: 20px;
      height: 20px;
      padding: 0 6px;
      border-radius: 10px;
      background: rgb(255 255 255 / 0.08);
      font-size: 11px;
      font-weight: 800;
      line-height: 20px;
      text-align: center;
      letter-spacing: 0;
      color: rgb(255 255 255 / 0.8);
    }
    .empty {
      padding: 16px;
      border-radius: 14px;
      border: 1px dashed var(--line);
      color: var(--muted);
      font-size: 13px;
      text-align: center;
    }
    .empty-row {
      display: flex;
      flex-wrap: wrap;
      justify-content: center;
      gap: 8px;
    }
    .empty-pill {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 6px 12px 6px 14px;
      border-radius: 999px;
      border: 1px dashed var(--line-2);
      color: var(--muted);
      font-size: 12px;
    }
    .empty-pill b {
      color: rgb(255 255 255 / 0.75);
      font-size: 11px;
      letter-spacing: 0.14em;
      text-transform: uppercase;
    }
    .t-card {
      width: 100%;
      text-align: start;
      cursor: pointer;
      transition: transform 0.3s var(--ease);
    }
    .t-card:hover,
    .t-card:focus-visible {
      transform: translateY(-3px);
    }
    .t-card:focus-visible {
      outline: 2px solid var(--cyan);
      outline-offset: 3px;
    }
    @media (forced-colors: active) {
      .t-card:focus-visible {
        outline-color: CanvasText;
      }
    }
    .t-inner {
      gap: 14px;
      padding: 20px 22px;
    }
    .t-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    .org {
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: rgb(255 255 255 / 0.55);
    }
    .t-brand {
      display: flex;
      align-items: center;
      gap: 16px;
    }
    .t-titles {
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-width: 0;
    }
    .t-name {
      font-size: 26px;
      font-weight: 900;
      line-height: 1.12;
      text-shadow: 0 2px 18px rgb(0 0 0 / 0.4);
    }
    .t-sub {
      font-size: 13px;
      font-weight: 700;
      color: var(--aqua);
    }
    .chips {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .chip {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      height: 30px;
      padding: 0 11px;
      border-radius: 9px;
      border: 1px solid var(--line);
      background: rgb(255 255 255 / 0.05);
      font-size: 12.5px;
      font-weight: 700;
    }
    .chip .ic {
      font-size: 15px;
      color: var(--cyan);
    }
    .chip.gold {
      border-color: rgb(250 204 21 / 0.4);
      background: rgb(250 204 21 / 0.08);
      color: var(--gold-soft);
    }
    .chip.gold .ic {
      color: var(--gold);
    }
    .next-up {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px 12px;
      padding: 10px 14px;
      border-radius: 12px;
      border: 1px solid rgb(63 169 245 / 0.35);
      background: linear-gradient(
        90deg,
        rgb(63 169 245 / 0.16),
        rgb(63 169 245 / 0.03)
      );
    }
    .next-label {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      font-weight: 900;
      letter-spacing: 0.16em;
      text-transform: uppercase;
      color: var(--cyan);
    }
    .next-label .ic {
      color: var(--gold);
      font-size: 14px;
    }
    .next-date {
      font-size: 15px;
      font-weight: 900;
    }
    .next-stages {
      display: flex;
      flex-wrap: wrap;
      gap: 6px 12px;
    }
    .next-stage {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 13px;
      font-weight: 700;
      color: rgb(255 255 255 / 0.85);
    }
    .mini-title,
    .card-title {
      font-size: 12px;
      font-weight: 800;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: rgb(255 255 255 / 0.55);
    }
    .days {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: -6px;
    }
    .day {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 5px 10px;
      border-radius: 8px;
      background: rgb(255 255 255 / 0.04);
      border: 1px solid var(--line);
      font-size: 12px;
      color: rgb(255 255 255 / 0.75);
    }
    .day b {
      color: #fff;
    }
    .day.now {
      border-color: rgb(63 169 245 / 0.6);
      background: rgb(63 169 245 / 0.12);
    }
    .swatch {
      display: inline-block;
      width: 8px;
      height: 8px;
      border-radius: 2px;
      background: currentColor;
      flex-shrink: 0;
    }
    .emea .swatch,
    .rtag.emea {
      background: var(--emea);
    }
    .na .swatch,
    .rtag.na {
      background: var(--na);
    }
    .apac .swatch,
    .rtag.apac {
      background: var(--apac);
    }
    .rtag.ir,
    .ir .swatch {
      background: var(--ir);
    }
    .all .swatch {
      background: var(--gold-soft);
    }
    .today {
      padding: 1px 6px;
      border-radius: 6px;
      background: var(--blue);
      color: #fff;
      font-size: 10px;
      font-weight: 800;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      white-space: nowrap;
    }
    .t-foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
      padding-top: 14px;
      border-top: 1px solid var(--line);
    }
    .cta {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 10px 16px;
      border-radius: 11px;
      background: linear-gradient(180deg, #1597e5, var(--blue));
      color: #fff;
      font-size: 13px;
      font-weight: 900;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      white-space: nowrap;
      box-shadow:
        0 0 0 1px rgb(125 211 252 / 0.35) inset,
        0 6px 20px rgb(0 132 209 / 0.4);
      transition:
        box-shadow 0.25s var(--ease),
        transform 0.25s var(--ease);
    }
    .cta .arw {
      transition: transform 0.25s var(--ease);
    }
    .t-card:hover .cta {
      box-shadow:
        0 0 0 1px rgb(125 211 252 / 0.6) inset,
        0 8px 28px rgb(0 132 209 / 0.6);
    }
    .t-card:hover .cta .arw {
      transform: translateX(3px);
    }
    [dir="rtl"] .t-card:hover .cta .arw {
      transform: scaleX(-1) translateX(3px);
    }

    /* Info header */
    .hero {
      flex-shrink: 0;
    }
    .hero-inner {
      gap: 16px;
      padding: 22px 22px 18px;
      background:
        repeating-linear-gradient(
          90deg,
          rgb(255 255 255 / 0.025) 0 1px,
          transparent 1px 44px
        ),
        radial-gradient(
          70% 90% at 100% 0%,
          rgb(0 132 209 / 0.38),
          transparent 60%
        ),
        radial-gradient(
          50% 70% at 0% 100%,
          rgb(250 204 21 / 0.08),
          transparent 70%
        ),
        linear-gradient(160deg, #13243f, #0a1424 70%);
    }
    .hero-brand {
      display: flex;
      align-items: center;
      gap: 18px;
    }
    .hero-titles {
      display: flex;
      flex-direction: column;
      gap: 6px;
      min-width: 0;
    }
    .hero-top {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 10px;
    }
    h2 {
      margin: 0;
      font-size: 30px;
      font-weight: 900;
      line-height: 1.1;
      text-shadow: 0 2px 22px rgb(0 0 0 / 0.45);
    }
    .stats {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
      gap: 8px;
    }
    .stat {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 10px 12px;
      border-radius: 12px;
      background: rgb(4 10 20 / 0.45);
      border: 1px solid var(--line);
      min-width: 0;
    }
    .stat-ic {
      display: grid;
      place-items: center;
      width: 34px;
      height: 34px;
      flex-shrink: 0;
      border-radius: 10px;
      background: rgb(63 169 245 / 0.14);
      color: var(--cyan);
      font-size: 18px;
    }
    .stat.gold .stat-ic {
      background: rgb(250 204 21 / 0.14);
      color: var(--gold);
    }
    .stat-text {
      display: flex;
      flex-direction: column;
      flex: 1;
      min-width: 0;
    }
    .stat-label {
      font-size: 10px;
      font-weight: 800;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      color: rgb(255 255 255 / 0.5);
      /* Wrap rather than cut a label off ("Current week"). */
      overflow-wrap: anywhere;
      line-height: 1.3;
    }
    .stat-value {
      font-size: 17px;
      font-weight: 900;
      line-height: 1.25;
      overflow-wrap: anywhere;
    }
    .stat.gold .stat-value {
      color: var(--gold-soft);
    }
    .stat-sub {
      font-size: 11px;
      line-height: 1.3;
      color: var(--muted);
    }

    /* Tabs */
    .tabs {
      position: sticky;
      top: -18px;
      z-index: 2;
      display: flex;
      gap: 2px;
      margin: 14px -20px 16px;
      padding: 0 14px;
      background: rgb(10 19 34 / 0.92);
      backdrop-filter: blur(8px);
      -webkit-backdrop-filter: blur(8px);
      border-bottom: 1px solid var(--line);
      overflow-x: auto;
      scrollbar-width: none;
    }
    .tabs::-webkit-scrollbar {
      display: none;
    }
    .tabs button {
      position: relative;
      flex-shrink: 0;
      padding: 14px 12px;
      border: 0;
      background: none;
      color: rgb(255 255 255 / 0.6);
      font-size: 12.5px;
      font-weight: 800;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      white-space: nowrap;
      cursor: pointer;
      transition: color 0.2s var(--ease);
    }
    .tabs button:focus-visible {
      outline-offset: -4px;
      border-radius: 8px;
    }
    .tabs button:hover,
    .tabs button.active {
      color: #fff;
    }
    .tabs button.active {
      text-shadow: 0 0 12px rgb(63 169 245 / 0.6);
    }
    .tabs button::after {
      content: "";
      position: absolute;
      left: 10px;
      right: 10px;
      bottom: 0;
      height: 3px;
      border-radius: 3px 3px 0 0;
      background: linear-gradient(90deg, var(--aqua), var(--cyan));
      box-shadow: 0 0 12px rgb(63 169 245 / 0.8);
      transform: scaleX(0);
      transition: transform 0.25s var(--ease);
    }
    .tabs button.active::after {
      transform: scaleX(1);
    }

    /* Cards and callouts */
    .card {
      display: flex;
      flex-direction: column;
      gap: 12px;
      padding: 18px 20px;
      border-radius: 16px;
      border: 1px solid var(--line);
      background:
        linear-gradient(180deg, rgb(255 255 255 / 0.045), transparent 60%),
        rgb(255 255 255 / 0.015);
      min-width: 0;
    }
    .card-title {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
      color: rgb(255 255 255 / 0.85);
    }
    .head-ic {
      display: inline-grid;
      place-items: center;
      width: 26px;
      height: 26px;
      border-radius: 8px;
      background: rgb(63 169 245 / 0.14);
      color: var(--cyan);
      font-size: 15px;
    }
    .head-ic.gold {
      background: rgb(250 204 21 / 0.14);
      color: var(--gold);
    }
    .card-title .fmt {
      margin-inline-start: auto;
    }
    .rtag {
      display: inline-block;
      width: 10px;
      height: 10px;
      border-radius: 3px;
      flex-shrink: 0;
    }
    .callout {
      display: flex;
      align-items: flex-start;
      gap: 12px;
      padding: 14px 16px;
      border-radius: 14px;
      border: 1px solid rgb(63 169 245 / 0.35);
      background: rgb(63 169 245 / 0.07);
    }
    .callout.warn {
      border-color: rgb(250 204 21 / 0.35);
      background: rgb(250 204 21 / 0.06);
    }
    .callout-ic {
      display: grid;
      place-items: center;
      width: 32px;
      height: 32px;
      flex-shrink: 0;
      border-radius: 10px;
      background: rgb(250 204 21 / 0.14);
      color: var(--gold);
      font-size: 18px;
    }
    .callout-title {
      margin-bottom: 4px;
      font-size: 13px;
      font-weight: 900;
    }
    .callout p {
      font-size: 13.5px;
      line-height: 1.55;
      color: rgb(255 255 255 / 0.8);
    }
    .duo-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 16px;
      align-items: start;
    }

    /* Region slot pills */
    .qs {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .q {
      --c: #fff;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 8px;
      border-radius: 7px;
      border: 1px solid color-mix(in srgb, var(--c) 55%, transparent);
      background: color-mix(in srgb, var(--c) 14%, transparent);
      font-size: 12px;
      font-weight: 800;
      white-space: nowrap;
    }
    .q small {
      font-size: 9.5px;
      font-weight: 800;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: rgb(255 255 255 / 0.6);
    }
    .q.emea {
      --c: var(--emea);
    }
    .q.na {
      --c: var(--na);
    }
    .q.apac {
      --c: var(--apac);
    }
    .q.ir {
      --c: var(--ir);
    }

    /* Overview: road to the title */
    .flow {
      display: grid;
      grid-template-columns: minmax(0, 1.25fr) 34px minmax(0, 1fr) 34px minmax(
          0,
          1fr
        );
      align-items: center;
      gap: 8px;
    }
    .flow-col {
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-width: 0;
    }
    .flow-step {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 11px;
      font-weight: 900;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: rgb(255 255 255 / 0.6);
    }
    .flow-step span {
      display: grid;
      place-items: center;
      width: 20px;
      height: 20px;
      border-radius: 50%;
      background: rgb(63 169 245 / 0.2);
      color: var(--cyan);
      font-size: 11px;
      letter-spacing: 0;
    }
    .flow-step.gold {
      color: var(--gold-soft);
    }
    .flow-step.gold span {
      background: rgb(250 204 21 / 0.2);
      color: var(--gold);
    }
    .flow-region,
    .flow-box {
      --c: var(--line-2);
      display: flex;
      flex-direction: column;
      gap: 7px;
      padding: 10px 12px;
      border-radius: 12px;
      border: 1px solid var(--line);
      border-inline-start: 3px solid var(--c);
      background: rgb(0 0 0 / 0.22);
    }
    .flow-region.emea {
      --c: var(--emea);
    }
    .flow-region.na {
      --c: var(--na);
    }
    .flow-region.apac {
      --c: var(--apac);
    }
    .fr-head {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
      font-size: 13px;
    }
    .fr-full {
      font-size: 11px;
      color: var(--muted);
    }
    .fr-cap {
      font-size: 12px;
      line-height: 1.4;
      color: rgb(255 255 255 / 0.7);
    }
    .flow-box.ir {
      --c: var(--ir);
      background: rgb(192 132 252 / 0.07);
      box-shadow: 0 0 24px rgb(192 132 252 / 0.08);
    }
    .flow-box.gf {
      --c: var(--gold);
      background: linear-gradient(
        180deg,
        rgb(250 204 21 / 0.08),
        rgb(250 204 21 / 0.02)
      );
      box-shadow: 0 0 28px rgb(250 204 21 / 0.08);
    }
    .flow-out {
      display: flex;
      align-items: center;
      gap: 6px;
      color: var(--ir);
    }
    .flow-champ {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      font-weight: 800;
      color: var(--gold-soft);
    }
    .flow-champ .ic {
      font-size: 18px;
      color: var(--gold);
      filter: drop-shadow(0 0 6px rgb(250 204 21 / 0.6));
    }
    .flow-arrow {
      display: grid;
      place-items: center;
      align-self: center;
      width: 34px;
      height: 34px;
      border-radius: 50%;
      border: 1px solid var(--line-2);
      background: rgb(255 255 255 / 0.04);
      color: var(--cyan);
      font-size: 16px;
    }
    [dir="rtl"] .flow-arrow .ic,
    [dir="rtl"] .merge-arrow .ic {
      transform: scaleX(-1);
    }
    .gf-slots,
    .field {
      margin: 0;
      padding: 0;
      list-style: none;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .slot {
      --c: #fff;
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 4px 10px;
      padding: 8px 12px;
      border-radius: 10px;
      border: 1px solid color-mix(in srgb, var(--c) 45%, transparent);
      background: linear-gradient(
        90deg,
        color-mix(in srgb, var(--c) 18%, transparent),
        transparent
      );
    }
    .slot.emea {
      --c: var(--emea);
    }
    .slot.apac {
      --c: var(--apac);
    }
    .slot.ir {
      --c: var(--ir);
    }
    .slot-num {
      font-size: 11px;
      font-weight: 900;
      color: var(--c);
      font-variant-numeric: tabular-nums;
    }
    .slot-name {
      font-size: 13px;
      font-weight: 800;
    }
    .slot-from {
      margin-inline-start: auto;
      font-size: 12px;
      color: var(--muted);
    }

    /* Facts */
    .facts {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 10px;
    }
    .fact {
      display: flex;
      flex-direction: column;
      gap: 2px;
      padding: 14px;
      border-radius: 14px;
      border: 1px solid var(--line);
      background: var(--card);
    }
    .fact-ic {
      display: grid;
      place-items: center;
      width: 32px;
      height: 32px;
      margin-bottom: 6px;
      border-radius: 10px;
      background: rgb(63 169 245 / 0.14);
      color: var(--cyan);
      font-size: 17px;
    }
    .fact.gold .fact-ic {
      background: rgb(250 204 21 / 0.14);
      color: var(--gold);
    }
    .fact-value {
      font-size: 28px;
      font-weight: 900;
      line-height: 1.1;
    }
    .fact.gold .fact-value {
      color: var(--gold-soft);
    }
    .fact-label {
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 0.1em;
      text-transform: uppercase;
    }
    .fact-note {
      font-size: 12px;
      color: var(--muted);
    }

    /* Format */
    .fmt {
      display: inline-flex;
      align-items: center;
      height: 22px;
      padding: 0 8px;
      border-radius: 6px;
      font-size: 11px;
      font-weight: 900;
      letter-spacing: 0.04em;
      white-space: nowrap;
      text-transform: none;
      border: 1px solid rgb(125 211 252 / 0.45);
      background: rgb(63 169 245 / 0.15);
      color: var(--cyan);
    }
    .fmt.sd {
      border-color: rgb(248 113 113 / 0.5);
      background: rgb(239 68 68 / 0.14);
      color: #fca5a5;
    }
    .fmt.ft2wp,
    .fmt.ft2wpp {
      border-color: rgb(192 132 252 / 0.5);
      background: rgb(192 132 252 / 0.14);
      color: #e9d5ff;
    }
    .fmt.bo3 {
      border-color: rgb(52 211 153 / 0.5);
      background: rgb(52 211 153 / 0.12);
      color: #a7f3d0;
    }
    .fmt.match {
      border-color: var(--line-2);
      background: rgb(255 255 255 / 0.07);
      color: rgb(255 255 255 / 0.85);
    }
    .region-card {
      --c: var(--line-2);
      border-top: 3px solid var(--c);
    }
    .region-card.emea {
      --c: var(--emea);
    }
    .region-card.na {
      --c: var(--na);
    }
    .region-card.apac {
      --c: var(--apac);
    }
    .rc-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 6px 12px;
    }
    .rc-name {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font-size: 15px;
      font-weight: 900;
      letter-spacing: 0.06em;
      text-transform: uppercase;
    }
    .rc-name .swatch {
      width: 10px;
      height: 10px;
    }
    .rc-goal {
      padding: 3px 10px;
      border-radius: 999px;
      border: 1px solid color-mix(in srgb, var(--c) 45%, transparent);
      background: color-mix(in srgb, var(--c) 12%, transparent);
      font-size: 12px;
      font-weight: 800;
    }
    .steps {
      display: grid;
      grid-template-columns: repeat(var(--n), minmax(0, 1fr));
      gap: 26px;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .step {
      position: relative;
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 12px;
      border-radius: 12px;
      border: 1px solid var(--line);
      background: rgb(0 0 0 / 0.22);
    }
    .step:not(:last-child)::after {
      content: "";
      position: absolute;
      top: 50%;
      inset-inline-end: -20px;
      width: 14px;
      height: 14px;
      border-top: 2px solid color-mix(in srgb, var(--c) 80%, transparent);
      border-inline-end: 2px solid color-mix(in srgb, var(--c) 80%, transparent);
      transform: translateY(-50%) rotate(45deg);
    }
    [dir="rtl"] .step:not(:last-child)::after {
      transform: translateY(-50%) rotate(-45deg);
    }
    .step-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }
    .step-n {
      display: grid;
      place-items: center;
      width: 22px;
      height: 22px;
      border-radius: 50%;
      background: color-mix(in srgb, var(--c) 22%, transparent);
      color: var(--c);
      font-size: 11px;
      font-weight: 900;
    }
    .fmts {
      display: inline-flex;
      flex-wrap: wrap;
      gap: 4px;
    }
    .step-name {
      font-size: 14px;
      font-weight: 900;
      line-height: 1.25;
    }
    .step-field {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      color: rgb(255 255 255 / 0.65);
    }
    .step-field .ic {
      color: var(--c);
    }
    .step-note {
      font-size: 11.5px;
      color: #e9d5ff;
    }
    .outs {
      display: flex;
      flex-direction: column;
      gap: 5px;
      margin: 4px 0 0;
      padding: 8px 0 0;
      border-top: 1px solid var(--line);
      list-style: none;
    }
    .outs li {
      display: flex;
      align-items: flex-start;
      gap: 7px;
      font-size: 12.5px;
      line-height: 1.35;
      color: rgb(255 255 255 / 0.82);
    }
    .out-ic {
      display: grid;
      place-items: center;
      width: 18px;
      height: 18px;
      flex-shrink: 0;
      border-radius: 5px;
      font-size: 12px;
      background: rgb(255 255 255 / 0.08);
      color: rgb(255 255 255 / 0.7);
    }
    [dir="rtl"] .out-ic.adv .ic,
    [dir="rtl"] .out-ic.po .ic,
    [dir="rtl"] .scen-out .ic {
      transform: scaleX(-1);
    }
    .out-ic.gf {
      background: rgb(250 204 21 / 0.18);
      color: var(--gold);
    }
    .outs li.gf {
      color: var(--gold-soft);
      font-weight: 700;
    }
    .out-ic.po {
      background: rgb(192 132 252 / 0.18);
      color: var(--ir);
    }
    .out-ic.adv {
      background: rgb(63 169 245 / 0.16);
      color: var(--cyan);
    }
    .out-ic.out {
      background: rgb(239 68 68 / 0.16);
      color: #fca5a5;
    }
    .outs li.out,
    .outs li.info {
      color: var(--muted);
    }
    .merge {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto minmax(0, 0.8fr);
      align-items: center;
      gap: 10px;
    }
    .merge-in {
      display: flex;
      flex-direction: column;
      gap: 6px;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .merge-in li {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      color: var(--muted);
    }
    .merge-in .q {
      min-width: 58px;
      justify-content: center;
    }
    .merge-arrow {
      color: var(--ir);
      font-size: 20px;
    }
    .merge-out {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 6px;
      padding: 12px;
      border-radius: 12px;
      border: 1px solid rgb(192 132 252 / 0.45);
      background: rgb(192 132 252 / 0.1);
      box-shadow: 0 0 24px rgb(192 132 252 / 0.12);
    }
    .merge-out b {
      font-size: 14px;
      color: #e9d5ff;
    }
    .merge-out span:last-child {
      font-size: 12px;
      color: rgb(255 255 255 / 0.7);
    }
    .tbd {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 12px;
      border-radius: 10px;
      border: 1px dashed rgb(250 204 21 / 0.4);
      color: var(--gold-soft);
      font-size: 12.5px;
      font-weight: 700;
    }
    .gf-card {
      border-color: rgb(250 204 21 / 0.22);
    }
    .struck {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .struck li {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 6px 12px;
      border-radius: 999px;
      border: 1px solid rgb(239 68 68 / 0.3);
      background: rgb(239 68 68 / 0.06);
      font-size: 12.5px;
      color: rgb(255 255 255 / 0.6);
    }
    .struck .ic {
      color: #f87171;
    }
    .struck s {
      text-decoration-color: rgb(248 113 113 / 0.8);
    }

    /* Rules */
    .gloss {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
      gap: 10px;
    }
    .gl {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 12px;
      border-radius: 12px;
      border: 1px solid var(--line);
      background: rgb(0 0 0 / 0.22);
    }
    .gl-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .gl b {
      font-size: 13.5px;
    }
    .gl p {
      font-size: 12.5px;
      line-height: 1.45;
      color: rgb(255 255 255 / 0.75);
    }
    .gl .gl-used {
      font-size: 11.5px;
      color: var(--muted);
    }
    .gl-used span {
      font-weight: 800;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      font-size: 10px;
      color: rgb(255 255 255 / 0.5);
    }
    .pips {
      display: inline-flex;
      gap: 4px;
    }
    .pips i {
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: var(--cyan);
      box-shadow: 0 0 6px rgb(125 211 252 / 0.6);
    }
    .pips i.off {
      background: transparent;
      border: 1.5px solid rgb(255 255 255 / 0.3);
      box-shadow: none;
    }
    .scens {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 10px;
    }
    .scen {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding: 12px;
      border-radius: 12px;
      border: 1px solid rgb(192 132 252 / 0.25);
      background: linear-gradient(
        180deg,
        rgb(192 132 252 / 0.08),
        rgb(0 0 0 / 0.15)
      );
    }
    .scen-top {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .scen-id {
      display: grid;
      place-items: center;
      width: 26px;
      height: 26px;
      border-radius: 8px;
      background: var(--ir);
      color: #1e0b33;
      font-size: 14px;
      font-weight: 900;
    }
    .scen-when {
      font-size: 13px;
      font-weight: 900;
    }
    .games {
      display: flex;
      gap: 4px;
    }
    .games i {
      display: grid;
      place-items: center;
      flex: 1;
      height: 18px;
      border-radius: 5px;
      border: 1px solid var(--line);
      font-size: 10px;
      font-style: normal;
      font-weight: 800;
      color: rgb(255 255 255 / 0.3);
    }
    .games i.on {
      border-color: rgb(192 132 252 / 0.5);
      background: rgb(192 132 252 / 0.25);
      color: #fff;
    }
    .scen-if {
      font-size: 12.5px;
      font-weight: 800;
      color: #e9d5ff;
    }
    .scen-out,
    .ticks,
    .dos,
    .checkin,
    .rules,
    .form-card ul {
      display: flex;
      flex-direction: column;
      gap: 6px;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .scen-out li,
    .ticks li,
    .dos li {
      display: flex;
      align-items: flex-start;
      gap: 8px;
      font-size: 12.5px;
      line-height: 1.4;
      color: rgb(255 255 255 / 0.82);
    }
    .scen-out .ic {
      margin-top: 2px;
      color: var(--ir);
    }
    .ticks li {
      font-size: 13.5px;
    }
    .ticks .ic {
      margin-top: 2px;
      color: var(--good);
      font-size: 15px;
    }
    .ticks.plain .ic {
      color: var(--cyan);
    }
    .dos li {
      padding: 8px 10px;
      border-radius: 10px;
      font-size: 13px;
      background: rgb(255 255 255 / 0.03);
    }
    .dos .ic {
      margin-top: 1px;
      font-size: 16px;
    }
    .dos .do .ic {
      color: var(--good);
    }
    .dos .dont .ic {
      color: #f87171;
    }
    .dos .warn .ic {
      color: var(--gold);
    }
    .cmp {
      display: flex;
      flex-direction: column;
      border-radius: 12px;
      border: 1px solid var(--line);
      overflow: hidden;
    }
    .cmp-row {
      display: grid;
      grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr) minmax(0, 1fr);
      align-items: center;
    }
    .cmp-row > span {
      padding: 10px 12px;
      font-size: 13px;
    }
    .cmp-row:not(.cmp-head) {
      border-top: 1px solid var(--line);
    }
    .cmp-head > span {
      font-size: 10.5px;
      font-weight: 800;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      color: rgb(255 255 255 / 0.55);
      text-align: center;
    }
    .cmp-head {
      background: rgb(255 255 255 / 0.04);
    }
    .cmp-label {
      display: flex;
      align-items: center;
      gap: 10px;
      color: rgb(255 255 255 / 0.82);
    }
    .cmp-label .ic {
      font-size: 16px;
      color: var(--cyan);
    }
    .cmp-val {
      text-align: center;
      font-weight: 900;
    }
    .cmp-row.diff .cmp-val {
      color: var(--gold-soft);
    }
    .cmp-row.diff {
      background: rgb(250 204 21 / 0.04);
    }

    /* Schedule timeline */
    .title-week {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      margin-inline-start: auto;
      padding: 3px 10px;
      border-radius: 999px;
      border: 1px solid rgb(239 68 68 / 0.45);
      background: rgb(239 68 68 / 0.12);
      color: #fecaca;
      font-size: 11px;
    }
    .tl {
      display: grid;
      grid-auto-flow: column;
      grid-auto-columns: minmax(0, 1fr);
      margin: 6px 0 0;
      padding: 0;
      list-style: none;
    }
    .tl-node {
      position: relative;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 8px;
      padding: 0 4px;
      text-align: center;
    }
    /* Track segment from this node to the next. */
    .tl-node::before {
      content: "";
      position: absolute;
      top: 37px;
      inset-inline-start: 50%;
      width: 100%;
      height: 2px;
      background: repeating-linear-gradient(
        90deg,
        rgb(255 255 255 / 0.25) 0 6px,
        transparent 6px 11px
      );
    }
    .tl-node.done::before {
      background: linear-gradient(90deg, var(--good), var(--aqua));
      box-shadow: 0 0 8px rgb(63 169 245 / 0.5);
    }
    .tl-node:last-child::before {
      display: none;
    }
    .tl-date {
      height: 18px;
      font-size: 12px;
      font-weight: 900;
      white-space: nowrap;
    }
    .tl-dot {
      position: relative;
      z-index: 1;
      display: grid;
      place-items: center;
      width: 26px;
      height: 26px;
      border-radius: 50%;
      border: 2px solid rgb(255 255 255 / 0.3);
      background: #0c1729;
      font-size: 13px;
    }
    .tl-node.done .tl-dot {
      border-color: var(--good);
      background: #0f2a22;
      color: var(--good);
    }
    .tl-node.next .tl-dot {
      border-color: var(--aqua);
      box-shadow: 0 0 0 4px rgb(63 169 245 / 0.2);
      animation: ring 2s ease-in-out infinite;
    }
    .tl-node.final .tl-dot {
      width: 32px;
      height: 32px;
      margin-top: -3px;
      border-color: var(--gold);
      color: var(--gold);
      box-shadow: 0 0 16px rgb(250 204 21 / 0.4);
    }
    .tl-node.marker .tl-dot {
      width: 14px;
      height: 14px;
      margin: 6px 0;
      border: 0;
      background: var(--blue);
      box-shadow: 0 0 0 5px rgb(0 132 209 / 0.3);
    }
    .tl-node.marker .tl-date {
      color: var(--cyan);
    }
    .tl-body {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 6px;
    }
    .tl-state {
      padding: 1px 7px;
      border-radius: 6px;
      border: 1px solid var(--line);
      font-size: 9.5px;
      font-weight: 900;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      color: var(--muted);
    }
    .tl-state.done {
      color: var(--good);
      border-color: rgb(134 239 172 / 0.35);
    }
    .tl-state.next {
      color: #fff;
      border-color: transparent;
      background: var(--blue);
    }
    .tl-state.today {
      color: #fff;
      background: var(--blue);
    }
    .tl-stage {
      display: flex;
      align-items: flex-start;
      gap: 6px;
      text-align: start;
      font-size: 12px;
      line-height: 1.3;
    }
    .tl-stage .swatch {
      margin-top: 4px;
    }
    .tl-stage b {
      display: block;
      font-weight: 800;
    }
    .tl-stage small {
      display: block;
      font-size: 11px;
      color: var(--muted);
    }
    .tl-node.done .tl-stage b {
      color: rgb(255 255 255 / 0.65);
    }
    .weekly {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 10px;
    }
    .wk {
      --c: var(--line-2);
      position: relative;
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding: 14px;
      border-radius: 14px;
      border: 1px solid var(--line);
      border-top: 3px solid var(--c);
      background: rgb(0 0 0 / 0.22);
    }
    .wk.emea {
      --c: var(--emea);
    }
    .wk.na {
      --c: var(--na);
    }
    .wk.apac {
      --c: var(--apac);
    }
    .wk.now {
      border-color: rgb(63 169 245 / 0.55);
      border-top-color: var(--c);
      box-shadow: 0 0 24px rgb(63 169 245 / 0.18);
    }
    .wk .today {
      position: absolute;
      top: 12px;
      inset-inline-end: 12px;
    }
    .wk-day {
      font-size: 11px;
      font-weight: 900;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: rgb(255 255 255 / 0.6);
    }
    .wk-time {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 26px;
      font-weight: 900;
      font-variant-numeric: tabular-nums;
    }
    .wk-time .ic {
      font-size: 18px;
      color: var(--c);
    }
    .wk-region {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 13px;
      font-weight: 700;
    }
    .checkin {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 10px;
      counter-reset: ci;
    }
    .checkin li {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 8px;
      padding: 12px;
      border-radius: 12px;
      border: 1px solid var(--line);
      background: rgb(0 0 0 / 0.2);
      font-size: 13px;
      font-weight: 700;
      line-height: 1.35;
    }
    .ci-ic {
      display: grid;
      place-items: center;
      width: 32px;
      height: 32px;
      border-radius: 10px;
      background: rgb(63 169 245 / 0.14);
      color: var(--cyan);
      font-size: 17px;
    }
    .checkin li.bad .ci-ic {
      background: rgb(239 68 68 / 0.16);
      color: #fca5a5;
    }

    /* Maps */
    .pane-title {
      margin: 0 0 12px;
    }
    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
    .map-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 12px;
    }
    .map-col {
      --c: var(--line-2);
      border-top: 3px solid var(--c);
    }
    .map-col.emea {
      --c: var(--emea);
    }
    .map-col.na {
      --c: var(--na);
    }
    .map-col.apac {
      --c: var(--apac);
    }
    .map-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .map-count {
      font-size: 11px;
      font-weight: 800;
      color: var(--muted);
    }
    .map-chips {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .map-chip {
      --c: var(--line-2);
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 10px;
      border-radius: 9px;
      border: 1px solid color-mix(in srgb, var(--c) 40%, transparent);
      background: color-mix(in srgb, var(--c) 9%, transparent);
      font-size: 12.5px;
      font-weight: 700;
    }
    .map-col .map-chip {
      --c: inherit;
    }
    .map-col.emea .map-chip {
      --c: var(--emea);
    }
    .map-col.na .map-chip {
      --c: var(--na);
    }
    .map-col.apac .map-chip {
      --c: var(--apac);
    }
    .map-chip .ic {
      color: var(--c);
    }
    .map-chip.special {
      --c: var(--gold);
      color: var(--gold-soft);
      box-shadow: 0 0 14px rgb(250 204 21 / 0.1);
    }
    .special {
      border-color: rgb(250 204 21 / 0.28);
      background:
        radial-gradient(
          70% 100% at 0% 0%,
          rgb(250 204 21 / 0.08),
          transparent 70%
        ),
        var(--card);
    }

    /* Registration */
    .closed-banner {
      display: flex;
      align-items: center;
      gap: 14px;
      padding: 16px 18px;
      border-radius: 16px;
      border: 1px solid rgb(239 68 68 / 0.4);
      background: linear-gradient(
        90deg,
        rgb(239 68 68 / 0.14),
        rgb(239 68 68 / 0.03)
      );
    }
    .cb-ic {
      display: grid;
      place-items: center;
      width: 42px;
      height: 42px;
      flex-shrink: 0;
      border-radius: 12px;
      background: rgb(239 68 68 / 0.2);
      color: #fca5a5;
      font-size: 22px;
    }
    .cb-title {
      font-size: 16px;
      font-weight: 900;
    }
    .closed-banner p {
      font-size: 13px;
      color: rgb(255 255 255 / 0.75);
    }
    .cb-count {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      margin-inline-start: auto;
      padding: 6px 12px;
      border-radius: 999px;
      background: rgb(0 0 0 / 0.25);
      font-size: 12px;
      font-weight: 800;
      white-space: nowrap;
    }
    .rules {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
    }
    .rules li {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      padding: 10px 12px;
      border-radius: 12px;
      background: rgb(0 0 0 / 0.2);
      border: 1px solid var(--line);
    }
    .rule-ic {
      display: grid;
      place-items: center;
      width: 30px;
      height: 30px;
      flex-shrink: 0;
      border-radius: 9px;
      background: rgb(63 169 245 / 0.14);
      color: var(--cyan);
      font-size: 16px;
    }
    .rules li > span:last-child {
      display: flex;
      flex-direction: column;
      gap: 2px;
      font-size: 12.5px;
      line-height: 1.4;
      color: rgb(255 255 255 / 0.72);
    }
    .rules b {
      font-size: 13px;
      color: #fff;
    }
    .forms {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 10px;
    }
    .form-card {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding: 12px;
      border-radius: 12px;
      border: 1px dashed var(--line-2);
      background: rgb(0 0 0 / 0.18);
    }
    .fc-head {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      font-weight: 900;
    }
    .fc-head .ic {
      color: var(--cyan);
      font-size: 16px;
    }
    .form-card li {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 12.5px;
      color: rgb(255 255 255 / 0.75);
    }
    .form-card li .ic {
      color: var(--good);
    }
    .email {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      align-self: flex-start;
      max-width: 100%;
      overflow-wrap: anywhere;
      padding: 10px 14px;
      border-radius: 12px;
      border: 1px solid rgb(63 169 245 / 0.4);
      background: rgb(63 169 245 / 0.1);
      color: var(--cyan);
      font-size: 14px;
      font-weight: 800;
      text-decoration: none;
      transition: background 0.2s var(--ease);
    }
    .email:hover {
      background: rgb(63 169 245 / 0.18);
    }

    /* Prizes */
    .trophy-card {
      gap: 0;
      padding: 1.5px;
      background: rgb(250 204 21 / 0.2);
    }
    .gold-frame {
      box-shadow:
        0 0 0 1px rgb(250 204 21 / 0.15),
        0 0 40px rgb(250 204 21 / 0.16);
    }
    .gold-frame .frame-spin {
      background: conic-gradient(
        from 0deg,
        transparent 0 10%,
        rgb(250 204 21 / 0.95) 22%,
        #fff7d6 26%,
        transparent 36% 55%,
        rgb(63 169 245 / 0.8) 70%,
        transparent 82%
      );
    }
    .trophy-inner {
      align-items: center;
      gap: 8px;
      padding: 26px 18px 22px;
      text-align: center;
      background:
        radial-gradient(
          60% 70% at 50% 0%,
          rgb(250 204 21 / 0.2),
          transparent 70%
        ),
        linear-gradient(180deg, #1a1d2a, #0b1424);
    }
    .trophy-art {
      font-size: 58px;
      color: var(--gold);
      filter: drop-shadow(0 0 18px rgb(250 204 21 / 0.6));
      animation: shine 2.8s ease-in-out infinite;
    }
    .trophy-art .ic {
      stroke-width: 1.4;
    }
    .prize-amount {
      font-size: 64px;
      font-weight: 900;
      line-height: 1;
      background: linear-gradient(180deg, #fff7d6, #facc15 70%, #ca8a04);
      -webkit-background-clip: text;
      background-clip: text;
      color: transparent;
      filter: drop-shadow(0 0 24px rgb(250 204 21 / 0.35));
    }
    .prize-label {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 13px;
      font-weight: 900;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: var(--gold-soft);
    }
    .split {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 3px;
      width: min(360px, 100%);
      margin-top: 8px;
      border-radius: 14px;
      overflow: hidden;
    }
    .half {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 2px;
      padding: 12px 8px;
      background: rgb(250 204 21 / 0.1);
      border: 1px solid rgb(250 204 21 / 0.3);
    }
    .half:first-child {
      border-radius: 14px 4px 4px 14px;
    }
    .half:last-child {
      border-radius: 4px 14px 14px 4px;
    }
    .half-ic {
      color: var(--gold);
      font-size: 16px;
    }
    .half-who {
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      color: rgb(255 255 255 / 0.65);
    }
    .half b {
      font-size: 22px;
      color: var(--gold-soft);
    }
    .pay {
      display: grid;
      grid-template-columns: repeat(5, minmax(0, 1fr));
      gap: 8px;
    }
    .pay-tile {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 6px;
      padding: 14px 8px;
      border-radius: 12px;
      border: 1px solid var(--line);
      background: rgb(0 0 0 / 0.2);
      text-align: center;
    }
    .pay-tile b {
      font-size: 12.5px;
      line-height: 1.3;
    }
    .pay-ic {
      display: grid;
      place-items: center;
      width: 38px;
      height: 38px;
      border-radius: 12px;
      background: rgb(63 169 245 / 0.14);
      color: var(--cyan);
      font-size: 20px;
    }
    .pay-tile.cav .pay-ic {
      background: rgb(192 132 252 / 0.14);
      color: var(--ir);
    }
    .pay-tile small {
      display: inline-flex;
      align-items: flex-start;
      gap: 4px;
      font-size: 10.5px;
      line-height: 1.3;
      color: var(--muted);
    }
    .pay-tile small .ic {
      margin-top: 1px;
    }
    .podium {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      align-items: end;
      gap: 8px;
      padding-top: 6px;
    }
    .pod {
      display: flex;
      flex-direction: column;
      align-items: stretch;
      gap: 6px;
      text-align: center;
    }
    .pod-amt {
      font-size: 13px;
      font-weight: 900;
      color: var(--cyan);
    }
    .pod-bar {
      display: grid;
      place-items: center;
      border-radius: 10px 10px 4px 4px;
      border: 1px solid rgb(125 211 252 / 0.4);
      background: linear-gradient(
        180deg,
        rgb(63 169 245 / 0.4),
        rgb(63 169 245 / 0.08)
      );
      font-size: 22px;
      font-weight: 900;
      color: rgb(255 255 255 / 0.9);
    }
    .pod.p2 .pod-bar {
      border-color: rgb(226 232 240 / 0.55);
      background: linear-gradient(
        180deg,
        rgb(226 232 240 / 0.35),
        rgb(226 232 240 / 0.06)
      );
    }
    .pod.p3 .pod-bar {
      border-color: rgb(217 119 6 / 0.6);
      background: linear-gradient(
        180deg,
        rgb(217 119 6 / 0.4),
        rgb(217 119 6 / 0.06)
      );
    }
    .pod-place {
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--muted);
    }
    .quest {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 8px;
    }
    .quest-ic {
      display: grid;
      place-items: center;
      width: 44px;
      height: 44px;
      border-radius: 14px;
      background: rgb(192 132 252 / 0.16);
      color: var(--ir);
      font-size: 22px;
      box-shadow: 0 0 20px rgb(192 132 252 / 0.2);
    }
    .quest b {
      font-size: 20px;
      font-weight: 900;
    }
    .quest-card {
      border-color: rgb(192 132 252 / 0.25);
    }

    /* Footer */
    .updates {
      display: flex;
      align-items: center;
      gap: 16px;
      margin-top: 18px;
      padding: 16px 18px;
      border-radius: 16px;
      border: 1px solid rgb(63 169 245 / 0.25);
      background: linear-gradient(
        90deg,
        rgb(0 132 209 / 0.14),
        rgb(0 132 209 / 0.04)
      );
    }
    .updates > div {
      display: flex;
      flex-direction: column;
      gap: 4px;
      flex: 1;
      min-width: 0;
    }
    .up-ic {
      display: grid;
      place-items: center;
      width: 42px;
      height: 42px;
      flex-shrink: 0;
      border-radius: 12px;
      background: rgb(63 169 245 / 0.16);
      color: var(--cyan);
      font-size: 22px;
    }
    .primary {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      flex-shrink: 0;
      padding: 11px 18px;
      border: 0;
      border-radius: 11px;
      background: var(--blue);
      color: #fff;
      font-size: 13px;
      font-weight: 800;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      text-decoration: none;
      white-space: nowrap;
      cursor: pointer;
      box-shadow: 0 0 15px rgb(0 132 209 / 0.25);
      transition:
        background 0.2s var(--ease),
        transform 0.2s var(--ease),
        box-shadow 0.2s var(--ease);
    }
    .primary:hover:not(:disabled) {
      background: #0a95e8;
      transform: translateY(-1px);
      box-shadow: 0 0 20px rgb(0 132 209 / 0.45);
    }
    .primary:disabled {
      cursor: default;
      background: rgb(255 255 255 / 0.08);
      color: rgb(255 255 255 / 0.6);
      box-shadow: none;
    }

    /* Bracket */
    .title-date {
      margin-inline-start: auto;
      color: #fde68a;
      letter-spacing: 0.08em;
    }
    .legend {
      display: flex;
      flex-wrap: wrap;
      gap: 14px;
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
    .scroll-hint {
      display: none;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      color: var(--aqua);
    }
    .arw {
      display: inline-block;
    }
    [dir="rtl"] .arw {
      transform: scaleX(-1);
    }
    .bk-scroll:focus-visible {
      outline: 2px solid var(--aqua);
      outline-offset: 2px;
    }
    .bk-scroll {
      overflow-x: auto;
      margin: 0 -18px -16px;
      padding: 4px 18px 16px;
      scrollbar-width: thin;
      scrollbar-color: rgb(255 255 255 / 0.2) transparent;
    }
    .bk-grid {
      position: relative;
      display: grid;
      grid-template-columns:
        minmax(150px, 0.85fr) minmax(180px, 1fr) minmax(196px, 1.1fr)
        minmax(168px, 0.95fr) minmax(116px, 0.62fr);
      column-gap: 34px;
      row-gap: 14px;
      align-items: center;
      min-width: 960px;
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
        opacity 0.25s var(--ease),
        stroke-width 0.25s var(--ease);
    }
    .w.pending {
      stroke: rgb(255 255 255 / 0.24);
      stroke-dasharray: 5 6;
      animation: flow 1.2s linear infinite;
    }
    .w.gold {
      stroke: var(--gold);
      filter: drop-shadow(0 0 4px rgb(250 204 21 / 0.45));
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
    .wires.focus .w.hl {
      stroke-width: 3;
    }
    .wires.focus .w.hl:not(.gold) {
      stroke: var(--aqua);
    }
    .bk-head {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 4px;
      align-self: end;
      padding-bottom: 4px;
      border-bottom: 1px solid var(--line);
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      color: rgb(255 255 255 / 0.5);
    }
    .head-row {
      display: inline-flex;
      align-items: center;
      gap: 8px;
    }
    .bk-head small {
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.02em;
      text-transform: none;
      color: rgb(255 255 255 / 0.4);
    }
    .gf-bg {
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
    .lane {
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding: 10px 12px;
      border-radius: 12px;
      border: 1px dashed var(--line);
      font-size: 12px;
      line-height: 1.4;
      color: var(--muted);
    }
    .lane b {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      color: #fff;
      font-size: 12px;
      letter-spacing: 0.08em;
      text-transform: uppercase;
    }
    .bm {
      --c: var(--line);
      position: relative;
      z-index: 1;
      display: flex;
      flex-direction: column;
      gap: 7px;
      min-width: 0;
      padding: 10px 12px;
      border-radius: 12px;
      border: 1px solid var(--line);
      border-inline-start: 3px solid var(--c);
      background: #101c31;
      transition:
        transform 0.25s var(--ease),
        border-color 0.25s var(--ease),
        box-shadow 0.25s var(--ease);
    }
    .bm.emea {
      --c: var(--emea);
    }
    .bm.na {
      --c: var(--na);
    }
    .bm.apac {
      --c: var(--apac);
    }
    .bm.ir {
      --c: var(--ir);
    }
    .bm:hover {
      transform: translateY(-2px);
      border-color: color-mix(in srgb, var(--c) 60%, transparent);
      border-inline-start-color: var(--c);
      box-shadow: 0 10px 24px rgb(0 0 0 / 0.35);
    }
    .bm.done {
      background: #0d1729;
    }
    .bm.next {
      box-shadow:
        0 0 0 1px rgb(63 169 245 / 0.35),
        0 0 22px rgb(63 169 245 / 0.12);
    }
    .bm-top {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 8px;
    }
    .bm-name {
      font-size: 13px;
      font-weight: 800;
      line-height: 1.25;
    }
    .bm-date {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      font-weight: 600;
      color: rgb(255 255 255 / 0.6);
    }
    .bm-date .rtag {
      width: 8px;
      height: 8px;
    }
    .bm-note {
      font-size: 11.5px;
      line-height: 1.45;
      color: var(--muted);
    }
    .st {
      flex-shrink: 0;
      padding: 2px 7px;
      border-radius: 6px;
      border: 1px solid var(--line);
      font-size: 9.5px;
      font-weight: 800;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      white-space: nowrap;
      color: rgb(255 255 255 / 0.55);
    }
    .st.done {
      color: #86efac;
      border-color: rgb(134 239 172 / 0.35);
      background: rgb(134 239 172 / 0.08);
    }
    .st.next {
      color: #fff;
      border-color: transparent;
      background: var(--blue);
    }
    .bk-head .st {
      letter-spacing: 0.08em;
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
      letter-spacing: 0.04em;
    }
    .sp {
      --c: #fff;
      display: inline-flex;
      align-items: stretch;
      overflow: hidden;
      border-radius: 6px;
      border: 1px solid color-mix(in srgb, var(--c) 45%, transparent);
      font-size: 11px;
      font-weight: 800;
      white-space: nowrap;
    }
    .sp.emea {
      --c: var(--emea);
    }
    .sp.na {
      --c: var(--na);
    }
    .sp.apac {
      --c: var(--apac);
    }
    .sp.ir {
      --c: var(--ir);
    }
    .sp-id {
      padding: 2px 6px;
      background: color-mix(in srgb, var(--c) 20%, transparent);
    }
    .sp-team {
      padding: 2px 6px;
      color: rgb(255 255 255 / 0.55);
      font-weight: 700;
    }
    .sp.won {
      border-color: rgb(250 204 21 / 0.6);
    }
    .sp.won .sp-team {
      color: #fde68a;
      font-weight: 800;
    }
    .sp.tbc .sp-team {
      font-style: italic;
    }
    .tick {
      color: var(--gold);
    }
    .gfs {
      --c: #fff;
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
      transition:
        transform 0.25s var(--ease),
        box-shadow 0.25s var(--ease);
    }
    .gfs:hover {
      transform: translateY(-2px);
      box-shadow: 0 10px 24px rgb(0 0 0 / 0.35);
    }
    .gfs.emea {
      --c: var(--emea);
    }
    .gfs.apac {
      --c: var(--apac);
    }
    .gfs.ir {
      --c: var(--ir);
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
      letter-spacing: 0.1em;
      text-transform: uppercase;
      color: color-mix(in srgb, var(--c) 80%, white);
    }
    .gfs-id .swatch {
      background: var(--c);
    }
    .gfs-team {
      font-size: 17px;
      font-weight: 900;
      line-height: 1.2;
      overflow-wrap: anywhere;
    }
    .gfs.won .gfs-team {
      color: #fde68a;
    }
    .gfs-team.muted-team {
      font-size: 14px;
      color: rgb(255 255 255 / 0.75);
    }
    .gfs-from {
      font-size: 11.5px;
      line-height: 1.35;
      color: var(--muted);
    }
    .badge {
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
    .champ {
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
          rgb(250 204 21 / 0.22),
          transparent 75%
        ),
        #15192a;
      text-align: center;
      box-shadow: 0 0 30px rgb(250 204 21 / 0.12);
    }
    .crown {
      width: 38px;
      height: 38px;
      fill: var(--gold);
      filter: drop-shadow(0 0 10px rgb(250 204 21 / 0.55));
      animation: shine 2.8s ease-in-out infinite;
    }
    .champ-label {
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: #fde68a;
    }
    .champ-team {
      font-size: 14px;
      font-weight: 800;
      color: rgb(255 255 255 / 0.8);
    }
    .champ.won .champ-team {
      font-size: 18px;
      color: #fde68a;
    }
    .champ-date {
      font-size: 11px;
      color: var(--muted);
    }

    /* Overview: Grand Final pyramid */
    .pyr {
      display: flex;
      flex-direction: column;
      align-items: center;
    }
    .pyr .champ {
      flex-direction: row;
      gap: 10px;
      padding: 10px 18px;
      text-align: start;
    }
    .pyr .crown {
      width: 30px;
      height: 30px;
    }
    .pyr-lines {
      display: block;
      width: 100%;
      height: 26px;
    }
    .pyr-lines path {
      fill: none;
      stroke: rgb(255 255 255 / 0.25);
      stroke-width: 2;
      stroke-dasharray: 5 6;
      vector-effect: non-scaling-stroke;
    }
    .pyr-lines path.won {
      stroke: var(--gold);
      stroke-dasharray: none;
    }
    .pyr-base {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 10px;
      width: 100%;
    }
    .view-bracket {
      align-self: flex-start;
    }

    @keyframes fade {
      from {
        opacity: 0;
      }
    }
    @keyframes panel-in {
      from {
        opacity: 0;
        transform: translateY(12px) scale(0.98);
      }
    }
    @keyframes pane-in {
      from {
        opacity: 0;
        transform: translateY(6px);
      }
    }
    @keyframes flow {
      to {
        stroke-dashoffset: -22;
      }
    }
    @keyframes spin {
      to {
        transform: translate(-50%, -50%) rotate(1turn);
      }
    }
    @keyframes sweep {
      0% {
        transform: translateX(-100%);
      }
      45%,
      100% {
        transform: translateX(100%);
      }
    }
    @keyframes ring {
      0%,
      100% {
        box-shadow: 0 0 0 3px rgb(63 169 245 / 0.25);
      }
      50% {
        box-shadow: 0 0 0 7px rgb(63 169 245 / 0.08);
      }
    }
    /* Opacity only: animating the drop-shadow filter would repaint. */
    @keyframes shine {
      0%,
      100% {
        opacity: 0.8;
      }
      50% {
        opacity: 1;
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

    /* Bracket card extras */
    .bm-src {
      align-self: flex-start;
      padding: 1px 6px;
      border-radius: 5px;
      border: 1px dashed rgb(250 204 21 / 0.45);
      font-size: 10px;
      font-weight: 800;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--gold-soft);
    }
    .bm-link {
      display: inline-flex;
      align-items: center;
      align-self: flex-start;
      gap: 6px;
      padding: 3px 8px;
      border-radius: 7px;
      border: 1px solid color-mix(in srgb, var(--c) 45%, transparent);
      background: color-mix(in srgb, var(--c) 12%, transparent);
      font-size: 11px;
      font-weight: 800;
      cursor: pointer;
      transition: background 0.2s var(--ease);
    }
    .bm-link:hover {
      background: color-mix(in srgb, var(--c) 26%, transparent);
    }
    .bm-link .arw {
      display: inline-flex;
      transition: transform 0.2s var(--ease);
    }
    .bm-link:hover .arw {
      transform: translateX(2px);
    }
    [dir="rtl"] .bm-link .arw,
    [dir="rtl"] .tm-chev {
      transform: scaleX(-1);
    }

    /* Results */
    .res-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px 14px;
    }
    .res-live {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 5px 11px;
      border-radius: 999px;
      border: 1px solid rgb(239 68 68 / 0.4);
      background: rgb(239 68 68 / 0.08);
      color: #fecaca;
      font-size: 12px;
      font-weight: 700;
      text-decoration: none;
    }
    .res-live:hover {
      background: rgb(239 68 68 / 0.16);
    }
    .filters {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .filter {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      height: 32px;
      padding: 0 13px;
      border-radius: 999px;
      border: 1px solid var(--line-2);
      background: rgb(255 255 255 / 0.04);
      font-size: 12.5px;
      font-weight: 800;
      color: rgb(255 255 255 / 0.75);
      cursor: pointer;
      transition:
        background 0.2s var(--ease),
        border-color 0.2s var(--ease);
    }
    .filter:hover {
      background: rgb(255 255 255 / 0.08);
    }
    .filter[aria-pressed="true"] {
      color: #fff;
      border-color: rgb(125 211 252 / 0.7);
      background: rgb(63 169 245 / 0.2);
      box-shadow: 0 0 18px rgb(63 169 245 / 0.25);
    }
    .res-region,
    .tm-region {
      display: flex;
      flex-direction: column;
      gap: 10px;
      margin-top: 6px;
    }
    .res-rh {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      letter-spacing: 0.12em;
      text-transform: uppercase;
    }
    .res-rh .swatch {
      width: 10px;
      height: 10px;
    }
    .res-count {
      margin-inline-start: auto;
      letter-spacing: 0.04em;
      text-transform: none;
      color: var(--muted);
      font-weight: 600;
    }
    .res-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
    }
    .res {
      --c: var(--line-2);
      display: flex;
      flex-direction: column;
      gap: 10px;
      min-width: 0;
      padding: 12px 14px;
      border-radius: 14px;
      border: 1px solid var(--line);
      border-inline-start: 3px solid var(--c);
      background: #0f1a2e;
      scroll-margin-top: 64px;
      transition:
        box-shadow 0.3s var(--ease),
        border-color 0.3s var(--ease);
    }
    .res.emea {
      --c: var(--emea);
    }
    .res.na {
      --c: var(--na);
    }
    .res.apac {
      --c: var(--apac);
    }
    .res.ir {
      --c: var(--ir);
    }
    .res.upcoming {
      border-style: dashed;
      border-inline-start-style: solid;
      background: rgb(255 255 255 / 0.02);
    }
    .res.hl {
      border-color: color-mix(in srgb, var(--c) 65%, transparent);
      box-shadow:
        0 0 0 1px color-mix(in srgb, var(--c) 45%, transparent),
        0 0 26px color-mix(in srgb, var(--c) 28%, transparent);
    }
    .res-top {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 10px;
    }
    .res-titles {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    .res-name {
      font-size: 14px;
      font-weight: 800;
      line-height: 1.25;
    }
    .res-round {
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--muted);
    }
    .res-badges {
      display: inline-flex;
      flex-wrap: wrap;
      justify-content: flex-end;
      gap: 5px;
      flex-shrink: 0;
    }
    .res-badges .st {
      display: inline-flex;
      align-items: center;
      height: 22px;
    }
    .res-teams {
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .res-teams li {
      display: inline-flex;
      align-items: stretch;
      overflow: hidden;
      border-radius: 7px;
      border: 1px solid var(--line-2);
      background: rgb(255 255 255 / 0.05);
      font-size: 12px;
      font-weight: 800;
    }
    .res-tag {
      padding: 3px 8px;
    }
    .res-wins {
      display: grid;
      place-items: center;
      min-width: 24px;
      padding: 0 6px;
      border-inline-start: 1px solid var(--line-2);
      background: rgb(0 0 0 / 0.25);
      color: rgb(255 255 255 / 0.5);
      font-variant-numeric: tabular-nums;
    }
    .res-wins.has {
      color: #fff;
    }
    .res-teams li.q-won {
      border-color: rgb(250 204 21 / 0.65);
      background: rgb(250 204 21 / 0.14);
      color: var(--gold-soft);
      box-shadow: 0 0 14px rgb(250 204 21 / 0.18);
    }
    .res-teams li.q-won .res-wins {
      border-color: rgb(250 204 21 / 0.5);
      background: rgb(250 204 21 / 0.25);
      color: #fff;
    }
    .res-teams li.res-slot {
      border-style: dashed;
      color: var(--muted);
    }
    .res-await {
      padding: 3px 8px 3px 0;
      font-size: 10px;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      align-self: center;
    }
    .res-out {
      display: inline-flex;
      align-items: center;
      align-self: flex-start;
      gap: 7px;
      padding: 5px 10px;
      border-radius: 8px;
      border: 1px solid rgb(250 204 21 / 0.45);
      background: linear-gradient(
        90deg,
        rgb(250 204 21 / 0.18),
        rgb(250 204 21 / 0.05)
      );
      color: var(--gold-soft);
      font-size: 12.5px;
      font-weight: 800;
    }
    .res-out .ic {
      color: var(--gold);
    }
    .res-note {
      display: flex;
      gap: 6px;
      font-size: 11.5px;
      line-height: 1.45;
      color: var(--muted);
    }
    .res-note .ic {
      margin-top: 2px;
    }

    /* Teams */
    .tm-search {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .tm-search label {
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      color: rgb(255 255 255 / 0.6);
    }
    .tm-input {
      display: flex;
      align-items: center;
      gap: 10px;
      max-width: 420px;
      height: 42px;
      padding: 0 14px;
      border-radius: 12px;
      border: 1px solid var(--line-2);
      background: rgb(4 10 20 / 0.5);
      color: var(--cyan);
      font-size: 16px;
    }
    .tm-input:focus-within {
      border-color: rgb(125 211 252 / 0.7);
      box-shadow: 0 0 0 3px rgb(63 169 245 / 0.2);
    }
    .tm-input input {
      flex: 1;
      min-width: 0;
      height: 100%;
      border: 0;
      outline: none;
      background: transparent;
      color: #fff;
      font: inherit;
      font-size: 15px;
    }
    .tm-input input::placeholder {
      color: rgb(255 255 255 / 0.4);
    }
    .tm-empty {
      padding: 16px;
      border-radius: 12px;
      border: 1px dashed var(--line-2);
      text-align: center;
      color: var(--muted);
    }
    .tm-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 8px;
      align-items: start;
    }
    .tm {
      --c: var(--line-2);
      min-width: 0;
      border-radius: 13px;
      border: 1px solid var(--line);
      border-inline-start: 3px solid var(--c);
      background: #0f1a2e;
      overflow: hidden;
      transition:
        border-color 0.2s var(--ease),
        box-shadow 0.2s var(--ease);
    }
    .tm.emea {
      --c: var(--emea);
    }
    .tm.na {
      --c: var(--na);
    }
    .tm.apac {
      --c: var(--apac);
    }
    .tm:hover,
    .tm.open {
      border-color: color-mix(in srgb, var(--c) 55%, transparent);
      border-inline-start-color: var(--c);
      box-shadow: 0 0 22px color-mix(in srgb, var(--c) 18%, transparent);
    }
    .tm-head {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      grid-template-areas: "tag meta" "name meta";
      align-items: center;
      gap: 2px 10px;
      width: 100%;
      padding: 10px 12px;
      border: 0;
      background: none;
      text-align: start;
      cursor: pointer;
    }
    .tm-tag {
      grid-area: tag;
      font-size: 19px;
      font-weight: 900;
      letter-spacing: 0.02em;
      line-height: 1.15;
      overflow-wrap: anywhere;
    }
    .tm-name {
      grid-area: name;
      font-size: 12px;
      color: var(--muted);
      overflow-wrap: anywhere;
    }
    .tm-meta {
      grid-area: meta;
      display: inline-flex;
      align-items: center;
      gap: 8px;
    }
    .tm-chev {
      display: inline-flex;
      color: var(--muted);
      transition: transform 0.2s var(--ease);
    }
    .tm-chev .ic {
      transform: rotate(90deg);
      transition: transform 0.2s var(--ease);
    }
    .tm.open .tm-chev .ic {
      transform: rotate(-90deg);
    }
    .tm-badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 3px 7px;
      border-radius: 6px;
      border: 1px solid var(--line-2);
      font-size: 10px;
      font-weight: 800;
      letter-spacing: 0.04em;
      white-space: nowrap;
      color: rgb(255 255 255 / 0.8);
    }
    .tm-badge.gf {
      border-color: rgb(250 204 21 / 0.6);
      background: rgb(250 204 21 / 0.15);
      color: var(--gold-soft);
      box-shadow: 0 0 14px rgb(250 204 21 / 0.2);
    }
    .tm-badge.ir {
      border-color: rgb(192 132 252 / 0.55);
      background: rgb(192 132 252 / 0.14);
      color: #e9d5ff;
    }
    .tm-badge.match {
      border-color: rgb(125 211 252 / 0.5);
      background: rgb(63 169 245 / 0.14);
      color: var(--cyan);
    }
    .tm-badge.out {
      color: rgb(255 255 255 / 0.45);
      background: rgb(255 255 255 / 0.03);
    }
    .tm-body {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 10px 12px 12px;
      border-top: 1px solid var(--line);
      background: rgb(0 0 0 / 0.18);
      animation: fade 0.25s var(--ease);
    }
    .tm-label {
      font-size: 10px;
      font-weight: 800;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: rgb(255 255 255 / 0.5);
    }
    .tm-people {
      display: flex;
      flex-direction: column;
      gap: 4px;
      margin: 0 0 4px;
      padding: 0;
      list-style: none;
    }
    .tm-people li {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 13.5px;
      font-weight: 700;
      overflow-wrap: anywhere;
    }
    .tm-people .ic {
      color: var(--c);
    }
    .tm-people.subs li {
      font-weight: 600;
      color: rgb(255 255 255 / 0.75);
    }
    @media (max-width: 960px) {
      .tm-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }
    @media (max-width: 760px) {
      .res-grid {
        grid-template-columns: minmax(0, 1fr);
      }
    }
    @media (max-width: 520px) {
      .tm-grid {
        grid-template-columns: minmax(0, 1fr);
      }
      .res-top {
        flex-direction: column;
        gap: 6px;
      }
      .res-badges {
        justify-content: flex-start;
      }
    }

    @media (max-width: 1070px) {
      .scroll-hint {
        display: block;
      }
    }
    @media (max-width: 960px) {
      .flow {
        grid-template-columns: minmax(0, 1fr);
      }
      .flow-arrow {
        justify-self: center;
        transform: rotate(90deg);
      }
      [dir="rtl"] .flow-arrow .ic {
        transform: none;
      }
      .facts {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
      .steps {
        grid-template-columns: minmax(0, 1fr);
        gap: 22px;
      }
      .step:not(:last-child)::after,
      [dir="rtl"] .step:not(:last-child)::after {
        top: auto;
        bottom: -17px;
        inset-inline-end: auto;
        left: 50%;
        transform: translateX(-50%) rotate(135deg);
      }
      .scens {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
      .pay {
        grid-template-columns: repeat(3, minmax(0, 1fr));
      }
      .checkin {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
      .map-grid {
        grid-template-columns: minmax(0, 1fr);
      }
      .forms {
        grid-template-columns: minmax(0, 1fr);
      }
    }
    @media (max-width: 860px) {
      .duo-grid {
        grid-template-columns: minmax(0, 1fr);
      }
      /* The timeline runs top to bottom. */
      .tl {
        grid-auto-flow: row;
        grid-auto-columns: auto;
        gap: 0;
      }
      .tl-node {
        display: grid;
        grid-template-columns: 26px minmax(0, 1fr);
        grid-template-areas:
          "dot date"
          "dot body";
        align-items: start;
        column-gap: 12px;
        row-gap: 4px;
        padding: 0 0 16px;
        text-align: start;
      }
      .tl-node::before {
        top: 13px;
        inset-inline-start: 12px;
        width: 2px;
        height: 100%;
        background: repeating-linear-gradient(
          180deg,
          rgb(255 255 255 / 0.25) 0 6px,
          transparent 6px 11px
        );
      }
      .tl-node.done::before {
        background: linear-gradient(180deg, var(--good), var(--aqua));
      }
      .tl-date {
        grid-area: date;
        height: auto;
        padding-top: 4px;
      }
      .tl-dot {
        grid-area: dot;
        grid-row: 1 / span 2;
        justify-self: center;
      }
      .tl-node.final .tl-dot {
        margin-top: 0;
      }
      .tl-node.marker .tl-dot {
        margin: 6px 0;
      }
      .tl-body {
        grid-area: body;
        flex-direction: row;
        flex-wrap: wrap;
        align-items: flex-start;
        gap: 6px 12px;
      }
      .tl-state {
        order: -1;
      }
      .tl-body .tl-stage {
        flex-basis: 100%;
      }
    }
    @media (max-width: 760px) {
      /* Off the Overview tab, a phone gets a compact header so the tab's
         own content starts near the top of the screen. */
      .hero.compact .stats {
        display: none;
      }
      .bk-grid {
        min-width: 880px;
        column-gap: 26px;
        grid-template-columns:
          minmax(140px, 0.85fr) minmax(170px, 1fr) minmax(184px, 1.1fr)
          minmax(156px, 0.95fr) minmax(108px, 0.62fr);
      }
      .bk-scroll {
        margin: 0 -18px -16px;
        mask-image: linear-gradient(90deg, #000 88%, transparent);
        -webkit-mask-image: linear-gradient(90deg, #000 88%, transparent);
      }
      [dir="rtl"] .bk-scroll {
        mask-image: linear-gradient(270deg, #000 88%, transparent);
        -webkit-mask-image: linear-gradient(270deg, #000 88%, transparent);
      }
      .bk-scroll.at-end {
        mask-image: none;
        -webkit-mask-image: none;
      }
      .panel {
        width: 100vw;
        height: 100dvh;
        border-radius: 0;
        border: 0;
      }
      header {
        padding: 10px 14px;
      }
      .body {
        padding: 14px 14px 20px;
      }
      .tabs {
        top: -14px;
        margin: 12px -14px 14px;
        padding: 0 4px;
      }
      .card {
        padding: 16px 14px;
      }
      .list-title {
        font-size: 34px;
      }
      .list-hero {
        padding-top: 8px;
      }
      .t-inner {
        padding: 16px 14px;
      }
      .t-brand,
      .hero-brand {
        gap: 12px;
      }
      .crest {
        width: 44px;
        height: 50px;
      }
      .crest.crest-xl {
        width: 52px;
        height: 59px;
      }
      .t-name {
        font-size: 20px;
      }
      .hero-inner {
        padding: 16px 14px 14px;
      }
      h2 {
        font-size: 21px;
      }
      .stats {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
      .stat {
        padding: 8px 10px;
        gap: 8px;
      }
      .stat-ic {
        width: 30px;
        height: 30px;
        font-size: 16px;
      }
      .stat-value {
        font-size: 15px;
      }
      .t-foot .cta {
        flex: 1;
        justify-content: center;
      }
      .updates {
        flex-direction: column;
        align-items: stretch;
      }
      .up-ic {
        display: none;
      }
      .primary {
        white-space: normal;
      }
      .closed-banner {
        flex-wrap: wrap;
      }
      .closed-banner > div {
        flex: 1;
        min-width: 0;
      }
      .cb-count {
        margin-inline-start: 56px;
      }
      .rules {
        grid-template-columns: minmax(0, 1fr);
      }
      .merge {
        grid-template-columns: minmax(0, 1fr);
      }
      .merge-arrow {
        justify-self: center;
        transform: rotate(90deg);
      }
      [dir="rtl"] .merge-arrow .ic {
        transform: none;
      }
      .weekly {
        grid-template-columns: minmax(0, 1fr);
      }
      .wk {
        display: grid;
        grid-template-columns: auto 1fr;
        grid-template-areas:
          "time day"
          "time region";
        column-gap: 14px;
        align-items: center;
      }
      .wk-time {
        grid-area: time;
        font-size: 24px;
      }
      .wk-day {
        grid-area: day;
      }
      .wk-region {
        grid-area: region;
      }
      .wk .today {
        top: 50%;
        transform: translateY(-50%);
      }
      .cmp-row > span {
        padding: 9px 8px;
        font-size: 12.5px;
      }
      .cmp-label {
        gap: 7px;
      }
      .cmp-head > span {
        font-size: 9.5px;
        letter-spacing: 0.06em;
      }
      .prize-amount {
        font-size: 54px;
      }
      .slot-from {
        margin-inline-start: 0;
        flex-basis: 100%;
      }
    }
    @media (max-width: 640px) {
      .pyr-lines {
        display: none;
      }
      .pyr .champ {
        flex-direction: column;
        gap: 4px;
        margin-bottom: 12px;
        text-align: center;
      }
      .race .card-title {
        flex-wrap: wrap;
      }
      .title-date {
        margin-inline-start: 0;
      }
      .pyr-base {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
      .scens {
        grid-template-columns: minmax(0, 1fr);
      }
      .pay {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
      .pay-tile.cav:last-child {
        grid-column: 1 / -1;
      }
      .checkin {
        grid-template-columns: minmax(0, 1fr);
      }
      .checkin li {
        flex-direction: row;
        align-items: center;
      }
      .gloss {
        grid-template-columns: minmax(0, 1fr);
      }
    }
    @media (prefers-reduced-motion: reduce) {
      *,
      *::before,
      *::after {
        animation-duration: 0.01s !important;
        animation-iteration-count: 1 !important;
        transition-duration: 0.01s !important;
      }
      .frame-spin::before,
      .shine,
      .trophy-art,
      .crown {
        animation: none !important;
      }
      .frame-spin::before {
        transform: translate(-50%, -50%) rotate(35deg);
      }
      .shine {
        display: none;
      }
    }
  `;
}

/** Opens the Tournaments page (one at a time), optionally on a tournament. */
export function openTournaments(id?: string): void {
  let page = document.querySelector("tournaments-page");
  if (!page) {
    page = document.createElement("tournaments-page");
    document.body.appendChild(page);
  }
  if (id) {
    const p = page;
    void p.updateComplete.then(() => p.showTournament(id));
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "tournaments-page": TournamentsPage;
  }
}
