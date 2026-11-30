import { catalogSkin } from "@openfront/shared/FrontlinerCatalog";
import { css, html, nothing, svg, type TemplateResult } from "lit";
import { lockedFilter } from "./Rarity";
import { DEFAULT_PLAYER_COLOR, skinBorderColor } from "./SkinFill";

// The one skin preview for every menu: the Battle Pass (collection, preview,
// pass and ranked tracks, crate reel and result), the Store and the
// Inventory. Every screen calls this, so a skin looks the same everywhere,
// and it looks as it does in game: the fill is <skin-fill> (SkinFill.ts),
// which runs the game's territory shader over the skin's texture for the
// player colour, over the game's land colour. The border is the one the
// local player gets in game: the theme's light focused border, or for the
// legendary (Molten Core) the molten orange line with the lava glow inside it.
// Locked cards dim commons and rares, but the epic and legendary keep their
// colour: they are what players chase.

/** The player colour under a swatch when the viewer's own is unknown. */
export const SWATCH_BASE_COLOR = DEFAULT_PLAYER_COLOR;

export interface SkinSwatchOptions {
  /** Dimmed (commons and rares) with a small padlock in the corner. */
  locked?: boolean;
  /**
   * The texture's displayed size in CSS px (the texture covers 256 map
   * tiles). 512 = 2 px per tile, the game zoomed out; 1024 = 4 px per tile;
   * the game opens at about 8 px per tile right after spawning.
   */
  scale?: number;
  /** The player colour under the pattern. */
  base?: string;
  /** Border width in px (the territory border); 0 for none. */
  border?: number;
}

const PADLOCK = svg`<svg viewBox="0 0 16 16" width="100%" height="100%" aria-hidden="true">
  <path d="M4.5 7V5.2a3.5 3.5 0 0 1 7 0V7" fill="none" stroke="#e8edf5" stroke-width="1.8" stroke-linecap="round"/>
  <rect x="3" y="7" width="10" height="7.5" rx="1.6" fill="#e8edf5"/>
  <rect x="7.25" y="9.4" width="1.5" height="2.8" rx=".75" fill="#1c2230"/>
</svg>`;

/**
 * Keyframes for the showcase tiers. Light DOM pages (the Store, the
 * Inventory) get them from <head>; components with a shadow root (the Battle
 * Pass, the crate opening, the ranked track) add them to their static styles.
 */
export const skinSwatchStyles = css`
  @keyframes skin-swatch-molten {
    0%,
    100% {
      opacity: 0.35;
    }
    50% {
      opacity: 0.95;
    }
  }
  @keyframes skin-swatch-sheen {
    0% {
      background-position: 160% 0;
    }
    55%,
    100% {
      background-position: -60% 0;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .skin-swatch-glow,
    .skin-swatch-sheen {
      animation: none !important;
    }
  }
`;

const HEAD_STYLE_ID = "skin-swatch-styles";
if (
  typeof document !== "undefined" &&
  !document.getElementById(HEAD_STYLE_ID)
) {
  const style = document.createElement("style");
  style.id = HEAD_STYLE_ID;
  style.textContent = skinSwatchStyles.cssText;
  document.head.appendChild(style);
}

/**
 * The swatch, filling its (sized, positioned-or-not) parent. The parent keeps
 * its own border radius / overflow; the swatch only adds the inner border.
 */
export function skinSwatch(
  id: string,
  opts: SkinSwatchOptions = {},
): TemplateResult {
  const rarity = catalogSkin(id)?.rarity ?? "common";
  const scale = opts.scale ?? 512;
  const player = opts.base ?? SWATCH_BASE_COLOR;
  const bw = opts.border ?? 3;
  const legendary = rarity === "legendary";
  // The local player's border in game; the legendary's molten line gets the
  // lava glow inside it (the renderer's legendary glow pass).
  const line = skinBorderColor(id);
  const ring =
    bw === 0
      ? "none"
      : legendary
        ? `inset 0 0 0 ${bw}px ${line}, inset 0 0 ${bw * 4}px rgb(255 82 10 / 0.6)`
        : `inset 0 0 0 ${bw}px ${line}`;
  const layers = [
    "position:absolute",
    "inset:0",
    opts.locked ? `filter:${lockedFilter(rarity)}` : "",
  ].join(";");
  return html`<span
    class="skin-swatch ${rarity} ${opts.locked ? "locked" : ""}"
    data-skin=${id}
    style="position:relative;display:block;width:100%;height:100%;overflow:hidden;border-radius:inherit"
    ><span class="skin-swatch-layers" style=${layers}
      ><skin-fill
        class="skin-swatch-fill"
        style="position:absolute;inset:0;display:block"
        .skin=${id}
        .base=${player}
        .scale=${scale}
      ></skin-fill></span
    ><span
      style="position:absolute;inset:0;border-radius:inherit;box-shadow:${ring};pointer-events:none"
    ></span
    >${
      opts.locked
        ? html`<span
            class="skin-swatch-lock"
            style="position:absolute;top:5px;right:5px;width:18px;height:18px;padding:3px;box-sizing:border-box;border-radius:999px;background:rgb(10 14 24 / 0.78);line-height:0"
            >${PADLOCK}</span
          >`
        : nothing
    }</span
  >`;
}
