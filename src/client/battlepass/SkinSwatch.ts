import { assetUrl } from "@openfront/shared/AssetUrls";
import { catalogSkin } from "@openfront/shared/FrontlinerCatalog";
import { testSkinUrl } from "@openfront/shared/TestSkins";
import { css, html, nothing, svg, type TemplateResult } from "lit";
import { isLowEffects } from "../EffectsQuality";
import { lockedFilter, RARITY_PALETTE } from "./Rarity";

// The one skin preview for every menu: the Battle Pass (collection, preview,
// pass and ranked tracks, crate reel and result), the Store and the
// Inventory. Every screen calls this, so a skin looks the same everywhere.
//
// It is the skin's real territory texture, tiled over a player colour inside
// a territory-style border. CSS paints the texture (straight alpha) over the
// background colour, which is the shader's free-for-all blend
// `mix(player, skin.rgb, skin.a)` (territory.frag.glsl), so a common or rare
// card shows what the territory looks like.
//
// The two showcase tiers get the treatment they get in game:
//   legendary (Molten Core)  dark basalt, only a hint of the player colour,
//                            orange-hot veins that pulse; molten border
//   epic (Sovereign Aurum)   the gold damask on deep wine, with a slow sheen
// Locked cards dim commons and rares, but the epic and legendary keep their
// colour and motion: they are what players chase.
//
// Everything but two keyframes is inline (skinSwatchStyles carries those), so
// it renders the same in any shadow root and in light DOM. Motion stops under
// prefers-reduced-motion and on low effects (EffectsQuality.ts): the veins
// then glow steadily and the epic has no sheen.

/** The demo player colour under a swatch when the viewer's own is unknown. */
export const SWATCH_BASE_COLOR = "#3d7bd1";

/** How much of the player colour shows under the legendary's basalt. */
const BASALT = "#0d0807";
const BASALT_PLAYER_PCT = 24;
/** The epic's deep wine ground. */
const WINE = "#1d0812";
const WINE_PLAYER_PCT = 18;

export interface SkinSwatchOptions {
  /** Dimmed (commons and rares) with a small padlock in the corner. */
  locked?: boolean;
  /**
   * The texture's displayed size in CSS px (the texture covers 256 map
   * tiles). 512 = 2 px per tile, close to the default game zoom; 1024 = the
   * game's 4 px per tile at 1:1.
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
  const epic = rarity === "epic";
  const still = isLowEffects();
  const url = assetUrl(testSkinUrl(id));
  const ground = legendary
    ? `color-mix(in srgb, ${player} ${BASALT_PLAYER_PCT}%, ${BASALT})`
    : epic
      ? `color-mix(in srgb, ${player} ${WINE_PLAYER_PCT}%, ${WINE})`
      : player;
  // Territory border: the player colour darkened; the legendary's molten
  // border and glow, as in game (DevTestSkins.LEGENDARY_BORDER_COLOR).
  const molten = RARITY_PALETTE.legendary.color;
  const ring =
    bw === 0
      ? "none"
      : legendary
        ? `inset 0 0 0 ${bw}px ${molten}, inset 0 0 ${bw * 5}px rgb(255 122 26 / 0.75)`
        : `inset 0 0 0 ${bw}px color-mix(in srgb, ${player} 62%, #000)`;
  const tile = [
    "position:absolute",
    "inset:0",
    `background-image:url('${url}')`,
    "background-repeat:repeat",
    `background-size:${scale}px ${scale}px`,
    "background-position:0 0",
  ];
  const fill = [...tile, `background-color:${ground}`].join(";");
  // Legendary: the same texture again, contrast-boosted so only the veins
  // survive, screened on top and pulsing: the cracks glow, the rock stays.
  const glow = [
    ...tile,
    "mix-blend-mode:screen",
    "filter:contrast(1.9) saturate(1.5) brightness(1.15) blur(1px)",
    still
      ? "opacity:0.7"
      : "animation:skin-swatch-molten 2.6s ease-in-out infinite",
  ].join(";");
  // Epic: a slow diagonal sheen across the gold.
  const sheen = [
    "position:absolute",
    "inset:0",
    "background:linear-gradient(115deg, transparent 38%, rgb(255 236 170 / 0.32) 50%, transparent 62%) 0 0 / 250% 100% no-repeat",
    "mix-blend-mode:screen",
    "animation:skin-swatch-sheen 4.2s ease-in-out infinite",
  ].join(";");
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
      ><span class="skin-swatch-fill" style=${fill}></span>${
        legendary
          ? html`<span class="skin-swatch-glow" style=${glow}></span>`
          : nothing
      }${
        epic && !still
          ? html`<span class="skin-swatch-sheen" style=${sheen}></span>`
          : nothing
      }</span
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
