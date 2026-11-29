import {
  html,
  LitElement,
  nothing,
  PropertyValues,
  svg,
  SVGTemplateResult,
  TemplateResult,
} from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { levelFraction } from "../Progression";
import { prefersReducedMotion } from "../utilities/ReducedMotion";
import { translateText } from "../Utils";
import { verifiedBadge } from "../Verification";
import "./ffaRating/FfaRatingSummary";
import {
  clanTemplate,
  levelLineTemplate,
  nameTemplate,
  xpBarTemplate,
} from "./card/ProfileIdentity";
import type { FfaRatingSummaryData } from "./ffaRating/FfaRatingSummary";
import { levelBadgeAccent } from "./LevelBadge";
import { formatXp, xpProgressText } from "./XpBar";

// The level side of a player, at a glance: their badge, name and clan, the
// level line and the XP bar. The same look a shared profile link unfurls with
// (the API renders that one as an image), so a player recognises it.
//
// `full` heads a Stats tab (yours and public profiles): a big badge, and the
// lifetime XP. Games and wins are left to the stats right under it, so
// nothing shows twice. `compact` is one row, for the account page.
//
// The full card opens with a flourish, once per opening of the page it's on
// (`openKey`; not again on a tab switch): the badge settles in, the XP bar
// fills, a sheen crosses the card and a pulse of light runs out from behind
// the badge through the card's own hex pattern.

export interface ProfileCardProgress {
  prestige: number;
  level: number;
  legend: boolean;
  lifetimeXp: number;
  // Missing when the source doesn't say (an older public endpoint): the XP
  // bar is left out then.
  xpInLevel?: number;
  xpForNext?: number;
}

// The pulse's band, as wide as its brightest part reaches past the ring.
const BLUE_BAND = 90;
// The pulse's final animation: when it ends, the layer goes.
const BLUE_PULSE_END = "profile-card-pulse-fade";

// Each card names its own hex pattern: a shared id would resolve to the
// first card in the document, which may sit in a hidden page (Chrome draws no
// pattern from a display:none subtree).
let nextPatternId = 0;

// The openings that already played their flourish, by openKey, most recent
// last. A page names each opening anew, so only its latest key can come up
// again: a few are kept (a page can open over another), not every one ever.
export const PLAYED_OPEN_KEYS_KEPT = 8;
const playedOpenKeys: string[] = [];

