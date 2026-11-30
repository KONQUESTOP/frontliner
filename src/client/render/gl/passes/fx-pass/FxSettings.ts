/**
 * Pure (no WebGL) helpers that turn the `settings.fx` slice into per-spawn
 * FX parameters. Kept out of the passes so they can be unit-tested.
 */

import {
  type DeadUnitFx,
  type NukeExplosionRenderParams,
  UT_ATOM_BOMB,
  UT_HYDROGEN_BOMB,
  UT_MIRV_WARHEAD,
} from "../../../types";
import type { RenderSettings } from "../../RenderSettings";

/**
 * Visual explosion radius (shockwave / debris scatter — not the gameplay
 * damage radius) for a detonating unit type, or undefined for non-nukes.
 */
export function nukeExplosionRadius(
  fx: RenderSettings["fx"],
  unitType: string,
): number | undefined {
  switch (unitType) {
    case UT_ATOM_BOMB:
      return fx.nukeRadiusAtom;
    case UT_HYDROGEN_BOMB:
      return fx.nukeRadiusHydro;
    case UT_MIRV_WARHEAD:
      return fx.nukeRadiusMirv;
    default:
      return undefined;
  }
}

// Shockwave styles (shockwave.frag.glsl).
export const STYLE_EMP = 1;
export const STYLE_SPARKLES = 2;
export const STYLE_EMBERS = 3;
export const STYLE_FLASH = 4;

// A cosmetic explosion's extras (the Inventory preview's look): a coloured
// flash at the blast, an energy ring under sparkles/embers, and a second,
// later ring for the hydrogen bomb. Off on the low effects tier.
export const FLASH_DURATION_MS = 450;
export const FLASH_RADIUS_FACTOR = 0.55; // of the bomb's visual blast radius
export const SECOND_RING_DELAY_MS = 220;

/**
 * The shockwave instances a nuke explosion spawns (pure, for tests): the
 * classic ring without a cosmetic; with one, its style plus, when `extras`,
 * a flash, a companion EMP ring under sparkles/embers, and a second delayed
 * ring for `secondRing` (hydrogen).
 */
export function nukeShockwaveStyles(
  params: NukeExplosionRenderParams | undefined,
  extras: boolean,
  secondRing: boolean,
): { style: number; delayMs: number }[] {
  if (!params) return [{ style: 0, delayMs: 0 }];
  const main =
    params.type === "sparkles"
      ? STYLE_SPARKLES
      : params.type === "embers"
        ? STYLE_EMBERS
        : STYLE_EMP;
  if (!extras) return [{ style: main, delayMs: 0 }];
  // Drawn in this order: the flash under the effect itself.
  const out = [
    { style: STYLE_FLASH, delayMs: 0 },
    { style: main, delayMs: 0 },
  ];
  if (main !== STYLE_EMP) out.push({ style: STYLE_EMP, delayMs: 0 });
  if (secondRing) out.push({ style: STYLE_EMP, delayMs: SECOND_RING_DELAY_MS });
  return out;
}

/** A bomb effect's colours for the fireball and its fire (0-255 rgb). */
export interface FxTint {
  core: readonly [number, number, number];
  rim: readonly [number, number, number];
}

/** The fireball tint of a cosmetic explosion: palette colours 0 and 1. */
export function explosionTint(
  explosion: DeadUnitFx["explosion"],
): FxTint | undefined {
  if (!explosion || explosion.colors.length === 0) return undefined;
  const to255 = (c: readonly [number, number, number]) =>
    [
      Math.round(Math.min(Math.max(c[0], 0), 1) * 255),
      Math.round(Math.min(Math.max(c[1], 0), 1) * 255),
      Math.round(Math.min(Math.max(c[2], 0), 1) * 255),
    ] as const;
  const core = explosion.colors[0];
  const rim = explosion.colors[1] ?? core;
  return { core: to255(core), rim: to255(rim) };
}
