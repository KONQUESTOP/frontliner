// The menus' one skin preview (src/client/battlepass/SkinSwatch.ts, used by
// the Battle Pass, the Store and the Inventory) shows the skin's real
// territory texture tiled, with a corner padlock when locked, and the
// legendary's molten treatment. Checked on the lit template, in Node.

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
  it("tiles every skin's own texture over a player colour", () => {
    for (const s of FRONTLINER_SKINS) {
      const markup = flatten(skinSwatch(s.id, { base: "#123456" }));
      expect(markup, s.id).toContain(`url('${s.url}')`);
      expect(markup, s.id).toContain("background-repeat:repeat");
      expect(markup, s.id).toContain("#123456");
      expect(markup, s.id).not.toContain("skin-swatch-lock");
    }
    // Commons and rares: the plain player colour, exactly as in game.
    expect(flatten(skinSwatch("field_olive", { base: "#123456" }))).toContain(
      "background-color:#123456",
    );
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

  it("the legendary (whatever its id) is molten: basalt, pulsing veins, orange border", () => {
    const orange = RARITY_PALETTE.legendary.color;
    const legendary = flatten(skinSwatch(LEGENDARY_SKIN_ID));
    expect(legendary).toContain(orange);
    expect(legendary).toContain("skin-swatch-glow");
    expect(legendary).toContain("skin-swatch-molten");
    // The epic gets its sheen, not the molten look.
    const epic = flatten(skinSwatch(EPIC_SKIN_ID));
    expect(epic).not.toContain(orange);
    expect(epic).toContain("skin-swatch-sheen");
    expect(flatten(skinSwatch("plasma_rift"))).not.toContain(orange);
  });
});

describe("skinSwatchStyles", () => {
  it("defines the keyframes and stops them under reduced motion", () => {
    const css = skinSwatchStyles.cssText;
    expect(css).toContain("@keyframes skin-swatch-molten");
    expect(css).toContain("@keyframes skin-swatch-sheen");
    expect(css).toContain("prefers-reduced-motion");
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
