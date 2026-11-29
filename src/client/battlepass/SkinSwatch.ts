import { assetUrl } from "@openfront/shared/AssetUrls";
import { catalogSkin } from "@openfront/shared/FrontlinerCatalog";
import { testSkinUrl } from "@openfront/shared/TestSkins";
import { html, nothing, svg, type TemplateResult } from "lit";

// A skin's preview everywhere in the menus (Collection, preview, pass and
// ranked tracks, crate reel and result, Inventory): the skin's real territory
// texture, tiled over a player colour, inside a territory-style border.
//
// CSS paints the texture (straight alpha) over the background colour, which
// is exactly the shader's free-for-all blend `mix(player, skin.rgb, skin.a)`
// (territory.frag.glsl), so a card shows what the territory looks like.
// Everything is inline, so it renders the same in any shadow root.

/** The demo player colour under a swatch when the viewer's own is unknown. */
export const SWATCH_BASE_COLOR = "#3d7bd1";

export interface SkinSwatchOptions {
  /** Dimmed and greyed with a small padlock in the corner. */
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
 * The swatch, filling its (sized, positioned-or-not) parent. The parent keeps
 * its own border radius / overflow; the swatch only adds the inner border.
 */
export function skinSwatch(
  id: string,
  opts: SkinSwatchOptions = {},
): TemplateResult {
  const rarity = catalogSkin(id)?.rarity ?? "common";
  const scale = opts.scale ?? 512;
  const base = opts.base ?? SWATCH_BASE_COLOR;
  const bw = opts.border ?? 3;
  const legendary = rarity === "legendary";
  const url = assetUrl(testSkinUrl(id));
  // Territory border: the player colour darkened; the legendary's gold border
  // and glow, as in game (DevTestSkins.LEGENDARY_BORDER_COLOR).
  const ring =
    bw === 0
      ? "none"
      : legendary
        ? `inset 0 0 0 ${bw}px #ffcf40, inset 0 0 ${bw * 4}px rgb(255 207 64 / 0.7)`
        : `inset 0 0 0 ${bw}px color-mix(in srgb, ${base} 62%, #000)`;
  const fill = [
    "position:absolute",
    "inset:0",
    `background-color:${base}`,
    `background-image:url('${url}')`,
    "background-repeat:repeat",
    `background-size:${scale}px ${scale}px`,
    "background-position:0 0",
    opts.locked ? "filter:grayscale(0.6) brightness(0.55)" : "",
  ].join(";");
  return html`<span
    class="skin-swatch ${rarity} ${opts.locked ? "locked" : ""}"
    data-skin=${id}
    style="position:relative;display:block;width:100%;height:100%;overflow:hidden;border-radius:inherit"
    ><span class="skin-swatch-fill" style=${fill}></span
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
