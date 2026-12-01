import { html, LitElement, nothing, TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import { fetchClanLeaderboard } from "../../ClanApi";
import { isFrontlinerApi } from "../../FrontlinerFlag";
import {
  CLAN_SKILL_MIN_GAMES,
  CLAN_SKILL_MIN_PLAYERS,
  ClanSkillEntry,
  ClanSkillResult,
  rankClansBySkill,
  RankedClanSkillEntry,
} from "../../leaderboard/ClanSkill";
import {
  formatPercent,
  PodiumEntry,
  renderPodium,
  renderRankChip,
  renderSamplePill,
  renderWinRateBar,
} from "../../leaderboard/Podium";
import { sampleClans } from "../../leaderboard/SampleData";
import { leaderboardSamplesAllowed } from "../../leaderboard/SampleMode";
import { translateText } from "../../Utils";
import { emptyState } from "../page/PageKit";

/**
 * The clan board, ranked on skill rather than size (see ClanSkill.ts): the
 * median win rate of members with enough games. The stats API only serves
 * clan-level totals today, so production shows an empty state until it
 * serves per-member stats; dev builds show a labelled sample board. With
 * FRONTLINER_API the edge's per-member stats are ranked for real.
 */
@customElement("leaderboard-clan-table")
export class LeaderboardClanTable extends LitElement {
  @state() private result: ClanSkillResult | null = null;
  @state() private isLoading = false;
  @state() private sample = false;

  private hasLoaded = false;

  createRenderRoot() {
    return this;
  }

  public async ensureLoaded() {
    if (this.hasLoaded || this.isLoading) return;
    await this.loadClanLeaderboard();
  }

  public async loadClanLeaderboard() {
    this.isLoading = true;
    try {
      if (leaderboardSamplesAllowed()) {
        this.sample = true;
        this.result = rankClansBySkill(sampleClans());
        return;
      }
      // The Frontliner edge serves the per-member stats this board ranks on
      // (GET /public/clans/skill, refreshed every 5 minutes).
      const skill = isFrontlinerApi() ? this.fetchSkill() : null;
      // The live endpoint still sets the board's date range; its rows are
      // clan totals, which this board deliberately doesn't rank on.
      const data = await fetchClanLeaderboard();
      if (data) {
        this.dispatchEvent(
          new CustomEvent<{ start: string; end: string }>("date-range-change", {
            detail: { start: data.start, end: data.end },
            bubbles: true,
            composed: true,
          }),
        );
      }
      this.result = skill ? await skill : null;
    } catch (error) {
      console.warn("loadClanLeaderboard: request failed", error);
      this.result = null;
    } finally {
      this.hasLoaded = true;
      this.isLoading = false;
    }
  }

  private async fetchSkill(): Promise<ClanSkillResult | null> {
    const { fetchClanSkill } = await import("../../FrontlinerApi");
    const res = await fetchClanSkill("all");
    if (!res.ok) {
      console.warn("loadClanLeaderboard: clan skill failed", res.code);
      return null;
    }
    return rankClansBySkill(res.data);
  }

  private ruleText(): string {
    return translateText("leaderboard_rework.clan_rule", {
      games: CLAN_SKILL_MIN_GAMES,
      players: CLAN_SKILL_MIN_PLAYERS,
    });
  }

  private renderHeader(): TemplateResult {
    return html`
      <div
        class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 pt-4 sm:px-6"
      >
        <div class="min-w-0">
          <h3 class="pg-section-title text-white!">
            ${translateText("leaderboard_rework.clan_title")}
          </h3>
          <p class="text-white/50 text-xs mt-1" data-clan-rule>
            ${this.ruleText()}
          </p>
        </div>
        ${this.sample ? renderSamplePill() : nothing}
      </div>
    `;
  }

  private podiumEntry(clan: RankedClanSkillEntry): PodiumEntry {
    return {
      place: clan.rank as 1 | 2 | 3,
      key: clan.tag,
      title: `[${clan.tag}]`,
      subtitle: clan.name,
      stat: formatPercent(clan.skill),
      statLabel: translateText("leaderboard_rework.clan_skill"),
      winRate: clan.skill,
      games: clan.totalGames,
      meta: translateText("leaderboard_rework.clan_meta", {
        qualifying: clan.qualifying,
        members: clan.members,
        games: clan.totalGames.toLocaleString(),
      }),
    };
  }

  private renderColumnHeads(): TemplateResult {
    return html`
      <div
        class="grid grid-cols-[2.75rem_minmax(0,1fr)_5.5rem] sm:grid-cols-[3rem_minmax(0,1fr)_8rem_7rem_6rem] items-center gap-3 px-4 sm:px-6 h-[34px] text-white/40 text-[11px] font-semibold uppercase tracking-[0.08em] border-b border-white/10 bg-[rgb(9_14_24/0.96)] sticky top-0 z-10"
        role="row"
      >
        <span role="columnheader" class="text-center"
          >${translateText("leaderboard_modal.rank")}</span
        >
        <span role="columnheader"
          >${translateText("leaderboard_modal.clan")}</span
        >
        <span role="columnheader" class="text-right"
          >${translateText("leaderboard_rework.clan_skill")}</span
        >
        <span role="columnheader" class="hidden sm:block text-right"
          >${translateText("leaderboard_rework.clan_players")}</span
        >
        <span role="columnheader" class="hidden sm:block text-right"
          >${translateText("leaderboard_modal.games")}</span
        >
      </div>
    `;
  }

  private renderRow(clan: ClanSkillEntry, rank: number | null): TemplateResult {
    const muted = rank === null;
    const ratio = translateText("leaderboard_rework.clan_players_value", {
      qualifying: clan.qualifying,
      members: clan.members,
    });
    return html`
      <div
        class="grid grid-cols-[2.75rem_minmax(0,1fr)_5.5rem] sm:grid-cols-[3rem_minmax(0,1fr)_8rem_7rem_6rem] items-center gap-3 px-4 sm:px-6 min-h-10 py-1.5 border-b border-white/[0.06] hover:bg-white/[0.035] transition-colors ${
          muted ? "opacity-60" : ""
        }"
        data-clan-row=${clan.tag}
        role="row"
      >
        <span role="cell" class="flex justify-center">
          ${rank === null ? html`<span class="text-white/30 font-mono">—</span>` : renderRankChip(rank)}
        </span>
        <div role="cell" class="min-w-0">
          <div class="flex items-center gap-2 min-w-0">
            <span class="pg-chip pg-chip--accent pg-mono shrink-0"
              >${clan.tag}</span
            >
            <span class="truncate text-white/85 font-semibold text-sm"
              >${clan.name}</span
            >
          </div>
          <div class="sm:hidden text-[11px] text-white/45 mt-0.5 tabular-nums">
            ${translateText("leaderboard_rework.clan_meta", {
              qualifying: clan.qualifying,
              members: clan.members,
              games: clan.totalGames.toLocaleString(),
            })}
          </div>
        </div>
        <div role="cell" class="flex flex-col items-end gap-1">
          ${
            muted
              ? html`<span class="font-mono text-white/40 text-sm">—</span>`
              : html`<span
                    class="font-mono font-semibold text-sm tabular-nums ${
                      clan.skill >= 0.5 ? "text-emerald-300" : "text-amber-300"
                    }"
                    >${formatPercent(clan.skill)}</span
                  >${renderWinRateBar(clan.skill)}`
          }
        </div>
        <span
          role="cell"
          class="hidden sm:block text-right font-mono text-white/80 text-sm tabular-nums"
          >${ratio}</span
        >
        <span
          role="cell"
          class="hidden sm:block text-right font-mono text-white/60 text-sm tabular-nums"
          >${clan.totalGames.toLocaleString()}</span
        >
      </div>
    `;
  }

  private renderNeedsStats(): TemplateResult {
    return html`
      <div class="h-full flex flex-col">
        ${this.renderHeader()}
        <div class="p-4 sm:px-6" data-clan-needs-stats>
          ${
            // Real stats, just no clan with enough qualifying members yet.
            this.result
              ? emptyState(
                  "leaderboard_rework.clan_none_ranked_title",
                  translateText("leaderboard_rework.clan_none_ranked", {
                    games: CLAN_SKILL_MIN_GAMES,
                    players: CLAN_SKILL_MIN_PLAYERS,
                  }),
                )
              : emptyState(
                  "leaderboard_rework.clan_needs_stats_title",
                  translateText("leaderboard_rework.clan_needs_stats"),
                )
          }
        </div>
      </div>
    `;
  }

  render() {
    if (this.isLoading && !this.result) {
      return html`
        <div class="flex items-center p-6 h-full">
          <div
            class="w-4 h-4 border-2 border-white/15 border-t-[var(--pg-accent)] rounded-full animate-spin"
          ></div>
        </div>
      `;
    }
    const result = this.result;
    if (!result || result.ranked.length === 0) return this.renderNeedsStats();

    const top = result.ranked.slice(0, 3);
    const rest = result.ranked.slice(3);

    return html`
      <div
        class="h-full overflow-y-auto overflow-x-hidden scrollbar-thin scrollbar-thumb-white/20"
        data-lb-scroll
      >
        ${this.renderHeader()}
        ${top.length === 3 ? renderPodium(top.map((c) => this.podiumEntry(c))) : nothing}
        <div
          class="mt-4"
          role="table"
          aria-label=${translateText("leaderboard_modal.clan")}
        >
          ${this.renderColumnHeads()}
          ${(top.length === 3 ? rest : result.ranked).map((c) =>
            this.renderRow(c, c.rank),
          )}
        </div>
        ${
          result.unranked.length > 0
            ? html`
                <div class="px-4 sm:px-6 pt-6 pb-2">
                  <div class="pg-section-title">
                    ${translateText("leaderboard_rework.clan_unranked_title")}
                  </div>
                  <div class="text-white/35 text-xs">
                    ${translateText("leaderboard_rework.clan_unranked_hint", {
                      games: CLAN_SKILL_MIN_GAMES,
                      players: CLAN_SKILL_MIN_PLAYERS,
                    })}
                  </div>
                </div>
                <div
                  role="table"
                  aria-label=${translateText("leaderboard_rework.clan_unranked_title")}
                >
                  ${result.unranked.map((c) => this.renderRow(c, null))}
                </div>
              `
            : nothing
        }
        <div class="h-6"></div>
      </div>
    `;
  }
}
