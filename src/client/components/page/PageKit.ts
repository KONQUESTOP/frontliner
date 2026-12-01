// Building blocks of the page design system (styles/pages/pages.css): plain
// Lit template helpers, no custom elements and no game-client imports, so
// any page (and the homepage chunk) can use them.
import { html, nothing, type TemplateResult } from "lit";
import { translateText } from "../../Utils";
import { topoArt } from "./TopoArt";

type Content = string | TemplateResult | typeof nothing;

export interface PageHeadProps {
  /** Small accent line above the title (a section, a season...). */
  eyebrow?: Content;
  title?: Content;
  /** Replaces the plain title when it needs markup of its own. */
  titleContent?: TemplateResult;
  /** Dim line under the title: counts, dates, "updated" notes. */
  meta?: Content;
  /** Buttons, balances, filters on the right. */
  actions?: Content;
  /** Leaves the page: shown as the close button at the end of the header. */
  onBack?: (event: MouseEvent) => void;
  backLabel?: string;
  /**
   * A sub-view (a clan's settings, a lobby's details): the back button is an
   * arrow before the title, one level up, instead of the close button.
   */
  up?: boolean;
}

const closeIcon = html`<svg
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="1.8"
  stroke-linecap="round"
  aria-hidden="true"
>
  <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />
</svg>`;

const backIcon = html`<svg
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="1.8"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
>
  <path d="M19.5 12h-15M10 6l-6 6 6 6" />
</svg>`;

/**
 * The page header: eyebrow, title and a dim meta line on the left; actions
 * and the close button on the right; the page's contour art behind it.
 */
export function pageHead({
  eyebrow,
  title,
  titleContent,
  meta,
  actions,
  onBack,
  backLabel,
  up = false,
}: PageHeadProps): TemplateResult {
  const label = backLabel ?? translateText(up ? "pages.back" : "pages.close");
  const back = onBack
    ? html`<button
        type="button"
        class="pg-icon-btn"
        aria-label=${label}
        title=${label}
        data-page-back
        @click=${onBack}
      >
        ${up ? backIcon : closeIcon}
      </button>`
    : nothing;
  return html`<header class="pg-head ${up ? "pg-head--up" : ""}">
    ${topoArt()} ${up ? back : nothing}
    <div class="pg-head__main">
      ${eyebrow ? html`<div class="pg-eyebrow">${eyebrow}</div>` : nothing}
      ${titleContent ?? html`<h1 class="pg-title">${title ?? nothing}</h1>`}
      ${meta ? html`<div class="pg-meta">${meta}</div>` : nothing}
    </div>
    ${actions ? html`<div class="pg-head__actions">${actions}</div>` : nothing}
    ${up ? nothing : back}
  </header>`;
}

export interface PageTab {
  key: string;
  label: string | TemplateResult;
  /** A small number after the label (members, requests...). */
  count?: number | string;
}

/** Left-aligned pill tabs; the row scrolls sideways on phones. */
export function pageTabs(
  tabs: readonly PageTab[],
  active: string,
  onSelect: (key: string) => void,
): TemplateResult {
  return html`<div class="pg-tabs" role="tablist">
    ${tabs.map(
      (t) =>
        html`<button
          type="button"
          role="tab"
          class="pg-tab"
          data-key=${t.key}
          aria-selected=${t.key === active}
          @click=${() => onSelect(t.key)}
        >
          ${t.label}${
            t.count !== undefined && t.count !== ""
              ? html`<span class="pg-tab__count">${t.count}</span>`
              : nothing
          }
        </button>`,
    )}
  </div>`;
}

export interface PageStat {
  label: string | TemplateResult;
  value: string | number | TemplateResult;
  accent?: boolean;
}

/** A row of label-over-number cells, each a small rounded panel. */
export function statStrip(items: readonly PageStat[]): TemplateResult {
  return html`<div class="pg-stats">
    ${items.map(
      (s) =>
        html`<div class="pg-stat ${s.accent ? "pg-stat--accent" : ""}">
          <span class="pg-stat__label">${s.label}</span>
          <span class="pg-stat__value">${s.value}</span>
        </div>`,
    )}
  </div>`;
}

/**
 * A quiet, left-aligned empty state. `key` is a translation key (default
 * "pages.empty"); `detail` an optional second line.
 */
export function emptyState(
  key = "pages.empty",
  detail?: string | TemplateResult,
  action?: TemplateResult,
): TemplateResult {
  return html`<div class="pg-empty">
    <span class="pg-empty__title">${translateText(key)}</span>
    ${detail ? html`<span>${detail}</span>` : nothing} ${action ?? nothing}
  </div>`;
}
