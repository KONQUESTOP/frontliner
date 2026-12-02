// Boot Camp's text and scenario data: every ftut.* key the step machine and
// the overlay name exists in en.json, with its "Tap" twin, and the tutorial
// map's nations carry the names the pinned colours and the overlay expect.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BEATS,
  Beat,
  cardText,
  nudgeKey,
  resultKey,
  RUSTWALL_NAME,
  Step,
  STEPS,
  TIDEBREAKER_NAME,
  touchKey,
} from "src/client/hud/BootCamp";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const en = JSON.parse(
  readFileSync(join(root, "resources/lang/en.json"), "utf8"),
) as Record<string, unknown>;

function lookup(key: string): unknown {
  return key
    .split(".")
    .reduce<unknown>(
      (o, k) =>
        o !== null && typeof o === "object"
          ? (o as Record<string, unknown>)[k]
          : undefined,
      en,
    );
}

/** Every step and beat the card can show. */
function positions(): { step: Step; beat: Beat | null }[] {
  const out: { step: Step; beat: Beat | null }[] = [];
  for (const step of [...STEPS, "won" as const]) {
    if (step === "launch") {
      for (const beat of BEATS.launch) out.push({ step, beat });
    } else if (step === "land") {
      for (const beat of BEATS.land) out.push({ step, beat });
    } else {
      out.push({ step, beat: null });
    }
  }
  return out;
}

/** Keys the overlay and its cards use directly. */
const OVERLAY_KEYS = [
  "ftut.rook",
  "ftut.paused",
  "ftut.skip",
  "ftut.intro.start",
  "ftut.army.max",
  "ftut.army.ok",
  "ftut.army.suggest",
  "ftut.silo.again",
  "ftut.gold_hint",
  "ftut.incoming",
  "ftut.chip.fast",
  "ftut.regroup",
  "ftut.progress",
  "ftut.low_troops",
  "ftut.won.badge",
  "ftut.won.stat_time",
  "ftut.won.stat_land",
  "ftut.won.stat_rivals",
  "ftut.won.play",
  "ftut.won.menu",
  "ftut.won.replay",
  "ftut.credit",
];

describe("Boot Camp text keys", () => {
  it("every card key exists in en.json, mouse and touch", () => {
    for (const { step, beat } of positions()) {
      for (const touch of [false, true]) {
        const t = cardText(step, beat, touch);
        for (const key of [t.title, t.body, t.pill]) {
          if (key === null) continue;
          expect(typeof lookup(key), `${key} (${step}/${beat})`).toBe("string");
        }
      }
    }
  });

  it("touch twins say Tap where the mouse text says Click", () => {
    for (const { step, beat } of positions()) {
      const mouse = cardText(step, beat, false).body;
      const touch = cardText(step, beat, true).body;
      const text = lookup(mouse) as string;
      if (/\bClick\b/.test(text)) {
        expect(touch, mouse).toBe(touchKey(mouse, true));
        expect(touch).not.toBe(mouse);
        expect(lookup(touch) as string).toMatch(/\bTap\b/);
        expect(lookup(touch) as string).not.toMatch(/\bClick\b/);
      }
    }
  });

  it("result, nudge and overlay keys exist", () => {
    const keys = new Set<string>(OVERLAY_KEYS);
    for (const step of STEPS) {
      const k = resultKey(step);
      if (k !== null) keys.add(k);
      for (const v of ["wrong_target", "low_troops"] as const) {
        const n = nudgeKey(step, v);
        if (n !== null) keys.add(n);
      }
    }
    for (const key of keys) {
      expect(typeof lookup(key), key).toBe("string");
    }
  });

  it("the tutorial map is the Proving Ground", () => {
    expect(lookup("map.tutorial")).toBe("Proving Ground");
  });
});

describe("Tutorial map nations", () => {
  it("are Rustwall Pact (west) and Tidebreaker Fleet (east)", () => {
    const manifest = JSON.parse(
      readFileSync(join(root, "resources/maps/tutorial/manifest.json"), "utf8"),
    ) as { nations: { name: string; coordinates: [number, number] }[] };
    const names = manifest.nations.map((n) => n.name);
    expect(names).toEqual([RUSTWALL_NAME, TIDEBREAKER_NAME]);
    // No colour words, so the names never contradict the pinned colours.
    for (const n of names) {
      expect(n).not.toMatch(/red|green|blue|iron|gold/i);
    }
  });
});
