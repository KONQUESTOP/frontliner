import type { SkinRarity } from "@openfront/shared/FrontlinerCatalog";
import { css, unsafeCSS } from "lit";

// The one rarity palette for every Frontliner screen: the Battle Pass
// (badges, crates, tickets, odds bars, crate opening), the Store, the
// Inventory and the skin previews (SkinSwatch). A rarity must read the same
// colour wherever a player meets it.
//
//   common     slate
//   rare       blue
//   epic       violet  (the epic skin itself is gold: the frame is violet)
//   legendary  molten orange  (the legendary skin is lava)

export interface RarityColors {
  /** The rarity's colour: borders, names, bars. */
  color: string;
  /** A light tint of it, for text on a dark fill. */
  light: string;
  /** A deep shade of it, for gradient ends and dark fills. */
  deep: string;
}

export const RARITY_PALETTE: Readonly<Record<SkinRarity, RarityColors>> = {
  common: { color: "#9aa7b8", light: "#e2e8f0", deep: "#475569" },
  rare: { color: "#3b9cff", light: "#cfe6ff", deep: "#1d5fb8" },
  epic: { color: "#b35cff", light: "#efdcff", deep: "#6a24c9" },
  legendary: { color: "#ff7a1a", light: "#ffe0bf", deep: "#b33a05" },
};

/** The rarity's colour (borders, names, bars). */
export function rarityColor(r: SkinRarity): string {
  return RARITY_PALETTE[r].color;
}

/**
 * The look of a locked item. Commons and rares are dimmed and partly
 * desaturated; epic and legendary items keep their full colour and glow
 * (only a little darker), since they are what players chase.
 */
export function lockedFilter(r: SkinRarity): string {
  return r === "epic" || r === "legendary"
    ? "brightness(0.9)"
    : "saturate(0.55) brightness(0.62)";
}

/**
 * The palette as custom properties, for components with their own shadow
 * root: --r-<rarity>, --r-<rarity>-light, --r-<rarity>-deep.
 */
export const rarityVars = unsafeCSS(
  (Object.keys(RARITY_PALETTE) as SkinRarity[])
    .map((r) => {
      const p = RARITY_PALETTE[r];
      return `--r-${r}: ${p.color}; --r-${r}-light: ${p.light}; --r-${r}-deep: ${p.deep};`;
    })
    .join(" "),
);

/** `:host { ...vars }`, to spread into a component's static styles. */
export const rarityHostVars = css`
  :host {
    ${rarityVars}
  }
`;
