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
        class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 pt-4"
      >
        <div class="min-w-0">
          <h3
            class="text-white font-extrabold uppercase tracking-widest text-sm sm:text-base flex items-center gap-2"
          >
            <svg
              viewBox="0 0 24 24"
              width="18"
              height="18"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              class="text-amber-300"
              aria-hidden="true"
            >
              <path
                d="M12 3l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.4 6.8 19.1l1-5.8L3.5 9.2l5.9-.9L12 3z"
              />
            </svg>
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
        class="grid grid-cols-[2.75rem_minmax(0,1fr)_5.5rem] sm:grid-cols-[3rem_minmax(0,1fr)_8rem_7rem_6rem] items-center gap-3 px-4 py-2 text-white/40 text-[10px] font-bold uppercase tracking-wider border-b border-white/5 bg-[#1e2433]/80 sticky top-0 z-10 backdrop-blur"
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
        class="grid grid-cols-[2.75rem_minmax(0,1fr)_5.5rem] sm:grid-cols-[3rem_minmax(0,1fr)_8rem_7rem_6rem] items-center gap-3 px-4 py-2.5 border-b border-white/5 hover:bg-white/[0.05] transition-colors ${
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
            <span
              class="shrink-0 px-2 py-0.5 rounded bg-cyan-400/10 border border-cyan-300/25 text-cyan-200 font-bold text-xs"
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
                    class="font-mono font-bold text-sm ${
                      clan.skill >= 0.5 ? "text-green-400" : "text-amber-300"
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
        <div
          class="flex-1 flex flex-col items-center justify-center p-12 text-center"
          data-clan-needs-stats
        >
          <div class="bg-white/5 p-5 rounded-full mb-5 border border-white/10">
            <svg
              viewBox="0 0 24 24"
              class="h-12 w-12 text-white/30"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
            </svg>
          </div>
          ${
            // Real stats, just no clan with enough qualifying members yet.
            this.result
              ? html`<h3 class="text-lg font-bold text-white/70 mb-2">
                    ${translateText("leaderboard_rework.clan_none_ranked_title")}
                  </h3>
                  <p class="text-white/40 text-sm max-w-sm">
                    ${translateText("leaderboard_rework.clan_none_ranked", {
                      games: CLAN_SKILL_MIN_GAMES,
                      players: CLAN_SKILL_MIN_PLAYERS,
                    })}
                  </p>`
              : html`<h3 class="text-lg font-bold text-white/70 mb-2">
                    ${translateText("leaderboard_rework.clan_needs_stats_title")}
                  </h3>
                  <p class="text-white/40 text-sm max-w-sm">
                    ${translateText("leaderboard_rework.clan_needs_stats")}
                  </p>`
          }
        </div>
      </div>
    `;
  }

  render() {
    if (this.isLoading && !this.result) {
      return html`
        <div class="flex items-center justify-center p-12 h-full">
          <div
            class="w-10 h-10 border-4 border-cyan-400/30 border-t-cyan-300 rounded-full animate-spin"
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
        class="h-full overflow-y-auto overflow-x-hidden scrollbar-thin scrollbar-thumb-white/20 border-x border-t border-white/5 bg-black/20"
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
                <div class="px-4 pt-5 pb-2">
                  <div
                    class="text-white/50 text-[11px] font-bold uppercase tracking-wider"
                  >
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
