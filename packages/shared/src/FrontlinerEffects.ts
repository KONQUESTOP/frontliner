// Frontliner's bomb effects (FrontlinerCosmetics.ts kind "effect"): how each
// one looks when a bomb goes off. One table for both places that draw them,
// so the Inventory preview and the game match:
//
//   - the Inventory's island preview (src/client/inventory/IslandPreview.ts)
//     drops a bomb in the effect's palette and in-game style (effectStyle,
//     effectPalette): sparkles, embers or rings;
//   - the game draws the catalog entries effectCatalogEntries() builds: one
//     nukeExplosion effect per bomb slot (atom, hydro, mirvWarhead), all named
//     after the effect id, so the one ownership flare `effect:<id>` covers
//     every bomb. The renderer also tints the fireball and its fire debris in
//     the first two colours (core, rim), and adds a coloured flash.
//
// Render-only: nothing here reaches the simulation.

import type {
  Cosmetics,
  NukeExplosionAttributes,
  NukeExplosionType,
} from "./CosmeticSchemas";

/** The bomb slots an effect fills (the nukeExplosion nukeTypes). */
export const EFFECT_SLOTS: readonly NukeExplosionType[] = [
  "atom",
  "hydro",
  "mirvWarhead",
];

/** Blast colours per effect: [core, rim]. */
export const EFFECT_BLAST_COLORS: Readonly<
  Record<string, readonly [string, string]>
> = {
  effect_spark: ["#ffd23f", "#ff9f1c"],
  effect_shockwave: ["#e8f4ff", "#7fb4ff"],
  effect_comet: ["#9be7ff", "#3b82f6"],
  effect_fallout: ["#d9ff5a", "#3fbf3a"],
  effect_nova: ["#ff9ae3", "#8a5cff"],
  effect_stellar_core: ["#ffd84d", "#ffb700"],
};

/** The plain bomb's blast colours (no effect equipped): [core, rim]. */
export const NUKE_BLAST_COLORS: readonly [string, string] = [
  "#ffd27a",
  "#ff5a1f",
];

interface EffectLook {
  /** The ring / particle style the game draws. */
  type: NukeExplosionAttributes["type"];
  /** Extra palette colours after [core, rim] (the style cycles through all). */
  extra: readonly string[];
  /** Scales the slot's ring thickness / particle size. */
  thickness: number;
  /** Scales the slot's particle count (sparkles, embers). */
  density: number;
  /** Palette steps per second. */
  transitionSpeed: number;
}

// Every effect looks different on top of its colours: Spark and Nova are
// firework sparkles, Comet and Fallout throw a sparse shower of small pixel
// embers with short trails, Shockwave and Stellar Core are crackling energy
// rings (Stellar Core thicker and gold, with a white-hot core).
const EFFECT_LOOKS: Readonly<Record<string, EffectLook>> = {
  effect_spark: {
    type: "sparkles",
    extra: ["#ffb800"],
    thickness: 0.6,
    density: 1,
    transitionSpeed: 3,
  },
  effect_shockwave: {
    type: "shockwave",
    extra: ["#ffffff"],
    thickness: 1,
    density: 1,
    transitionSpeed: 2,
  },
  effect_comet: {
    type: "embers",
    extra: ["#e0f7ff", "#1e3a8a"],
    thickness: 0.25,
    density: 1,
    transitionSpeed: 0,
  },
  effect_fallout: {
    type: "embers",
    extra: ["#f4ffb0", "#1f5f1c"],
    thickness: 0.3,
    density: 1.2,
    transitionSpeed: 0,
  },
  effect_nova: {
    type: "sparkles",
    extra: ["#ffffff", "#ff4fd8"],
    thickness: 0.9,
    density: 1.6,
    transitionSpeed: 4,
  },
  effect_stellar_core: {
    type: "shockwave",
    extra: ["#ffe14d", "#ffc61a"],
    thickness: 1.8,
    density: 1,
    transitionSpeed: 3,
  },
};

/** The style an effect draws in game (undefined: not an effect). */
export function effectStyle(
  id: string,
): NukeExplosionAttributes["type"] | undefined {
  return EFFECT_LOOKS[id]?.type;
}

/** An effect's whole palette: [core, rim, ...extra] (the game cycles it). */
export function effectPalette(id: string): readonly string[] | undefined {
  const colors = EFFECT_BLAST_COLORS[id];
  const look = EFFECT_LOOKS[id];
  if (colors === undefined || look === undefined) return undefined;
  return [...colors, ...look.extra];
}

interface SlotScale {
  /** Final width in tiles (the default ring: blast radius x 1.5 x 2). */
  size: number;
  /** Tiles/s the width grows: size / speed = 1.5 s, like the default ring. */
  speed: number;
  thickness: number;
  density: number;
}

// Sized like the default ring (render-settings.json fx.nukeRadius*), so a bomb
// with an effect covers what it did without one. MIRV warheads come in dozens:
// smaller, thinner, fewer particles.
const SLOT_SCALE: Readonly<Record<NukeExplosionType, SlotScale>> = {
  atom: { size: 210, speed: 140, thickness: 5, density: 220 },
  hydro: { size: 480, speed: 320, thickness: 9, density: 480 },
  mirvWarhead: { size: 120, speed: 80, thickness: 3, density: 70 },
};

/** The catalog attributes an effect draws with on one bomb slot. */
export function effectAttributes(
  id: string,
  slot: NukeExplosionType,
): NukeExplosionAttributes | undefined {
  const colors = EFFECT_BLAST_COLORS[id];
  const look = EFFECT_LOOKS[id];
  if (colors === undefined || look === undefined) return undefined;
  const s = SLOT_SCALE[slot];
  const base = {
    nukeType: slot,
    colors: [...colors, ...look.extra],
    size: s.size,
    speed: s.speed,
    thickness: s.thickness * look.thickness,
    transitionSpeed: look.transitionSpeed,
  };
  if (look.type === "shockwave") return { ...base, type: "shockwave" };
  const density = Math.round(s.density * look.density);
  return look.type === "sparkles"
    ? { ...base, type: "sparkles", density }
    : { ...base, type: "embers", density };
}

type NukeExplosionEntries = NonNullable<
  NonNullable<Cosmetics["effects"]>["nukeExplosion"]
>;

/**
 * The catalog entries of the given effect items: one per bomb slot, keyed
 * `<id>.<slot>` and named `<id>` (findEffectForSlot picks the slot's one).
 */
export function effectCatalogEntries(
  items: readonly { id: string; rarity: string; url: string }[],
): NukeExplosionEntries {
  const out: NukeExplosionEntries = {};
  for (const e of items) {
    for (const slot of EFFECT_SLOTS) {
      const attributes = effectAttributes(e.id, slot);
      if (attributes === undefined) continue;
      out[`${e.id}.${slot}`] = {
        name: e.id,
        product: null,
        rarity: e.rarity,
        url: e.url,
        effectType: "nukeExplosion",
        attributes,
      };
    }
  }
  return out;
}
