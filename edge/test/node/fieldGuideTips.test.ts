// Field Guide tips mode (src/client/hud/FieldGuideTips.ts): the Quick
// Skirmish after Boot Camp shows at most three first-time one-liners.

import {
  FieldGuideTipFacts,
  FieldGuideTips,
  MAX_TIPS_PER_MATCH,
  TIP_SHOW_TICKS,
} from "src/client/hud/FieldGuideTips";
import { describe, expect, it } from "vitest";

const calm: FieldGuideTipFacts = {
  playing: true,
  troopShare: 0.5,
  enemyDefensePost: false,
  coast: false,
};

/** Runs ticks until the current tip expires. */
function expire(t: FieldGuideTips, f: FieldGuideTipFacts = calm) {
  for (let i = 0; i < TIP_SHOW_TICKS + 1; i++) t.update(f);
  expect(t.tip()).toBeNull();
}

describe("FieldGuideTips", () => {
  it("shows nothing while not playing (spawn phase)", () => {
    const t = new FieldGuideTips();
    expect(
      t.update({
        ...calm,
        playing: false,
        coast: true,
        enemyDefensePost: true,
      }),
    ).toBeNull();
    expect(t.count()).toBe(0);
  });

  it("shows each tip once, one at a time, for TIP_SHOW_TICKS", () => {
    const t = new FieldGuideTips();
    expect(t.update({ ...calm, coast: true })).toBe("coast");
    // Still up while it lasts, even with another tip due.
    expect(t.update({ ...calm, coast: true, enemyDefensePost: true })).toBe(
      "coast",
    );
    expire(t, { ...calm, coast: true });
    // Coast never again; the defense post now.
    expect(t.update({ ...calm, coast: true, enemyDefensePost: true })).toBe(
      "defense_post",
    );
    t.dismiss();
    expect(t.tip()).toBeNull();
    expect(
      t.update({ ...calm, coast: true, enemyDefensePost: true }),
    ).toBeNull();
    expect(t.count()).toBe(2);
  });

  it("warns about low troops only after troops were healthy", () => {
    const t = new FieldGuideTips();
    // A fresh spawn starts low: no tip.
    expect(t.update({ ...calm, troopShare: 0.05 })).toBeNull();
    t.update({ ...calm, troopShare: 0.6 });
    expect(t.update({ ...calm, troopShare: 0.05 })).toBe("low_troops");
  });

  it("never shows more than MAX_TIPS_PER_MATCH", () => {
    const t = new FieldGuideTips();
    t.update({ ...calm, troopShare: 0.9 });
    const all = {
      ...calm,
      troopShare: 0.01,
      coast: true,
      enemyDefensePost: true,
    };
    const seen: string[] = [];
    for (let i = 0; i < 10 * TIP_SHOW_TICKS; i++) {
      const tip = t.update(all);
      if (tip !== null && seen[seen.length - 1] !== tip) seen.push(tip);
    }
    expect(seen).toEqual(["low_troops", "defense_post", "coast"]);
    expect(t.count()).toBe(MAX_TIPS_PER_MATCH);
    expect(t.tip()).toBeNull();
  });
});
