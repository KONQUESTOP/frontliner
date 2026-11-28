import { html, nothing, TemplateResult } from "lit";
import { translateText } from "../Utils";
import { ensureLeaderboardStyles } from "./LeaderboardStyles";

/** One top-3 entry on a leaderboard podium. */
export interface PodiumEntry {
  place: 1 | 2 | 3;
  key: string;
  /** Player name or clan tag. */
  title: string;
  /** A second line under the title (clan name, ...). */
  subtitle?: string;
  /** The board's key number, already formatted (rating, median win rate). */
  stat: string;
  statLabel: string;
  /** Shown as "{winRate} · {games} games" with a bar. */
  winRate: number;
  games: number;
  /** Replaces the default "win rate · games" line. */
  meta?: string;
  onClick?: () => void;
}

const PLACE_CLASS: Record<1 | 2 | 3, string> = {
  1: "lbp-gold",
  2: "lbp-silver",
  3: "lbp-bronze",
};

export const crownIcon = html`<svg
  class="lbp-crown"
  viewBox="0 0 48 32"
  fill="currentColor"
  aria-hidden="true"
>
  <path
    d="M4 10l9 8 11-14 11 14 9-8-4 18H8L4 10z"
    stroke="#fff3b0"
    stroke-width="1.2"
    stroke-linejoin="round"
  />
  <circle cx="4" cy="9" r="2.6" />
  <circle cx="24" cy="3.5" r="2.8" />
  <circle cx="44" cy="9" r="2.6" />
  <rect x="8" y="27" width="32" height="3.5" rx="1.2" />
</svg>`;

export function formatPercent(rate: number, digits = 1): string {
  return `${(rate * 100).toFixed(digits)}%`;
}

function renderCard(entry: PodiumEntry): TemplateResult {
  const meta =
    entry.meta ??
    translateText("leaderboard_rework.win_rate_games", {
      rate: formatPercent(entry.winRate),
      games: entry.games.toLocaleString(),
    });
  const clickable = entry.onClick !== undefined;
  return html`
    <div class="lbp-slot" data-place=${entry.place}>
      ${entry.place === 1 ? crownIcon : nothing}
      <div
        class="lbp-card ${PLACE_CLASS[entry.place]}"
        data-clickable=${clickable ? "true" : "false"}
        role=${clickable ? "button" : nothing}
        tabindex=${clickable ? "0" : nothing}
        title=${entry.title}
        @click=${() => entry.onClick?.()}
        @keydown=${(e: KeyboardEvent) => {
          if (clickable && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            entry.onClick?.();
          }
        }}
      >
        <div class="lbp-medal">${entry.place}</div>
        <div class="lbp-name">${entry.title}</div>
        ${
          entry.subtitle
            ? html`<div class="lbp-sub">${entry.subtitle}</div>`
            : nothing
        }
        <div class="lbp-stat">${entry.stat}</div>
        <div class="lbp-stat-label">${entry.statLabel}</div>
        <div class="lbp-meta">${meta}</div>
        <div class="lbp-meta-bar">
          <span style="width: ${Math.round(entry.winRate * 100)}%"></span>
        </div>
      </div>
      <div class="lbp-base" aria-hidden="true">${entry.place}</div>
    </div>
  `;
}

/**
 * The top three as a podium: 2nd on the left, 1st raised in the centre, 3rd
 * on the right (DOM order stays 1-2-3 for screen readers).
 */
export function renderPodium(entries: readonly PodiumEntry[]): TemplateResult {
  ensureLeaderboardStyles();
  return html`
    <ol
      class="lbp-podium list-none m-0"
      aria-label=${translateText("leaderboard_rework.podium")}
    >
      ${entries.slice(0, 3).map((e) => html`<li class="contents">${renderCard(e)}</li>`)}
    </ol>
  `;
}

/** A small win-rate bar for ranked rows. */
export function renderWinRateBar(rate: number): TemplateResult {
  const pct = Math.max(0, Math.min(1, rate)) * 100;
  const color =
    rate >= 0.6
      ? "linear-gradient(90deg,#22c55e,#86efac)"
      : rate >= 0.5
        ? "linear-gradient(90deg,#16a34a,#4ade80)"
        : rate >= 0.4
          ? "linear-gradient(90deg,#ca8a04,#facc15)"
          : "linear-gradient(90deg,#b91c1c,#f87171)";
  return html`<div class="lbr-bar" aria-hidden="true">
    <span style="width: ${pct}%; background: ${color}"></span>
  </div>`;
}

/** The plain rank chip for rows below the podium. */
export function renderRankChip(rank: number): TemplateResult {
  ensureLeaderboardStyles();
  return html`<span class="lbr-rank">${rank}</span>`;
}

/** "Sample data · test mode" marker for dev-only sample boards. */
export function renderSamplePill(): TemplateResult {
  ensureLeaderboardStyles();
  return html`<span class="lb-pill" data-sample-pill>
    <svg
      viewBox="0 0 24 24"
      width="12"
      height="12"
      fill="none"
      stroke="currentColor"
      stroke-width="2.2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path
        d="M9 3h6M10 3v6L4.5 19a1.5 1.5 0 001.3 2h12.4a1.5 1.5 0 001.3-2L14 9V3"
      />
      <path d="M7.5 15h9" />
    </svg>
    ${translateText("leaderboard_rework.sample_pill")}
  </span>`;
}
