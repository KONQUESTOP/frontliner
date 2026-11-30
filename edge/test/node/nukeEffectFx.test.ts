// The renderer side of bomb effects (FrontlinerEffects.ts): what a cosmetic
// explosion adds over the default one, and the fireball tint. Render-only.

import {
  EFFECT_BLAST_COLORS,
  effectPalette,
  effectStyle,
} from "@openfront/shared/FrontlinerEffects";
import { blastLook } from "src/client/inventory/BlastCanvas";
import {
  explosionTint,
  nukeShockwaveStyles,
  SECOND_RING_DELAY_MS,
  STYLE_EMBERS,
  STYLE_EMP,
  STYLE_FLASH,
  STYLE_SPARKLES,
} from "src/client/render/gl/passes/fx-pass/FxSettings";
import { describe, expect, it } from "vitest";

const base = {
  colors: [
    [1, 0.5, 0],
    [0, 0, 1],
  ] as const,
  maxRadius: 100,
  speed: 100,
  thickness: 4,
  transitionSpeed: 0,
};

describe("nuke explosion cosmetic FX", () => {
  it("keeps the default explosion a single classic ring", () => {
    expect(nukeShockwaveStyles(undefined, true, true)).toEqual([
      { style: 0, delayMs: 0 },
    ]);
  });

  it("adds a flash, a ring under particles and hydrogen's second ring", () => {
    const sparkles = { ...base, type: "sparkles" as const, density: 50 };
    expect(nukeShockwaveStyles(sparkles, true, false)).toEqual([
      { style: STYLE_FLASH, delayMs: 0 },
      { style: STYLE_SPARKLES, delayMs: 0 },
      { style: STYLE_EMP, delayMs: 0 },
    ]);
    const ring = { ...base, type: "shockwave" as const };
    expect(nukeShockwaveStyles(ring, true, true)).toEqual([
      { style: STYLE_FLASH, delayMs: 0 },
      { style: STYLE_EMP, delayMs: 0 },
      { style: STYLE_EMP, delayMs: SECOND_RING_DELAY_MS },
    ]);
  });

  it("draws only the effect itself on the low effects tier", () => {
    const embers = { ...base, type: "embers" as const, density: 50 };
    expect(nukeShockwaveStyles(embers, false, true)).toEqual([
      { style: STYLE_EMBERS, delayMs: 0 },
    ]);
  });

  it("tints the fireball core and rim from the palette", () => {
    expect(explosionTint(undefined)).toBeUndefined();
    expect(explosionTint({ ...base, type: "shockwave" })).toEqual({
      core: [255, 128, 0],
      rim: [0, 0, 255],
    });
    const one = { ...base, colors: [[2, -1, 0.5]] as const };
    expect(explosionTint({ ...one, type: "shockwave" })).toEqual({
      core: [255, 0, 128],
      rim: [255, 0, 128],
    });
  });
});

describe("the Inventory's bomb drop", () => {
  it("draws each effect in its in-game style and palette", () => {
    for (const id of Object.keys(EFFECT_BLAST_COLORS)) {
      for (const hydrogen of [false, true]) {
        const look = blastLook(id, hydrogen)!;
        expect(look.style, id).toBe(effectStyle(id));
        expect(look.palette, id).toHaveLength(effectPalette(id)!.length);
        expect(look.hydrogen).toBe(hydrogen);
        // Particles for sparkles and embers, none for a ring.
        if (look.style === "shockwave") expect(look.particles).toHaveLength(0);
        else expect(look.particles.length, id).toBeGreaterThan(20);
        for (const p of look.particles) {
          expect(p.rho).toBeGreaterThan(0);
          expect(p.rho).toBeLessThanOrEqual(1);
        }
      }
    }
  });

  it("keeps the plain bomb's own blast", () => {
    expect(blastLook(null, false)).toBeUndefined();
    expect(blastLook("effect_nope", true)).toBeUndefined();
  });
});

describe("dev server without the catalogue", () => {
  it("keeps a prototype bomb effect in every bomb slot", async () => {
    const before = process.env.GAME_ENV;
    process.env.GAME_ENV = "dev";
    try {
      const { FailOpenPrivilegeChecker } = await import("src/server/Privilege");
      const result = new FailOpenPrivilegeChecker().isAllowed([], {
        effects: {
          atom: "effect_nova",
          hydro: "effect_nova",
          nukeTrail: "effect_nova",
          mirvWarhead: "not_an_effect",
        },
      });
      expect(result).toEqual({
        type: "allowed",
        cosmetics: {
          effects: {
            atom: { name: "effect_nova", effectType: "nukeExplosion" },
            hydro: { name: "effect_nova", effectType: "nukeExplosion" },
          },
        },
      });
    } finally {
      process.env.GAME_ENV = before;
    }
  });
});