function isEmbedded(): boolean {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

// Whether the opening flourish may play at all: never under reduced motion,
// on a hidden page, or inside another site's frame (CrazyGames and the like).
function flourishAllowed(): boolean {
  return (
    !prefersReducedMotion() &&
    document.visibilityState !== "hidden" &&
    !isEmbedded()
  );
}

interface Pulse {
  // Where it starts (the badge's middle), in the card's own pixels, and how
  // far it runs (to the farthest corner, and its band past it).
  cx: number;
  cy: number;
  reach: number;
}

@customElement("profile-card")
export class ProfileCard extends LitElement {
  private readonly patternId = `profile-card-hex-${nextPatternId++}`;
  @property({ type: String }) variant: "full" | "compact" = "full";
  @property({ type: String }) username = "";
  // A ✓ after the name for a verified account.
  @property({ type: Boolean }) verified = false;
  @property({ attribute: false }) clanTag: string | null = null;
  // Null when progression is off: nothing renders.
  @property({ attribute: false }) progress: ProfileCardProgress | null = null;
  // The progress counts XP from games still waiting to be scored: the card
  // says it's provisional.
  @property({ type: Boolean }) provisional = false;
  // The player's FFA rating, on the full card only. Null: nothing shows.
  @property({ attribute: false }) ffaRating: FfaRatingSummaryData | null = null;
  // Names one opening of the page the card is on: the flourish plays once per
  // key, however often the card is rendered again (a tab switch builds a new
  // one). Without a key it plays once per card.
  @property({ attribute: false }) openKey: string | undefined = undefined;

  @state() private intro = false;
  @state() private pulse: Pulse | null = null;
  private introDecided = false;
  private pulseMeasured = false;

  createRenderRoot() {
    return this;
  }

  connectedCallback(): void {
    super.connectedCallback();
    ensureProfileCardStyles();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.stopPulse();
  }

  private get compact(): boolean {
    return this.variant === "compact";
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    super.willUpdate(changed);
    // Decided before the first paint with a progress, so the badge never
    // shows once and then jumps into its entrance.
    if (this.introDecided || this.compact || this.progress === null) return;
    this.introDecided = true;
    const key = this.openKey;
    if (key !== undefined) {
      if (playedOpenKeys.includes(key)) return;
      playedOpenKeys.push(key);
      if (playedOpenKeys.length > PLAYED_OPEN_KEYS_KEPT) playedOpenKeys.shift();
    }
    this.intro = flourishAllowed();
  }

  protected updated(changed: PropertyValues<this>): void {
    super.updated(changed);
    if (!this.intro || this.pulseMeasured) return;
    this.pulseMeasured = true;
    void this.startPulse();
  }

  // Measures where the pulse starts (the badge's middle) and how far it runs,
  // once the badge has drawn itself at its size, then starts it.
  private async startPulse(): Promise<void> {
    const card = this.querySelector<HTMLElement>('[data-profile-card="full"]');
    if (card === null) return;
    const badgeEl = card.querySelector<LitElement>("level-badge");
    await badgeEl?.updateComplete;
    if (!this.isConnected || !this.intro) return;
    const box = card.getBoundingClientRect();
    // Not laid out (a hidden page): no pulse.
    if (box.width === 0 || box.height === 0) return;
    // In the card's own pixels: the modal around it may still be scaling in.
    const scale = card.offsetWidth > 0 ? card.offsetWidth / box.width : 1;
    const width = box.width * scale;
    const height = box.height * scale;
    const badge = badgeEl?.getBoundingClientRect();
    const origin = badge && badge.width > 0 ? badge : box;
    const cx = (origin.left + origin.width / 2 - box.left) * scale;
    const cy = (origin.top + origin.height / 2 - box.top) * scale;
    const far = Math.max(
      Math.hypot(cx, cy),
      Math.hypot(width - cx, cy),
      Math.hypot(cx, height - cy),
      Math.hypot(width - cx, height - cy),
    );
    this.pulse = {
      cx: Math.round(cx),
      cy: Math.round(cy),
      reach: Math.round(far + BLUE_BAND),
    };
    document.addEventListener("visibilitychange", this.onVisibilityChange);
  }

  // A hidden page drops the pulse: it would only play on, unseen.
  private onVisibilityChange = (): void => {
    if (document.visibilityState === "hidden") this.stopPulse();
  };

  private stopPulse(): void {
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    this.pulse = null;
  }

  // The layer's last animation ending (the names are its own).
  private onPulseEnd = (e: AnimationEvent): void => {
    if (e.animationName === BLUE_PULSE_END) this.stopPulse();
  };

  // "LEVEL 47".
  private renderLevelLine(progress: ProfileCardProgress): TemplateResult {
    return levelLineTemplate(progress, this.compact);
  }

  // "Provisional — confirmed when the game ends", under the level line.
  private renderProvisional(): TemplateResult | typeof nothing {
    if (!this.provisional) return nothing;
    return html`<div
      data-profile-provisional
      class="mt-0.5 text-xs font-semibold text-amber-200/80"
    >
      ${translateText("progression.provisional_label")}
    </div>`;
  }

  private renderBar(fill: number): TemplateResult {
    return xpBarTemplate(fill, this.compact);
  }

  // The XP bar, with the lifetime XP on the left under it (full only) and
  // the progress through the level on the right.
  private renderXp(progress: ProfileCardProgress): TemplateResult {
    const { xpInLevel, xpForNext } = progress;
    const hasBar = xpInLevel !== undefined && xpForNext !== undefined;
    const fill = progress.legend
      ? 1
      : levelFraction(xpInLevel ?? 0, xpForNext ?? 0);
    const lifetime = this.compact
      ? nothing
      : html`<div data-profile-lifetime class="truncate">
          <span
            class="text-[10px] font-bold uppercase tracking-wider text-blue-200/55"
            >${translateText("profile_card.lifetime_xp")}</span
          >
          <span class="ml-1 font-black tabular-nums text-yellow-300"
            >${formatXp(progress.lifetimeXp)}</span
          >
        </div>`;
    return html`<div class=${this.compact ? "mt-1.5" : "mt-3"}>
      ${hasBar ? this.renderBar(fill) : nothing}
      <div
        class="mt-1 flex items-baseline justify-between gap-3 text-xs ${
          this.compact ? "justify-end" : ""
        }"
      >
        ${lifetime}
        ${
          hasBar
            ? html`<div
                data-profile-xp
                class="shrink-0 font-semibold tabular-nums text-white/55"
              >
                ${xpProgressText(xpInLevel, progress.legend ? 0 : xpForNext)}
              </div>`
            : nothing
        }
      </div>
    </div>`;
  }

  // The compact card's progress: the XP figure over the bar, as one block of
  // a fixed width, so the bar doesn't stretch across the whole card.
  private renderCompactXp(
    progress: ProfileCardProgress,
  ): TemplateResult | typeof nothing {
    const { xpInLevel, xpForNext } = progress;
    if (xpInLevel === undefined || xpForNext === undefined) return nothing;
    const fill = progress.legend ? 1 : levelFraction(xpInLevel, xpForNext);
    return html`<div class="w-full shrink-0 sm:w-64">
      <div
        data-profile-xp
        class="mb-1.5 text-right text-xs font-semibold tabular-nums text-white/60"
      >
        ${xpProgressText(xpInLevel, progress.legend ? 0 : xpForNext)}
      </div>
      ${this.renderBar(fill)}
    </div>`;
  }

  // The hex pattern behind the card.
  // `pulse` draws the brighter copy the opening pulse lights up.
  private renderPattern(
    id: string,
    paths: SVGTemplateResult,
    extra: { className: string; style?: string },
  ): TemplateResult {
    return html`<svg
      aria-hidden="true"
      class="pointer-events-none absolute inset-0 h-full w-full ${extra.className}"
      style=${extra.style ?? nothing}
    >
      <defs>
        <pattern
          id=${id}
          width="60"
          height="103.92"
          patternUnits="userSpaceOnUse"
        >
          ${paths}
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill="url(#${id})"></rect>
    </svg>`;
  }

  private hexPath(
    stroke: string,
    opacity: number,
    width: number,
  ): SVGTemplateResult {
    // svg``, not html``: a fragment on its own is parsed as HTML, which
    // would make an HTML element named "path" that draws nothing.
    return svg`<path
      d="M30 0 L60 17.32 L60 51.96 L30 69.28 L0 51.96 L0 17.32 Z M30 69.28 L30 103.92"
      fill="none"
      stroke=${stroke}
      stroke-opacity=${opacity}
      stroke-width=${width}
    ></path>`;
  }

  private renderBackground(): TemplateResult {
    return this.renderPattern(
      this.patternId,
      this.hexPath("#2dd4bf", 0.07, 1.5),
      { className: "" },
    );
  }

  // The opening pulse: a second, brighter copy of the card's hex pattern,
  // seen only through a ring-shaped mask that grows out from behind the
  // badge. Drawn once; only the mask's radius (a registered custom property)
  // animates. It rings twice and goes.
  private renderPulse(pulse: Pulse): TemplateResult {
    const paths = this.hexPath("#7dd3fc", 0.75, 2);
    const svgTemplate = this.renderPattern(`${this.patternId}-pulse`, paths, {
      className: "profile-card-pulse profile-card-pulse-blue",
      style: `--cx: ${pulse.cx}px; --cy: ${pulse.cy}px; --reach: ${pulse.reach}px`,
    });
    return html`<div
      data-profile-pulse="blue"
      class="pointer-events-none absolute inset-0"
      @animationend=${this.onPulseEnd}
    >
      ${svgTemplate}
    </div>`;
  }

  private renderBadge(
    progress: ProfileCardProgress,
    accent: string,
  ): TemplateResult {
    return html`<div class="relative grid shrink-0 place-items-center">
      <div
        aria-hidden="true"
        class="absolute rounded-full ${this.compact ? "-inset-4" : "-inset-8"}"
        style="background: radial-gradient(circle, ${accent}55 0%, transparent 70%)"
      ></div>
      <level-badge
        class="relative"
        .level=${progress.level}
        .prestige=${progress.prestige}
        .legend=${progress.legend}
        .size=${this.compact ? 64 : 120}
      ></level-badge>
    </div>`;
  }

  render() {
    const progress = this.progress;
    if (progress === null) return nothing;
    const accent = levelBadgeAccent(progress.prestige, progress.legend);
    const clan = clanTemplate(this.clanTag, this.compact);
    const plainName = nameTemplate(
      this.username,
      this.compact ? "text-2xl" : "block text-3xl sm:text-4xl",
    );
    // A verified account gets a ✓ after the name, on the name's line.
    const name = !this.verified
      ? plainName
      : this.compact
        ? html`${plainName} ${verifiedBadge()}`
        : html`<div
            class="flex min-w-0 items-center justify-center gap-2 sm:justify-start"
          >
            ${nameTemplate(this.username, "text-3xl sm:text-4xl")}
            ${verifiedBadge()}
          </div>`;

    if (this.compact) {
      // One row: the badge and who you are on the left, the level's progress
      // in a block of its own on the right (under them on a phone).
      return html`<section
        data-profile-card="compact"
        class="relative overflow-hidden rounded-xl border border-white/10 bg-gradient-to-br from-[#0b1424] to-[#132644] px-5 py-4 text-white"
      >
        ${this.renderBackground()}
        <div
          class="relative flex flex-col gap-4 sm:flex-row sm:items-center sm:gap-6"
        >
          <div class="flex min-w-0 flex-1 items-center gap-4">
            ${this.renderBadge(progress, accent)}
            <div class="min-w-0">
              <div class="flex min-w-0 items-baseline gap-2">
                ${clan} ${name}
              </div>
              <div class="mt-0.5">${this.renderLevelLine(progress)}</div>
              ${this.renderProvisional()}
            </div>
          </div>
          ${this.renderCompactXp(progress)}
        </div>
      </section>`;
    }

    return html`<section
      data-profile-card="full"
      class="relative overflow-hidden rounded-xl border border-white/10 bg-gradient-to-br from-[#0b1424] to-[#132644] p-5 text-white sm:p-6 ${
        this.intro ? "profile-card-intro" : ""
      }"
    >
      ${this.renderBackground()}
      ${this.pulse === null ? nothing : this.renderPulse(this.pulse)}
      <div
        class="relative flex flex-col items-center gap-5 sm:flex-row sm:gap-7"
      >
        ${this.renderBadge(progress, accent)}
        <div class="w-full min-w-0 flex-1 text-center sm:text-left">
          ${clan} ${name} ${this.renderLevelLine(progress)}
          ${this.renderProvisional()} ${this.renderXp(progress)}
          ${
            this.ffaRating === null
              ? nothing
              : html`<ffa-rating-summary
                  class="mt-4 block"
                  .rating=${this.ffaRating}
                ></ffa-rating-summary>`
          }
        </div>
      </div>
    </section>`;
  }
}

const STYLE_ID = "profile-card-styles";

// Once per document, in <head>: the pulses' radii are registered custom
// properties, which only a document stylesheet can declare.
function ensureProfileCardStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = PROFILE_CARD_CSS;
  document.head.appendChild(style);
}

