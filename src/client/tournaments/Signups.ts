// Community tournaments from the edge, shown on the Tournaments page under the
// static ones: sign-ups (Verified accounts only), invites, the captain's view
// and, for admins, the Organiser panel (behind the host password, "Host panel
// 🔒", HostLock.ts). Kept apart from clans on purpose.

import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { css, html, LitElement, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { getUserMe } from "../Api";
import { getCurrentLanguage, translateText } from "../Translate";
import { renderVerificationStatus } from "../Verification";
import { hostEvents, hostState, setHostState } from "./HostSession";
import "./HostLock";
import {
  type AdminTournament,
  type InviteResult,
  signupApi,
  SignupError,
  type SignupFormat,
  type SignupMe,
  type SignupPublicTeam,
  type SignupRole,
  signupsAvailable,
  signupsChanged,
  type SignupStatus,
  type SignupTeam,
  type SignupTournament,
} from "./SignupsApi";
import "./TournamentMatches";

const t = (key: string, params?: Record<string, string | number>) =>
  translateText(`tournament_signup.${key}`, params);

const FORMATS: readonly SignupFormat[] = ["solo", "duos", "trios", "squads"];
const STATUSES: readonly SignupStatus[] = [
  "draft",
  "open",
  "closed",
  "live",
  "finished",
];
const KNOWN_ERRORS = new Set([
  "unauthorized",
  "not_verified",
  "registration_closed",
  "tournament_full",
  "tournament_not_found",
  "already_on_team",
  "tag_taken",
  "name_taken",
  "bad_team_name",
  "bad_team_tag",
  "no_team",
  "not_captain",
  "player_not_found",
  "target_not_verified",
  "ambiguous_name",
  "cannot_invite_self",
  "target_on_team",
  "already_invited",
  "invite_cooldown",
  "team_full",
  "subs_full",
  "subs_not_allowed",
  "invite_not_found",
  "team_inactive",
  "tournament_locked",
  "member_not_found",
  "team_incomplete",
  "team_not_found",
  "format_locked",
  "bad_times",
  "rate_limited",
  "network",
]);

export function signupErrorText(e: unknown): string {
  const code = e instanceof SignupError ? e.code : "error";
  return t(`error.${KNOWN_ERRORS.has(code) ? code : "generic"}`);
}

function fmtDate(ms: number | null): string {
  if (ms === null) return t("tbd");
  try {
    return new Intl.DateTimeFormat(getCurrentLanguage(), {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toLocaleString();
  }
}

/** ms → the value of an <input type="datetime-local"> (local time). */
function toLocalInput(ms: number | null): string {
  if (ms === null) return "";
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
}

function fromLocalInput(v: string): number | null {
  if (!v) return null;
  const ms = new Date(v).getTime();
  return Number.isFinite(ms) ? ms : null;
}

const formatLine = (x: SignupTournament) =>
  x.subsAllowed > 0
    ? t("format_with_subs", {
        format: t(`format_${x.format}`),
        subs: x.subsAllowed,
      })
    : t(`format_${x.format}`);

@customElement("tournament-signups")
export class TournamentSignups extends LitElement {
  @state() private list: SignupTournament[] = [];
  @state() private me: SignupMe | null = null;
  @state() private userMe: UserMeResponse | false = false;
  @state() private selected: string | null = null;
  @state() private detail: {
    tournament: SignupTournament;
    teams: SignupPublicTeam[];
  } | null = null;
  @state() private registering = false;
  @state() private organiser = false;
  @state() private admin: AdminTournament[] = [];
  /** The host password session is open (HostSession.ts). */
  @state() private hostOpen = hostState().unlocked;
  @state() private busy = false;
  @state() private message: { text: string; bad: boolean } | null = null;
  @state() private inviteResults: InviteResult[] = [];
  @state() private confirmWithdraw = false;
  /** A shared match link's match, for the Matches list. */
  @state() private focusMatch: string | null = null;
  /** A tournament to open once the list has loaded (a shared link). */
  private pendingOpen: string | null = null;

  private readonly onHost = () => {
    const open = hostState().unlocked;
    if (open === this.hostOpen) return;
    this.hostOpen = open;
    if (!open) {
      this.organiser = false;
      this.admin = [];
    } else if (this.selected) {
      void this.loadAdmin();
    }
  };

  connectedCallback() {
    super.connectedCallback();
    hostEvents.addEventListener("change", this.onHost);
    if (signupsAvailable()) void this.load();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    hostEvents.removeEventListener("change", this.onHost);
  }

  /** An admin with the host panel unlocked. */
  private isHost(): boolean {
    return this.me?.admin === true && this.hostOpen;
  }

  private async load() {
    const [list, userMe] = await Promise.all([
      signupApi.list().catch(() => [] as SignupTournament[]),
      getUserMe().catch(() => false as const),
    ]);
    this.list = list;
    this.userMe = userMe;
    this.me = userMe ? await signupApi.me().catch(() => null) : null;
    if (this.me?.host) setHostState(this.me.host);
    if (this.pendingOpen !== null) {
      const id = this.pendingOpen;
      this.pendingOpen = null;
      if (this.list.some((x) => x.id === id)) this.open(id);
    }
    if (this.selected) await this.loadDetail(this.selected);
    // Admins: the Organiser panel, and the approved team ids the Host
    // panel's registered-teams matches pick from.
    if (this.isHost() && (this.organiser || this.selected)) {
      await this.loadAdmin();
    }
  }

  private async loadDetail(id: string) {
    this.detail = await signupApi.detail(id).catch(() => null);
  }

  private async loadAdmin() {
    if (!this.isHost()) return;
    this.admin = await signupApi.adminList().catch(() => []);
  }

  /** Runs a mutation, shows its outcome, reloads. */
  private async act(fn: () => Promise<unknown>, okText?: string) {
    if (this.busy) return;
    this.busy = true;
    this.message = null;
    try {
      await fn();
      if (okText) this.message = { text: okText, bad: false };
      signupsChanged();
      await this.load();
      return true;
    } catch (e) {
      this.message = { text: signupErrorText(e), bad: true };
      return false;
    } finally {
      this.busy = false;
    }
  }

  /** Opens a tournament's page (a shared `#tournament=<id>&match=` link). */
  openTournament(id: string, match: string | null = null) {
    this.focusMatch = match;
    if (this.list.some((x) => x.id === id)) this.open(id);
    else this.pendingOpen = id;
  }

  private open(id: string) {
    if (this.isHost() && this.admin.length === 0) {
      void this.loadAdmin();
    }
    this.selected = id;
    this.registering = false;
    this.message = null;
    this.inviteResults = [];
    this.confirmWithdraw = false;
    void this.loadDetail(id);
    void this.updateComplete.then(() =>
      this.scrollIntoView({ block: "start", behavior: "smooth" }),
    );
  }

  private back() {
    this.selected = null;
    this.detail = null;
    this.message = null;
  }

  private myTeam(tournamentId: string): SignupTeam | undefined {
    return this.me?.teams.find(
      (x) =>
        x.tournamentId === tournamentId &&
        (x.status === "pending" || x.status === "approved"),
    );
  }

  render() {
    if (!signupsAvailable()) return nothing;
    const isAdmin = this.me?.admin === true;
    if (this.list.length === 0 && !isAdmin && !this.me?.invites.length) {
      return nothing;
    }
    return html`<section class="wrap" data-tournament-signups>
      <div class="head">
        <h2 class="group-title">${t("heading")}</h2>
        ${isAdmin ? html`<host-panel-lock></host-panel-lock>` : nothing}
        ${
          this.isHost()
            ? html`<button
                class="ghost"
                data-organiser-toggle
                aria-pressed=${this.organiser}
                @click=${() => {
                  this.organiser = !this.organiser;
                  if (this.organiser) void this.loadAdmin();
                }}
              >
                ${t("organiser")}
              </button>`
            : nothing
        }
      </div>
      ${this.renderInvites()}
      ${this.organiser && this.isHost() ? this.renderOrganiser() : nothing}
      ${
        this.selected && this.detail
          ? this.renderDetail(this.detail.tournament, this.detail.teams)
          : this.list.length === 0
            ? html`<p class="muted">${t("none")}</p>`
            : this.list.map((x) => this.renderCard(x))
      }
    </section>`;
  }

  private renderMessage() {
    return this.message
      ? html`<p
          class="msg ${this.message.bad ? "bad" : "good"}"
          role="status"
          data-signup-message
        >
          ${this.message.text}
        </p>`
      : nothing;
  }

  // --- Invites -----------------------------------------------------------------------

  private renderInvites() {
    const invites = this.me?.invites ?? [];
    if (invites.length === 0) return nothing;
    return html`<div class="box invites" data-signup-invites>
      <h3>${t("invites_heading")}</h3>
      ${invites.map(
        (i) =>
          html`<div class="row" data-invite=${i.teamId}>
            <span class="grow">
              ${t(i.role === "sub" ? "invite_line_sub" : "invite_line", {
                captain: i.captain,
                team: i.teamName,
                tag: i.teamTag,
                tournament: i.tournamentName,
              })}
            </span>
            <button
              class="pri sm"
              ?disabled=${this.busy}
              @click=${() =>
                this.act(
                  () => signupApi.respond(i.teamId, true),
                  t("invite_accepted"),
                )}
            >
              ${t("accept")}
            </button>
            <button
              class="ghost sm"
              ?disabled=${this.busy}
              @click=${() => this.act(() => signupApi.respond(i.teamId, false))}
            >
              ${t("decline")}
            </button>
          </div>`,
      )}
    </div>`;
  }

  // --- List and detail ---------------------------------------------------------------

  private statusChip(x: SignupTournament) {
    const key = x.registrationOpen ? "reg_open" : `status_${x.status}`;
    return html`<span class="chip ${x.registrationOpen ? "open" : x.status}"
      >${t(key)}</span
    >`;
  }

  private renderCard(x: SignupTournament) {
    const team = this.myTeam(x.id);
    return html`<div class="box card" data-signup-tournament=${x.id}>
      <div class="row">
        <span class="name grow">${x.name}</span>
        ${this.statusChip(x)}
      </div>
      <div class="facts">
        <span>${formatLine(x)}</span>
        <span
          >${t("teams_count", { n: x.teamsRegistered, max: x.maxTeams })}</span
        >
        <span>${t("closes", { date: fmtDate(x.regClosesAt) })}</span>
      </div>
      <div class="row">
        ${
          team
            ? html`<span class="muted grow"
                >${t("your_team", { team: team.name, tag: team.tag })}</span
              >`
            : html`<span class="grow"></span>`
        }
        ${
          x.registrationOpen && !team
            ? html`<button
                class="pri"
                data-register
                @click=${() => {
                  this.open(x.id);
                  this.registering = true;
                }}
              >
                ${t("register")}
              </button>`
            : nothing
        }
        <button class="ghost" @click=${() => this.open(x.id)}>
          ${t("details")}
        </button>
      </div>
    </div>`;
  }

  private renderDetail(x: SignupTournament, teams: SignupPublicTeam[]) {
    const team = this.myTeam(x.id);
    const past = this.me?.teams.find(
      (m) => m.tournamentId === x.id && !this.myTeam(x.id),
    );
    return html`<div class="detail" data-signup-detail=${x.id}>
      <button class="link" @click=${() => this.back()}>← ${t("back")}</button>
      <div class="box">
        <div class="row">
          <h3 class="name grow">${x.name}</h3>
          ${this.statusChip(x)}
        </div>
        <dl class="kv">
          <dt>${t("fact_format")}</dt>
          <dd>${formatLine(x)}</dd>
          <dt>${t("fact_teams")}</dt>
          <dd>
            ${t("teams_count", { n: x.teamsRegistered, max: x.maxTeams })}
          </dd>
          ${
            x.regOpensAt !== null
              ? html`<dt>${t("fact_opens")}</dt>
                  <dd>${fmtDate(x.regOpensAt)}</dd>`
              : nothing
          }
          <dt>${t("fact_closes")}</dt>
          <dd>${fmtDate(x.regClosesAt)}</dd>
          <dt>${t("fact_starts")}</dt>
          <dd>${fmtDate(x.startsAt)}</dd>
          ${
            x.prize
              ? html`<dt>${t("fact_prize")}</dt>
                  <dd>${x.prize}</dd>`
              : nothing
          }
        </dl>
        ${
          x.rules
            ? html`<h4>${t("rules")}</h4>
                <p class="rules">${x.rules}</p>`
            : nothing
        }
      </div>
      ${this.renderMatches(x)} ${this.renderMessage()}
      ${
        team
          ? this.renderMyTeam(x, team)
          : html`${
              past
                ? html`<p class="muted">
                    ${t(`past_${past.status}`, { team: past.name })}
                  </p>`
                : nothing
            }
            ${this.renderRegister(x)}`
      }
      <div class="box">
        <h3>${t("approved_heading", { n: teams.length })}</h3>
        ${
          teams.length === 0
            ? html`<p class="muted">${t("approved_none")}</p>`
            : html`<ul class="teams">
                ${teams.map(
                  (tm) =>
                    html`<li>
                      <b class="tag">${tm.tag}</b> ${tm.name}
                      <span class="muted"
                        >${tm.players.join(", ")}${
                          tm.subs.length
                            ? ` · ${t("subs")}: ${tm.subs.join(", ")}`
                            : ""
                        }</span
                      >
                    </li>`,
                )}
              </ul>`
        }
      </div>
    </div>`;
  }

  /** The host's games inside this tournament (TournamentMatches.ts). */
  private renderMatches(x: SignupTournament) {
    const adminT = this.admin.find((a) => a.id === x.id);
    return html`<div class="box">
      <tournament-matches
        .tournament=${x.id}
        .tournamentName=${x.name}
        .teamSize=${x.teamSize}
        .focusMatch=${this.focusMatch}
        .noLock=${true}
        .teams=${(adminT?.teams ?? [])
          .filter((tm) => tm.status === "approved")
          .map((tm) => ({ id: tm.id, tag: tm.tag, name: tm.name }))}
      ></tournament-matches>
    </div>`;
  }

  // --- Register ----------------------------------------------------------------------

  private renderRegister(x: SignupTournament) {
    if (!x.registrationOpen) {
      return html`<p class="muted">${t("reg_closed_note")}</p>`;
    }
    if (!this.registering) {
      return html`<button
        class="pri"
        data-register
        @click=${() => (this.registering = true)}
      >
        ${t("register")}
      </button>`;
    }
    if (!this.userMe || !this.me) {
      return html`<div class="box" data-signup-locked>
        <p>${t("sign_in_needed")}</p>
        ${renderVerificationStatus(this.userMe)}
      </div>`;
    }
    if (!this.me.verified) {
      return html`<div class="box" data-signup-locked>
        <p>${t("verified_needed")}</p>
        ${renderVerificationStatus(this.userMe)}
      </div>`;
    }
    const playerSlots = x.teamSize - 1;
    return html`<form
      class="box form"
      data-register-form
      @submit=${(e: Event) => this.submitRegister(e, x)}
    >
      <h3>${t("register_heading")}</h3>
      <label
        >${t("team_name")}
        <input name="name" required minlength="3" maxlength="32" />
      </label>
      <label
        >${t("team_tag")}
        <input
          name="tag"
          required
          minlength="2"
          maxlength="5"
          pattern="[A-Za-z0-9]{2,5}"
          class="upper"
        />
      </label>
      ${Array.from(
        { length: playerSlots },
        (_, i) =>
          html`<label
            >${t("invite_player", { n: i + 2 })}
            <input
              name="player"
              maxlength="64"
              placeholder=${t("name_placeholder")}
            />
          </label>`,
      )}
      ${Array.from(
        { length: x.subsAllowed },
        (_, i) =>
          html`<label
            >${t("invite_sub", { n: i + 1 })}
            <input name="sub" maxlength="64" placeholder=${t("optional")} />
          </label>`,
      )}
      <p class="muted small">${t("register_hint")}</p>
      <div class="row">
        <span class="grow"></span>
        <button
          type="button"
          class="ghost"
          @click=${() => (this.registering = false)}
        >
          ${t("cancel")}
        </button>
        <button class="pri" type="submit" ?disabled=${this.busy}>
          ${t("submit")}
        </button>
      </div>
    </form>`;
  }

  private async submitRegister(e: Event, x: SignupTournament) {
    e.preventDefault();
    const form = new FormData(e.target as HTMLFormElement);
    const invites: { name: string; role: SignupRole }[] = [];
    for (const role of ["player", "sub"] as const) {
      for (const v of form.getAll(role)) {
        const name = String(v).trim();
        if (name) invites.push({ name, role });
      }
    }
    let results: InviteResult[] = [];
    const ok = await this.act(async () => {
      const r = await signupApi.createTeam(x.id, {
        name: String(form.get("name") ?? ""),
        tag: String(form.get("tag") ?? ""),
        invites,
      });
      results = r.invites;
    }, t("registered"));
    if (ok) {
      this.registering = false;
      this.inviteResults = results;
    }
  }

  // --- Captain / member view ---------------------------------------------------------

  private renderMyTeam(x: SignupTournament, team: SignupTeam) {
    const captain = this.me?.captainOf.includes(team.id) === true;
    const players = team.members.filter((m) => m.role === "player");
    const subs = team.members.filter((m) => m.role === "sub");
    const openPlayer =
      players.length < x.teamSize && x.registrationOpen && captain;
    const openSub =
      subs.length < x.subsAllowed && x.registrationOpen && captain;
    const locked = x.status === "live" || x.status === "finished";
    return html`<div class="box" data-my-team=${team.id}>
      <div class="row">
        <h3 class="grow"><b class="tag">${team.tag}</b> ${team.name}</h3>
        <span class="chip ${team.status}">${t(`team_${team.status}`)}</span>
      </div>
      <p class="muted">
        ${
          team.complete
            ? team.status === "approved"
              ? t("team_ready")
              : t("team_complete")
            : t("team_incomplete", {
                n: players.filter((m) => m.state === "accepted").length,
                size: x.teamSize,
              })
        }
      </p>
      ${
        this.inviteResults.some((r) => !r.ok)
          ? html`<ul class="results">
              ${this.inviteResults
                .filter((r) => !r.ok)
                .map(
                  (r) =>
                    html`<li class="bad">
                      ${r.name}:
                      ${signupErrorText(new SignupError(r.code ?? "error"))}
                    </li>`,
                )}
            </ul>`
          : nothing
      }
      <ul class="members">
        ${team.members.map(
          (m) =>
            html`<li>
              <span class="grow"
                >${m.name}
                <span class="muted"
                  >${
                    m.captain
                      ? t("captain")
                      : m.role === "sub"
                        ? t("sub")
                        : t("player")
                  }</span
                ></span
              >
              <span class="chip ${m.state}">${t(`state_${m.state}`)}</span>
              ${
                captain && !m.captain && m.publicId && !locked
                  ? html`<button
                      class="ghost sm"
                      ?disabled=${this.busy}
                      @click=${() =>
                        this.act(() => signupApi.remove(x.id, m.publicId!))}
                    >
                      ${t(m.state === "invited" ? "cancel_invite" : "remove")}
                    </button>`
                  : nothing
              }
            </li>`,
        )}
      </ul>
      ${
        openPlayer || openSub
          ? html`<form
              class="row invite-form"
              data-invite-form
              @submit=${(e: Event) => this.submitInvite(e, x)}
            >
              <input
                name="name"
                class="grow"
                required
                maxlength="64"
                placeholder=${t("name_placeholder")}
                aria-label=${t("name_placeholder")}
              />
              <select name="role" aria-label=${t("role")}>
                ${openPlayer ? html`<option value="player">${t("player")}</option>` : nothing}
                ${openSub ? html`<option value="sub">${t("sub")}</option>` : nothing}
              </select>
              <button class="pri sm" type="submit" ?disabled=${this.busy}>
                ${t("invite")}
              </button>
            </form>`
          : nothing
      }
      ${
        captain && !locked
          ? this.confirmWithdraw
            ? html`<div class="row">
                <span class="grow">${t("withdraw_confirm")}</span>
                <button
                  class="ghost sm"
                  @click=${() => (this.confirmWithdraw = false)}
                >
                  ${t("cancel")}
                </button>
                <button
                  class="danger sm"
                  ?disabled=${this.busy}
                  @click=${async () => {
                    this.confirmWithdraw = false;
                    await this.act(
                      () => signupApi.withdraw(x.id),
                      t("withdrawn"),
                    );
                  }}
                >
                  ${t("withdraw")}
                </button>
              </div>`
            : html`<button
                class="link danger-text"
                @click=${() => (this.confirmWithdraw = true)}
              >
                ${t("withdraw")}
              </button>`
          : nothing
      }
    </div>`;
  }

  private async submitInvite(e: Event, x: SignupTournament) {
    e.preventDefault();
    const el = e.target as HTMLFormElement;
    const form = new FormData(el);
    const ok = await this.act(
      () =>
        signupApi.invite(
          x.id,
          String(form.get("name") ?? ""),
          form.get("role") === "sub" ? "sub" : "player",
        ),
      t("invite_sent"),
    );
    if (ok) el.reset();
  }

  // --- Organiser ---------------------------------------------------------------------

  private renderOrganiser() {
    return html`<div class="box organiser" data-organiser>
      <h3>${t("org_heading")}</h3>
      ${this.selected ? nothing : this.renderMessage()}
      <form class="form grid" @submit=${(e: Event) => this.submitCreate(e)}>
        <label class="wide"
          >${t("org_name")}
          <input name="name" required minlength="3" maxlength="80" />
        </label>
        <label
          >${t("fact_format")}
          <select name="format">
            ${FORMATS.map((f) => html`<option value=${f}>${t(`format_${f}`)}</option>`)}
          </select>
        </label>
        <label
          >${t("org_subs")}
          <input name="subs" type="number" min="0" max="4" value="0" />
        </label>
        <label
          >${t("org_max_teams")}
          <input name="max" type="number" min="2" max="512" value="16" />
        </label>
        <label
          >${t("org_status")}
          <select name="status">
            ${STATUSES.map(
              (s) => html`<option value=${s}>${t(`status_${s}`)}</option>`,
            )}
          </select>
        </label>
        <label
          >${t("fact_opens")}
          <input name="opens" type="datetime-local" />
        </label>
        <label
          >${t("fact_closes")}
          <input name="closes" type="datetime-local" required />
        </label>
        <label
          >${t("fact_starts")}
          <input name="starts" type="datetime-local" />
        </label>
        <label
          >${t("fact_prize")}
          <input name="prize" maxlength="500" />
        </label>
        <label class="wide"
          >${t("rules")}
          <textarea name="rules" rows="3" maxlength="4000"></textarea>
        </label>
        <div class="row wide">
          <span class="grow"></span>
          <button class="pri" type="submit" ?disabled=${this.busy}>
            ${t("org_create")}
          </button>
        </div>
      </form>
      ${this.admin.map((x) => this.renderAdminTournament(x))}
    </div>`;
  }

  private async submitCreate(e: Event) {
    e.preventDefault();
    const el = e.target as HTMLFormElement;
    const f = new FormData(el);
    const text = (k: string) => {
      const v = String(f.get(k) ?? "").trim();
      return v ? v : null;
    };
    const ok = await this.act(
      () =>
        signupApi.adminCreate({
          name: String(f.get("name") ?? ""),
          format: f.get("format"),
          subsAllowed: Number(f.get("subs") ?? 0),
          maxTeams: Number(f.get("max") ?? 16),
          status: f.get("status"),
          regOpensAt: fromLocalInput(String(f.get("opens") ?? "")),
          regClosesAt: fromLocalInput(String(f.get("closes") ?? "")),
          startsAt: fromLocalInput(String(f.get("starts") ?? "")),
          prize: text("prize"),
          rules: text("rules"),
        }),
      t("org_created"),
    );
    if (ok) el.reset();
  }

  private renderAdminTournament(x: AdminTournament) {
    return html`<div class="box inner" data-admin-tournament=${x.id}>
      <div class="row">
        <span class="name grow">${x.name}</span>
        <label class="inline"
          >${t("org_status")}
          <select
            @change=${(e: Event) =>
              this.act(
                () =>
                  signupApi.adminPatch(x.id, {
                    status: (e.target as HTMLSelectElement).value,
                  }),
                t("org_saved"),
              )}
          >
            ${STATUSES.map(
              (s) =>
                html`<option value=${s} ?selected=${s === x.status}>
                  ${t(`status_${s}`)}
                </option>`,
            )}
          </select>
        </label>
      </div>
      <div class="facts">
        <span>${formatLine(x)}</span>
        <span
          >${t("teams_count", { n: x.teamsRegistered, max: x.maxTeams })}</span
        >
        <span>${t("closes", { date: fmtDate(x.regClosesAt) })}</span>
        <label class="inline"
          >${t("fact_closes")}
          <input
            type="datetime-local"
            .value=${toLocalInput(x.regClosesAt)}
            @change=${(e: Event) => {
              const v = fromLocalInput((e.target as HTMLInputElement).value);
              if (v !== null) {
                void this.act(
                  () => signupApi.adminPatch(x.id, { regClosesAt: v }),
                  t("org_saved"),
                );
              }
            }}
          />
        </label>
      </div>
      ${
        x.teams.length === 0
          ? html`<p class="muted">${t("org_no_teams")}</p>`
          : html`<ul class="members">
              ${x.teams.map(
                (tm) =>
                  html`<li data-admin-team=${tm.id}>
                    <span class="grow"
                      ><b class="tag">${tm.tag}</b> ${tm.name}
                      <span class="muted"
                        >${tm.members
                          .map(
                            (m) =>
                              `${m.name}${m.state === "invited" ? ` (${t("state_invited")})` : ""}${m.role === "sub" ? ` (${t("sub")})` : ""}`,
                          )
                          .join(", ")}</span
                      ></span
                    >
                    <span class="chip ${tm.status}"
                      >${t(`team_${tm.status}`)}${
                        tm.complete ? "" : ` · ${t("org_incomplete")}`
                      }</span
                    >
                    ${
                      tm.status === "pending"
                        ? html`<button
                            class="pri sm"
                            ?disabled=${this.busy || !tm.complete}
                            @click=${() =>
                              this.act(() =>
                                signupApi.adminTeamStatus(tm.id, "approved"),
                              )}
                          >
                            ${t("org_approve")}
                          </button>`
                        : nothing
                    }
                    ${
                      tm.status === "pending" || tm.status === "approved"
                        ? html`<button
                            class="ghost sm"
                            ?disabled=${this.busy}
                            @click=${() =>
                              this.act(() =>
                                signupApi.adminTeamStatus(tm.id, "rejected"),
                              )}
                          >
                            ${t("org_reject")}
                          </button>`
                        : nothing
                    }
                    <button
                      class="danger sm"
                      ?disabled=${this.busy}
                      @click=${() =>
                        this.act(() => signupApi.adminRemoveTeam(tm.id))}
                    >
                      ${t("remove")}
                    </button>
                  </li>`,
              )}
            </ul>`
      }
    </div>`;
  }

  static styles = css`
    :host {
      display: block;
      color: var(--text, #fff);
      font-family: inherit;
    }
    * {
      box-sizing: border-box;
    }
    h2,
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
    .wrap {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .head {
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .head .group-title {
      flex: 1;
    }
    .group-title {
      font-size: 13px;
      font-weight: 800;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: var(--muted, rgb(255 255 255 / 0.6));
    }
    .box {
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding: 16px;
      border-radius: 14px;
      border: 1px solid var(--line, rgb(255 255 255 / 0.09));
      background: var(--card, rgb(255 255 255 / 0.04));
    }
    .box.inner {
      background: rgb(0 0 0 / 0.15);
    }
    .detail {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .row {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .grow {
      flex: 1 1 auto;
      min-width: 0;
    }
    .name {
      font-size: 17px;
      font-weight: 800;
    }
    h3 {
      font-size: 15px;
      font-weight: 800;
    }
    h4 {
      font-size: 13px;
      font-weight: 800;
      color: var(--muted);
    }
    .facts {
      display: flex;
      flex-wrap: wrap;
      gap: 6px 16px;
      font-size: 14px;
      color: var(--muted, rgb(255 255 255 / 0.6));
    }
    .muted {
      color: var(--muted, rgb(255 255 255 / 0.6));
      font-size: 14px;
    }
    .small {
      font-size: 12px;
    }
    .rules {
      white-space: pre-wrap;
      font-size: 14px;
      line-height: 1.5;
    }
    .kv {
      display: grid;
      grid-template-columns: max-content 1fr;
      gap: 6px 16px;
      font-size: 14px;
    }
    .kv dt {
      color: var(--muted);
    }
    .chip {
      display: inline-block;
      padding: 3px 9px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 700;
      background: var(--card-2, rgb(255 255 255 / 0.07));
      border: 1px solid var(--line-2, rgb(255 255 255 / 0.16));
      white-space: nowrap;
    }
    .chip.open,
    .chip.approved,
    .chip.accepted {
      color: var(--good, #86efac);
      border-color: rgb(134 239 172 / 0.35);
    }
    .chip.live {
      color: var(--live, #ef4444);
    }
    .chip.pending,
    .chip.invited {
      color: var(--gold, #facc15);
      border-color: rgb(250 204 21 / 0.35);
    }
    .chip.rejected,
    .chip.withdrawn,
    .chip.declined {
      color: #fca5a5;
    }
    .tag {
      color: var(--cyan, #7dd3fc);
      letter-spacing: 0.04em;
    }
    .teams li,
    .members li {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      padding: 8px 0;
      border-top: 1px solid var(--line, rgb(255 255 255 / 0.09));
      font-size: 14px;
    }
    .teams li {
      display: block;
    }
    .teams li:first-child,
    .members li:first-child {
      border-top: 0;
    }
    button {
      font: inherit;
      cursor: pointer;
      border-radius: 10px;
      border: 1px solid transparent;
      height: 40px;
      padding: 0 16px;
      font-size: 14px;
      font-weight: 700;
      color: #fff;
    }
    button:disabled {
      opacity: 0.5;
      cursor: default;
    }
    button.sm {
      height: 32px;
      padding: 0 12px;
      font-size: 13px;
    }
    .pri {
      background: linear-gradient(180deg, #1597e6, var(--blue, #0084d1));
    }
    .ghost {
      background: transparent;
      border-color: var(--line-2, rgb(255 255 255 / 0.16));
    }
    .ghost[aria-pressed="true"] {
      background: var(--card-2);
    }
    .danger {
      background: #b91c1c;
    }
    .link {
      align-self: flex-start;
      background: none;
      border: 0;
      height: auto;
      padding: 0;
      color: var(--cyan, #7dd3fc);
    }
    .danger-text {
      color: #fca5a5;
    }
    .msg {
      padding: 10px 14px;
      border-radius: 10px;
      font-size: 14px;
    }
    .msg.good {
      background: rgb(134 239 172 / 0.12);
      color: var(--good, #86efac);
    }
    .msg.bad,
    .results .bad {
      color: #fca5a5;
    }
    .msg.bad {
      background: rgb(239 68 68 / 0.12);
    }
    .results {
      font-size: 13px;
    }
    .form {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .form.grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
    }
    .form .wide {
      grid-column: 1 / -1;
    }
    label {
      display: flex;
      flex-direction: column;
      gap: 4px;
      font-size: 13px;
      color: var(--muted, rgb(255 255 255 / 0.6));
    }
    label.inline {
      flex-direction: row;
      align-items: center;
      gap: 6px;
    }
    input,
    select,
    textarea {
      font: inherit;
      font-size: 14px;
      color: #fff;
      background: rgb(0 0 0 / 0.3);
      border: 1px solid var(--line-2, rgb(255 255 255 / 0.16));
      border-radius: 8px;
      padding: 8px 10px;
      min-width: 0;
      color-scheme: dark;
    }
    input.upper {
      text-transform: uppercase;
    }
    .invite-form input {
      flex: 1 1 160px;
    }
    /* The shared verification checklist uses Tailwind classes. */
    .flex {
      display: flex;
    }
    .flex-col {
      flex-direction: column;
    }
    .items-start {
      align-items: flex-start;
    }
    .items-center {
      align-items: center;
    }
    .gap-1 {
      gap: 4px;
    }
    .gap-1\\.5 {
      gap: 6px;
    }
    .gap-2 {
      gap: 8px;
    }
    .text-sm {
      font-size: 14px;
    }
    .text-xs {
      font-size: 12px;
    }
    .font-bold {
      font-weight: 700;
    }
    .font-black {
      font-weight: 900;
    }
    .text-green-400 {
      color: #4ade80;
    }
    .text-red-400 {
      color: #f87171;
    }
    .text-white\\/50 {
      color: rgb(255 255 255 / 0.5);
    }
    .text-white\\/60 {
      color: rgb(255 255 255 / 0.6);
    }
    .text-amber-200\\/80 {
      color: rgb(253 230 138 / 0.8);
    }
    .block {
      display: block;
    }
    [data-verification-recheck] {
      background: #6366f1;
      height: 32px;
    }
    @media (max-width: 520px) {
      .kv {
        grid-template-columns: 1fr;
        gap: 2px;
      }
      .kv dd {
        margin-bottom: 6px;
      }
    }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "tournament-signups": TournamentSignups;
  }
}
