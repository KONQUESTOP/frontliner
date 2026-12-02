// Field Guide tips mode (docs/BootCamp.md): after Boot Camp, the Quick
// Skirmish shows at most three first-time one-liners per match instead of the
// 22-step Field Guide. Pure, no DOM and no imports, so it is unit-tested in
// edge/test/node/fieldGuideTips.test.ts; TutorialPanel feeds it facts once per
// tick and renders whatever tip it returns.

export type FieldGuideTip = "defense_post" | "low_troops" | "coast";

/** Every tip, in priority order when several become due on one tick. */
export const FIELD_GUIDE_TIPS: readonly FieldGuideTip[] = [
  "low_troops",
  "defense_post",
  "coast",
];

/** At most this many tips per match. */
export const MAX_TIPS_PER_MATCH = 3;
/** Ticks a tip stays up unless closed (10 ticks a second). */
export const TIP_SHOW_TICKS = 80;
/** Troops below this share of the maximum count as "low". */
export const TIP_LOW_TROOP_SHARE = 0.1;
/**
 * The low-troops tip waits until troops have first been above this share:
 * a fresh spawn starts low, and that is not the moment to warn.
 */
export const TIP_HEALTHY_TROOP_SHARE = 0.3;

export interface FieldGuideTipFacts {
  /** Spawned, alive and past the spawn phase. */
  playing: boolean;
  /** troops / maxTroops, 0..1. */
  troopShare: number;
  /** A defence post of a player we share a border with exists. */
  enemyDefensePost: boolean;
  /** We own a shore tile (and boats are enabled). */
  coast: boolean;
}

/**
 * Cursor over the tips: each fires at most once per match, one at a time,
 * and never more than MAX_TIPS_PER_MATCH in all.
 */
export class FieldGuideTips {
  private readonly shown = new Set<FieldGuideTip>();
  private current: FieldGuideTip | null = null;
  private ticksLeft = 0;
  private wasHealthy = false;

  /** The tip on screen now, or null. */
  tip(): FieldGuideTip | null {
    return this.current;
  }

  /** How many tips this match has shown so far. */
  count(): number {
    return this.shown.size;
  }

  /** The player closed the tip. */
  dismiss(): void {
    this.current = null;
    this.ticksLeft = 0;
  }

  /** Feed one tick of facts; returns the tip to show, or null. */
  update(f: FieldGuideTipFacts): FieldGuideTip | null {
    if (f.troopShare >= TIP_HEALTHY_TROOP_SHARE) this.wasHealthy = true;
    if (this.current !== null) {
      if (--this.ticksLeft <= 0) this.current = null;
      return this.current;
    }
    if (!f.playing || this.shown.size >= MAX_TIPS_PER_MATCH) return null;
    for (const tip of FIELD_GUIDE_TIPS) {
      if (this.shown.has(tip) || !this.due(tip, f)) continue;
      this.shown.add(tip);
      this.current = tip;
      this.ticksLeft = TIP_SHOW_TICKS;
      return tip;
    }
    return null;
  }

  private due(tip: FieldGuideTip, f: FieldGuideTipFacts): boolean {
    switch (tip) {
      case "low_troops":
        return this.wasHealthy && f.troopShare < TIP_LOW_TROOP_SHARE;
      case "defense_post":
        return f.enemyDefensePost;
      case "coast":
        return f.coast;
    }
  }
}
