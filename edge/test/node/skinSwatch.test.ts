// The menus' skin preview (src/client/battlepass/SkinSwatch.ts) shows the
// skin's real territory texture tiled, with a corner padlock when locked and
// the gold border for the legendary. Checked on the lit template, in Node.

import { FRONTLINER_SKINS } from "@openfront/shared/FrontlinerCatalog";
import type { TemplateResult } from "lit";
import { describe, expect, it } from "vitest";
import { skinSwatch } from "../../../src/client/battlepass/SkinSwatch";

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
      expect(markup, s.id).toContain("background-color:#123456");
      expect(markup, s.id).not.toContain("skin-swatch-lock");
    }
  });

  it("locked: dimmed with a corner padlock", () => {
    const markup = flatten(skinSwatch("field_olive", { locked: true }));
    expect(markup).toContain("skin-swatch-lock");
    expect(markup).toContain("grayscale");
    expect(markup).toContain("<svg");
  });

  it("the legendary gets the gold border", () => {
    expect(flatten(skinSwatch("sovereign_aurum"))).toContain("#ffcf40");
    expect(flatten(skinSwatch("plasma_rift"))).not.toContain("#ffcf40");
  });
});