const blueMask = `radial-gradient(circle at var(--cx) var(--cy),
    transparent calc(var(--pc-wave1) - var(--band)),
    rgba(0, 0, 0, 0.35) calc(var(--pc-wave1) - var(--band) * 0.55),
    #000 calc(var(--pc-wave1) - var(--band) * 0.1),
    transparent calc(var(--pc-wave1) + var(--band) * 0.2)),
  radial-gradient(circle at var(--cx) var(--cy),
    transparent calc(var(--pc-wave2) - var(--band) * 0.8),
    rgba(0, 0, 0, 0.45) calc(var(--pc-wave2) - var(--band) * 0.15),
    transparent calc(var(--pc-wave2) + var(--band) * 0.15))`;

const PROFILE_CARD_CSS = /* css */ `
@property --pc-wave1 { syntax: "<length>"; inherits: false; initial-value: 0px; }
@property --pc-wave2 { syntax: "<length>"; inherits: false; initial-value: 0px; }

/* Opening: the badge settles in, the XP bar fills, one sheen crosses. */
.profile-card-intro level-badge {
  animation: profile-card-badge-in 520ms cubic-bezier(0.2, 0.9, 0.3, 1.25) 100ms both;
}
@keyframes profile-card-badge-in {
  from { opacity: 0; transform: scale(0.7); }
}
.profile-card-intro [data-xp-bar-fill] {
  transform-origin: left center;
  animation: profile-card-bar-in 900ms cubic-bezier(0.2, 0.8, 0.2, 1) 250ms both;
}
@keyframes profile-card-bar-in {
  from { transform: scaleX(0); }
}
.profile-card-intro::after {
  content: "";
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: linear-gradient(105deg, transparent 35%, rgba(255, 255, 255, 0.1) 47%,
    rgba(255, 255, 255, 0.18) 50%, rgba(255, 255, 255, 0.1) 53%, transparent 65%);
  transform: translateX(-100%);
  animation: profile-card-sheen 1100ms ease-out 450ms both;
}
@keyframes profile-card-sheen {
  to { transform: translateX(100%); }
}

/* The pulse layers. */
.profile-card-pulse-blue {
  --band: ${BLUE_BAND}px;
  filter: drop-shadow(0 0 4px #38bdf8);
  -webkit-mask-image: ${blueMask};
  mask-image: ${blueMask};
  animation:
    profile-card-wave1 1700ms cubic-bezier(0.3, 0.55, 0.45, 1) 150ms both,
    profile-card-wave2 1700ms cubic-bezier(0.3, 0.55, 0.45, 1) 560ms both,
    ${BLUE_PULSE_END} 2400ms linear both;
}
@keyframes profile-card-wave1 {
  from { --pc-wave1: 0px; }
  to { --pc-wave1: var(--reach); }
}
@keyframes profile-card-wave2 {
  from { --pc-wave2: 0px; }
  to { --pc-wave2: var(--reach); }
}
@keyframes ${BLUE_PULSE_END} {
  0%, 70% { opacity: 1; }
  100% { opacity: 0; }
}
@media (prefers-reduced-motion: reduce) {
  .profile-card-intro level-badge,
  .profile-card-intro [data-xp-bar-fill] {
    animation: none;
  }
  .profile-card-intro::after,
  .profile-card-pulse {
    display: none;
  }
}
`;
