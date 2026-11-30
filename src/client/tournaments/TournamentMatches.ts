// The Matches area of a tournament page: the host's games inside the
// tournament (edge /papi/tournaments/matches). Players see upcoming, open
// and live games with a Join and a Spectate button (the normal join flow:
// JoinLobbyModal, its username check and Transport) and the results of
// played ones. Admins also get the Host panel: Create match, and per match
// Open lobby, Start, Edit, Cancel and who joined, once they unlock it with the
// host password ("Host panel 🔒", HostLock.ts). The server checks every host
// action (admin role + host session); this only hides the panel from others.

import { css, html, LitElement, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { whenModalLoaded } from "../LazyModals";
import { getCurrentLanguage, translateText } from "../Translate";
import { getMapName } from "../Utils";
import "./HostLock";
import { hostEvents, hostState, setHostState } from "./HostSession";
import type { EditorTeam, StagePreset } from "./MatchEditor";
import {
  matchApi,
  matchLink,
  type RosterClient,
  type TournamentMatch,
} from "./MatchesApi";
import { signupApi, signupsAvailable } from "./SignupsApi";

const t = (key: string, params?: Record<string, string | number>) =>
  translateText(`tournament_matches.${key}`, params);

/** How often the list refreshes while it is on screen. */
const POLL_MS = 5_000;

function fmtTime(ms: number): string {
  try {
    return new Intl.DateTimeFormat(getCurrentLanguage(), {
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toLocaleString();
  }
}

function fmtCountdown(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(sec).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Leaves the Tournaments page and joins (or watches) the match's lobby. */
export function joinMatchLobby(gameID: string, spectate: boolean): void {
  document.querySelector("tournaments-page")?.remove();
  whenModalLoaded("join-lobby-modal", () => {
    window.showPage?.("page-join-lobby");
    const modal = document.querySelector("join-lobby-modal") as unknown as {
      open(args: Record<string, unknown>): void;
    } | null;
    modal?.open({ lobbyId: gameID, spectate });
  });
}

@customElement("tournament-matches")
export class TournamentMatches extends LitElement {
  /** Static slug (Tournaments.ts) or sign-up tournament id. */
  @property() tournament = "";
  @property({ attribute: false }) tournamentName = "";
  @property({ type: Number }) teamSize = 2;
  /** Sign-up tournaments: the approved teams (null for a static one). */
  @property({ attribute: false }) teams: EditorTeam[] | null = null;
  @property({ attribute: false }) stages: StagePreset[] = [];
  /** Show only matches of these bracket ids (the Bracket tab). */
  @property({ attribute: false }) bracketFilter: string[] | null = null;
  /** A shared link's match: highlighted and scrolled to. */
  @property() focusMatch: string | null = null;
  /** Hide the Host panel (e.g. a second Matches list on the same page). */
  @property({ type: Boolean }) noHost = false;
  /** The parent already shows the Host panel lock (Signups.ts). */
  @property({ type: Boolean }) noLock = false;

  @state() private items: TournamentMatch[] = [];
  @state() private loaded = false;
  @state() private admin = false;
  /** The host password session is open (HostSession.ts). */
  @state() private hostOpen = hostState().unlocked;
  @state() private myTeams = new Set<string>();
  @state() private busy: string | null = null;
  @state() private message: { text: string; bad: boolean } | null = null;
  @state() private rosters = new Map<string, RosterClient[]>();
  @state() private copied: string | null = null;
  @state() private now = Date.now();

  private poll: ReturnType<typeof setInterval> | undefined;
  private clock: ReturnType<typeof setInterval> | undefined;
  private focused = false;

  private readonly onHost = () => {
    const open = hostState().unlocked;
    if (open === this.hostOpen) return;
    this.hostOpen = open;
    if (!open) this.rosters = new Map();
    void this.load();
  };

  connectedCallback() {
    super.connectedCallback();
    if (!signupsAvailable()) return;
    hostEvents.addEventListener("change", this.onHost);
    void this.loadMe();
    void this.load();
    this.poll = setInterval(() => {
      if (document.visibilityState === "visible") void this.load();
    }, POLL_MS);
    this.clock = setInterval(() => (this.now = Date.now()), 1000);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    hostEvents.removeEventListener("change", this.onHost);
    clearInterval(this.poll);
    clearInterval(this.clock);
  }

  protected updated(changed: Map<string, unknown>) {
    if (changed.has("tournament") && changed.get("tournament") !== undefined) {
      void this.load();
    }
    if (!this.focused && this.focusMatch && this.loaded) {
      const el = this.renderRoot.querySelector(
        `[data-match="${CSS.escape(this.focusMatch)}"]`,
      );
      if (el) {
        this.focused = true;
        el.scrollIntoView({ block: "center", behavior: "smooth" });
      }
    }
  }

  private async loadMe() {
    const me = await signupApi.me().catch(() => null);
    this.admin = me?.admin === true;
    if (me?.host) setHostState(me.host);
    this.myTeams = new Set(
      (me?.teams ?? []).filter((x) => x.status === "approved").map((x) => x.id),
    );
    if (this.isHost()) void this.load();
  }

  private async load() {
    if (!this.tournament) return;
    try {
      this.items = this.isHost()
        ? await matchApi.adminList(this.tournament)
        : await matchApi.list(this.tournament);
    } catch {
      // Keep what is shown; the next poll tries again.
    }
    this.loaded = true;
    for (const id of this.rosters.keys()) void this.loadRoster(id);
  }

  /** An admin with the host panel unlocked. */
  private isHost(): boolean {
    return this.admin && this.hostOpen;
  }

  private async loadRoster(id: string) {
    const clients = await matchApi.roster(id).catch(() => null);
    if (clients === null) return;
    this.rosters = new Map(this.rosters).set(id, clients);
  }

  private async act(id: string, fn: () => Promise<unknown>, ok?: string) {
    if (this.busy) return;
    this.busy = id;
    this.message = null;
    try {
      await fn();
      if (ok) this.message = { text: ok, bad: false };
      await this.load();
    } catch (e) {
      const { matchErrorText } = await import("./MatchEditor");
      this.message = { text: matchErrorText(e), bad: true };
    } finally {
      this.busy = null;
    }
  }

  private async openEditor(match: TournamentMatch | null) {
    try {
      await import("./MatchEditor");
    } catch {
      // A page older than the live site: StaleChunkReload reloads it.
      this.message = { text: t("editor_failed"), bad: true };
      return;
    }
    const ed = document.createElement("tournament-match-editor");
    ed.tournament = this.tournament;
    ed.tournamentName = this.tournamentName;
    ed.teams = this.teams;
    ed.stages = this.stages;
    ed.teamSize = this.teamSize;
    ed.match = match;
    ed.onSaved = (m) => {
      this.message = {
        text: match ? t("saved") : t("created", { label: m.label }),
        bad: false,
      };
      void this.load();
    };
    document.body.appendChild(ed);
  }

  private async copyLink(m: TournamentMatch) {
    const link = matchLink(this.tournament, m.id);
    try {
      await navigator.clipboard.writeText(link);
      this.copied = m.id;
      setTimeout(() => {
        if (this.copied === m.id) this.copied = null;
      }, 2000);
    } catch {
      window.prompt(t("copy_link"), link);
    }
  }

  private visible(): TournamentMatch[] {
    const f = this.bracketFilter;
    const list =
      f === null
        ? this.items
        : this.items.filter((m) => m.bracket !== null && f.includes(m.bracket));
    const rank = { live: 0, lobby: 1, scheduled: 2, finished: 3, cancelled: 4 };
    return [...list].sort(
      (a, b) =>
        rank[a.status] - rank[b.status] ||
        (a.status === "finished"
          ? (b.finishedAt ?? 0) - (a.finishedAt ?? 0)
          : (a.scheduledAt ?? a.createdAt) - (b.scheduledAt ?? b.createdAt)),
    );
  }

  private modeText(m: TournamentMatch): string {
    const c = m.config;
    if (c.gameMode !== "Team") return translateText("game_mode.ffa");
    if (m.entry === "registered" && m.teams.length > 0) {
      return t("mode_teams", { n: m.teams.length });
    }
    if (typeof c.playerTeams === "string") {
      return translateText(`host_modal.teams_${c.playerTeams}`);
    }
    return t("mode_teams", { n: c.playerTeams ?? 2 });
  }

  private canJoin(m: TournamentMatch): boolean {
    if (m.entry === "open") return true;
    return m.teams.some((x) => this.myTeams.has(x.id));
  }

  private statusText(m: TournamentMatch): string {
    if (m.status === "lobby") {
      return m.startsAt !== null && m.startsAt > this.now
        ? t("starts_in", { time: fmtCountdown(m.startsAt - this.now) })
        : t("status_lobby");
    }
    if (m.status === "scheduled" && m.scheduledAt !== null) {
      return m.scheduledAt - this.now < 24 * 3600_000 &&
        m.scheduledAt > this.now
        ? t("starts_in", { time: fmtCountdown(m.scheduledAt - this.now) })
        : fmtTime(m.scheduledAt);
    }
    return t(`status_${m.status}`);
  }

  private renderMatch(m: TournamentMatch) {
    const c = m.config;
    const open = m.status === "lobby" || m.status === "live";
    const busy = this.busy === m.id;
    const roster = this.rosters.get(m.id);
    return html`<li
      class="match ${m.status} ${this.focusMatch === m.id ? "focus" : ""}"
      data-match=${m.id}
      data-status=${m.status}
    >
      <div class="top">
        <span class="pill ${m.status}">
          ${m.status === "live" ? html`<span class="dot"></span>` : nothing}
          ${t(`pill_${m.status}`)}
        </span>
        <h4 class="label">${m.label}</h4>
        ${
          m.entry === "registered"
            ? html`<span class="tag">${t("registered_only")}</span>`
            : nothing
        }
      </div>
      <dl class="facts">
        <div>
          <dt>${t("map")}</dt>
          <dd>${getMapName(c.gameMap) ?? c.gameMap}</dd>
        </div>
        <div>
          <dt>${t("mode")}</dt>
          <dd>${this.modeText(m)}</dd>
        </div>
        <div>
          <dt>${t("players")}</dt>
          <dd data-match-players>
            ${open && m.players !== null ? m.players : "–"} / ${c.maxPlayers}
          </dd>
        </div>
        <div>
          <dt>${t("when")}</dt>
          <dd data-match-when>${this.statusText(m)}</dd>
        </div>
      </dl>
      ${
        m.entry === "registered" && m.teams.length > 0
          ? html`<p class="teams muted">
              ${m.teams.map((x) => `[${x.tag}] ${x.name}`).join(" · ")}
            </p>`
          : nothing
      }
      ${
        m.status === "finished"
          ? html`<p class="winner" data-match-winner>
              ${
                m.winner
                  ? t("winner", {
                      name: m.winner.teamTag
                        ? `[${m.winner.teamTag}] ${m.winner.teamName ?? ""}`.trim()
                        : m.winner.name,
                      players: m.winner.players.join(", "),
                    })
                  : t("no_winner")
              }
            </p>`
          : nothing
      }
      <div class="actions">
        ${
          m.status === "lobby" && m.gameID !== null
            ? this.canJoin(m)
              ? html`<button
                  class="btn join"
                  data-match-join
                  @click=${() => joinMatchLobby(m.gameID!, false)}
                >
                  ${t("join")}
                </button>`
              : html`<span class="muted small" data-match-registered-note
                  >${t("registered_note")}</span
                >`
            : nothing
        }
        ${
          open && m.gameID !== null
            ? html`<button
                class="btn ghost"
                data-match-spectate
                @click=${() => joinMatchLobby(m.gameID!, true)}
              >
                ${t("spectate")}
              </button>`
            : nothing
        }
        ${
          m.status === "scheduled"
            ? html`<span class="muted small">${t("opens_note")}</span>`
            : nothing
        }
        ${
          m.status !== "cancelled"
            ? html`<button
                class="btn ghost"
                @click=${() => void this.copyLink(m)}
              >
                ${this.copied === m.id ? t("copied") : t("copy_link")}
              </button>`
            : nothing
        }
      </div>
      ${this.isHost() && !this.noHost ? this.renderHostRow(m, busy, roster) : nothing}
    </li>`;
  }

  private renderHostRow(
    m: TournamentMatch,
    busy: boolean,
    roster: RosterClient[] | undefined,
  ) {
    if (m.status === "finished" || m.status === "cancelled") return nothing;
    return html`<div class="host-row" data-host-actions>
      <span class="host-label">${t("host")}</span>
      ${
        m.status === "scheduled"
          ? html`<button
              class="btn ghost"
              ?disabled=${busy}
              data-host-open
              @click=${() => this.act(m.id, () => matchApi.open(m.id), t("opened"))}
            >
              ${t("open_lobby")}
            </button>`
          : nothing
      }
      ${
        m.status === "lobby" || m.status === "scheduled"
          ? html`<button
              class="btn start"
              ?disabled=${busy}
              data-host-start
              @click=${() => this.act(m.id, () => matchApi.start(m.id), t("started"))}
            >
              ${t("start_now")}
            </button>`
          : nothing
      }
      <button
        class="btn ghost"
        ?disabled=${busy}
        data-host-edit
        @click=${() => void this.openEditor(m)}
      >
        ${t("edit")}
      </button>
      <button
        class="btn danger"
        ?disabled=${busy}
        data-host-cancel
        @click=${() => {
          if (window.confirm(t("cancel_confirm", { label: m.label }))) {
            void this.act(m.id, () => matchApi.cancel(m.id), t("cancelled"));
          }
        }}
      >
        ${t("cancel_match")}
      </button>
      ${
        m.status === "lobby" || m.status === "live"
          ? html`<button
              class="btn ghost"
              data-host-roster
              aria-expanded=${roster !== undefined}
              @click=${() => {
                if (roster !== undefined) {
                  const next = new Map(this.rosters);
                  next.delete(m.id);
                  this.rosters = next;
                } else void this.loadRoster(m.id);
              }}
            >
              ${t("who_joined")}
            </button>`
          : nothing
      }
      ${
        roster !== undefined
          ? html`<ul class="roster" data-host-roster-list>
              ${
                roster.length === 0
                  ? html`<li class="muted">${t("nobody")}</li>`
                  : roster.map(
                      (r) =>
                        html`<li>
                          ${r.team ? html`<b>[${r.team}]</b> ` : nothing}${
                            r.clanTag ? `[${r.clanTag}] ` : ""
                          }${r.username}
                          ${
                            r.spectator
                              ? html`<span class="muted"
                                  >· ${t("spectator")}</span
                                >`
                              : nothing
                          }
                        </li>`,
                    )
              }
            </ul>`
          : nothing
      }
    </div>`;
  }

  render() {
    if (!signupsAvailable()) return nothing;
    const list = this.visible();
    const host = this.isHost() && !this.noHost;
    const lock = this.admin && !this.noHost && !this.noLock;
    if (
      !host &&
      this.loaded &&
      list.length === 0 &&
      this.bracketFilter !== null
    ) {
      return nothing;
    }
    return html`<section class="wrap" data-tournament-matches>
      <div class="head">
        <h3>${t("heading")}</h3>
        ${lock ? html`<host-panel-lock></host-panel-lock>` : nothing}
        ${
          host
            ? html`<button
                class="btn create"
                data-host-create
                @click=${() => void this.openEditor(null)}
              >
                + ${t("create_match")}
              </button>`
            : nothing
        }
      </div>
      ${
        host
          ? html`<p class="muted small host-note" data-host-panel>
              ${t("host_note")}
            </p>`
          : nothing
      }
      ${
        this.message
          ? html`<p class="msg ${this.message.bad ? "bad" : ""}" role="status">
              ${this.message.text}
            </p>`
          : nothing
      }
      ${
        !this.loaded
          ? html`<p class="muted small">${t("loading")}</p>`
          : list.length === 0
            ? html`<p class="muted small" data-matches-empty>${t("none")}</p>`
            : html`<ul class="list">
                ${list.map((m) => this.renderMatch(m))}
              </ul>`
      }
    </section>`;
  }

  static styles = css`
    :host {
      display: block;
      --line: rgb(255 255 255 / 0.09);
      --card: rgb(255 255 255 / 0.04);
      --muted: rgb(255 255 255 / 0.6);
      --aqua: #3fa9f5;
      --live: #ef4444;
      --good: #86efac;
      --gold: #facc15;
      color: rgb(255 255 255 / 0.92);
      font-family: inherit;
    }
    * {
      box-sizing: border-box;
    }
    h3,
    h4,
    p,
    ul,
    dl,
    dd {
      margin: 0;
      padding: 0;
    }
    ul {
      list-style: none;
    }
    button {
      font: inherit;
      color: inherit;
    }
    .wrap {
      display: grid;
      gap: 10px;
    }
    .head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    h3 {
      font-size: 13px;
      font-weight: 800;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      color: var(--muted);
    }
    .muted {
      color: var(--muted);
    }
    .small {
      font-size: 12.5px;
    }
    .msg {
      font-size: 13px;
      color: var(--good);
    }
    .msg.bad {
      color: #fca5a5;
    }
    .list {
      display: grid;
      gap: 10px;
    }
    .match {
      border: 1px solid var(--line);
      background: var(--card);
      border-radius: 14px;
      padding: 12px 14px;
      display: grid;
      gap: 10px;
    }
    .match.live {
      border-color: rgb(239 68 68 / 0.45);
    }
    .match.lobby {
      border-color: rgb(63 169 245 / 0.5);
    }
    .match.focus {
      box-shadow: 0 0 0 2px var(--aqua);
    }
    .top {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .label {
      font-size: 16px;
      font-weight: 800;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      padding: 3px 8px;
      border-radius: 999px;
      background: rgb(255 255 255 / 0.08);
    }
    .pill.live {
      background: rgb(239 68 68 / 0.18);
      color: #fecaca;
    }
    .pill.lobby {
      background: rgb(63 169 245 / 0.18);
      color: #bae6fd;
    }
    .pill.finished {
      background: rgb(250 204 21 / 0.14);
      color: #fde68a;
    }
    .dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--live);
      animation: pulse 1.4s infinite;
    }
    @keyframes pulse {
      50% {
        opacity: 0.35;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .dot {
        animation: none;
      }
    }
    .tag {
      font-size: 11px;
      font-weight: 700;
      padding: 2px 7px;
      border-radius: 6px;
      border: 1px solid rgb(250 204 21 / 0.4);
      color: #fde68a;
    }
    .facts {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 8px;
    }
    @media (max-width: 560px) {
      .facts {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }
    .facts dt {
      font-size: 10.5px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--muted);
    }
    .facts dd {
      font-size: 14px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      overflow-wrap: anywhere;
    }
    .teams {
      font-size: 12.5px;
    }
    .winner {
      font-size: 14px;
      font-weight: 700;
      color: var(--gold);
    }
    .actions,
    .host-row {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .host-row {
      border-top: 1px dashed var(--line);
      padding-top: 10px;
    }
    .host-label {
      font-size: 10.5px;
      font-weight: 800;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      color: var(--gold);
    }
    .btn {
      border: 1px solid rgb(255 255 255 / 0.16);
      background: rgb(255 255 255 / 0.06);
      border-radius: 10px;
      padding: 7px 12px;
      font-size: 13px;
      font-weight: 700;
      cursor: pointer;
    }
    .btn:hover {
      background: rgb(255 255 255 / 0.12);
    }
    .btn:disabled {
      opacity: 0.5;
      cursor: default;
    }
    .btn.join {
      background: #0084d1;
      border-color: #0084d1;
      padding: 10px 22px;
      font-size: 15px;
      font-weight: 800;
      letter-spacing: 0.06em;
      text-transform: uppercase;
    }
    .btn.join:hover {
      background: #0a95ea;
    }
    .btn.create,
    .btn.start {
      background: rgb(134 239 172 / 0.16);
      border-color: rgb(134 239 172 / 0.45);
      color: #dcfce7;
    }
    .btn.danger {
      border-color: rgb(239 68 68 / 0.45);
      color: #fecaca;
    }
    .roster {
      flex-basis: 100%;
      display: grid;
      gap: 3px;
      font-size: 13px;
    }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "tournament-matches": TournamentMatches;
  }
}
