// The menus' one skin preview (src/client/battlepass/SkinSwatch.ts, used by
// the Battle Pass, the Store and the Inventory) shows the skin's real
// territory as the game draws it (SkinFill.ts runs the game's territory
// shader), with a corner padlock when locked and the in-game border. Checked
// on the lit template and the pure shader maths, in Node.

import {
  EPIC_SKIN_ID,
  FRONTLINER_SKINS,
  LEGENDARY_SKIN_ID,
} from "@openfront/shared/FrontlinerCatalog";
import type { TemplateResult } from "lit";
import { describe, expect, it } from "vitest";
import {
  lockedFilter,
  RARITY_PALETTE,
} from "../../../src/client/battlepass/Rarity";
import {
  bakePixels,
  FOCUSED_BORDER_COLOR,
  plainFillColor,
  skinBorderColor,
  skinLook,
} from "../../../src/client/battlepass/SkinFill";
import {
  skinSwatch,
  skinSwatchStyles,
} from "../../../src/client/battlepass/SkinSwatch";

/** The template's markup with its values inlined (nested templates too). */
function flatten(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (Array.isArray(v)) return v.map(flatten).join("");
  const t = v as Partial<TemplateResult>;
  if (t.strings && t.values) {
    let out = "";
    t.strings.forEach((s, i) => {
      out += s;
      if (i < t.values!.length) out += flatten(t.values![i]);
    });
    return out;
  }
  return typeof v === "symbol" ? "" : String(v);
}

describe("skinSwatch", () => {
  it("fills with the skin as the game draws it, in the player colour", () => {
    for (const s of FRONTLINER_SKINS) {
      const markup = flatten(skinSwatch(s.id, { base: "#123456" }));
      expect(markup, s.id).toContain("<skin-fill");
      expect(markup, s.id).toContain(s.id);
      expect(markup, s.id).toContain("#123456");
      expect(markup, s.id).not.toContain("skin-swatch-lock");
    }
  });

  it("locked: commons dimmed with a corner padlock", () => {
    const markup = flatten(skinSwatch("field_olive", { locked: true }));
    expect(markup).toContain("skin-swatch-lock");
    expect(markup).toContain(lockedFilter("common"));
    expect(markup).toContain("<svg");
  });

  it("locked epic and legendary keep their colour (never greyscale)", () => {
    for (const id of [EPIC_SKIN_ID, LEGENDARY_SKIN_ID]) {
      const markup = flatten(skinSwatch(id, { locked: true }));
      expect(markup, id).toContain("skin-swatch-lock");
      expect(markup, id).not.toContain("grayscale");
      expect(markup, id).not.toContain("saturate(0");
    }
  });

  it("borders as in game: the molten line for the legendary, the focused border otherwise", () => {
    const orange = RARITY_PALETTE.legendary.color;
    expect(flatten(skinSwatch(LEGENDARY_SKIN_ID))).toContain(orange);
    for (const id of [EPIC_SKIN_ID, "plasma_rift", "field_olive"]) {
      const markup = flatten(skinSwatch(id));
      expect(markup, id).not.toContain(orange);
      expect(markup, id).toContain(FOCUSED_BORDER_COLOR);
      // No menu-only extras: the game has no sheen.
      expect(markup, id).not.toContain("skin-swatch-sheen");
    }
  });
});

describe("skinSwatchStyles", () => {
  it("stops any motion under reduced motion", () => {
    expect(skinSwatchStyles.cssText).toContain("prefers-reduced-motion");
  });
});

/** One straight-RGBA pixel, baked over the land for `player`. */
function bake1(
  look: "tiled" | "molten",
  px: [number, number, number, number],
  player: string,
  land = "#000000",
): number[] {
  return [...bakePixels(new Uint8ClampedArray(px), 1, look, player, land)];
}

describe("SkinFill (the game's territory shader, for the menus)", () => {
  it("knows how the game draws each skin", () => {
    expect(skinLook(LEGENDARY_SKIN_ID)).toBe("molten");
    expect(skinLook(EPIC_SKIN_ID)).toBe("tiled");
    expect(skinLook("field_olive")).toBe("tiled");
    expect(skinLook(null)).toBe("plain");
    expect(skinBorderColor(LEGENDARY_SKIN_ID)).toBe("#ff7a1a");
    expect(skinBorderColor("field_olive")).toBe(FOCUSED_BORDER_COLOR);
  });

  it("tiled: a clear texel is the player colour at the territory alpha", () => {
    // White player over black land, no skin: 0.588 * saturation-neutral white.
    const [r, g, b, a] = bake1("tiled", [0, 0, 0, 0], "#ffffff");
    expect(a).toBe(255);
    expect(r).toBeCloseTo(0.588 * 255, -1);
    expect(g).toBe(r);
    expect(b).toBe(r);
    expect(plainFillColor("#ffffff").toLowerCase()).not.toBe("#ffffff");
  });

  it("tiled: an opaque texel is the skin colour at the tiled skin alpha", () => {
    const [r, g, b] = bake1("tiled", [255, 255, 255, 255], "#000000");
    expect(r).toBeCloseTo(0.86 * 255, -1);
    expect(g).toBe(r);
    expect(b).toBe(r);
  });

  it("molten: veins (and their white-hot cores) glow, plates are dark and player-tinted", () => {
    const vein = bake1("molten", [255, 122, 26, 255], "#60a5fa");
    const core = bake1("molten", [255, 243, 196, 255], "#60a5fa");
    const plate = bake1("molten", [58, 31, 22, 140], "#60a5fa");
    expect(vein[0]).toBeGreaterThan(130);
    expect(vein[0]).toBeGreaterThan(vein[2] * 2);
    // The core reads hot (bright), not grey basalt.
    expect(core[0] + core[1]).toBeGreaterThan(250);
    expect(plate[0]).toBeLessThan(110);
    // Blue player: the basalt leans blue.
    expect(plate[2]).toBeGreaterThan(
      bake1("molten", [58, 31, 22, 140], "#000000")[2],
    );
  });
});

describe("rarity palette", () => {
  it("gives each rarity its own colour; epic is not red, legendary is orange", () => {
    const colors = Object.values(RARITY_PALETTE).map((p) => p.color);
    expect(new Set(colors).size).toBe(4);
    expect(RARITY_PALETTE.legendary.color).toBe("#ff7a1a");
    expect(RARITY_PALETTE.rare.color).toBe("#3b9cff");
    const [r, g, b] = [1, 3, 5].map((i) =>
      parseInt(RARITY_PALETTE.epic.color.slice(i, i + 2), 16),
    );
    expect(b).toBeGreaterThan(r); // violet, not red
    expect(b).toBeGreaterThan(g);
  });
});
