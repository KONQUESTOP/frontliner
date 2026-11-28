import { TEST_STATE_RESET, testState } from "../battlepass/TestState";

// Ranked progression test sandbox: one 1-100 track per ranked mode (1v1 and
// 2v2). Like the battle pass (battlepass/TestState.ts) everything lives in
// memory only: nothing is saved, and a reload starts over. CAPS and skins go
// into the battle pass test wallet and collection (testState), so a skin
// claimed here shows in the battle pass Collection too.
//
// XP only comes from the dev host tools for now: there is no backend that
// reports ranked results yet, so nothing here is derived from real games.

export type RankedTrack = "1v1" | "2v2";
export const RANKED_TRACKS: readonly RankedTrack[] = ["1v1", "2v2"];

export const RANKED_MAX_LEVEL = 100;
export const RANKED_XP_PER_LEVEL = 1000;

/** Common skins at levels 10, 20, ... 90, in that order. */
export const RANKED_COMMON_SKINS = [
  "field_olive",
  "arctic_grid",
  "desert_ops",
  "harbor_steel",
  "trench_line",
  "night_vision",
  "hazard_chevron",
  "marine_pixel",
  "radar_sweep",
] as const;

/** The epic finale at level 100, for players who reach the end. */
export const RANKED_EPIC_SKIN = "inferno_vanguard";

export const CAPS_NORMAL = 25;
export const CAPS_MILESTONE = 100;

export type RankedReward =
  | { type: "caps"; amount: number }
  | { type: "skin"; skinId: string };

/**
 * What each level pays. Both tracks pay the same schedule: CAPS on normal
 * levels (more every 5th), a common skin every 10th and the epic at 100.
 */
export function rankedReward(level: number): RankedReward {
  if (level === RANKED_MAX_LEVEL)
    return { type: "skin", skinId: RANKED_EPIC_SKIN };
  if (level % 10 === 0)
    return { type: "skin", skinId: RANKED_COMMON_SKINS[level / 10 - 1] };
  if (level % 5 === 0) return { type: "caps", amount: CAPS_MILESTONE };
  return { type: "caps", amount: CAPS_NORMAL };
}

export const RANKED_STATE_CHANGED = "ranked-progress-changed";

export interface RankedClaimResult {
  caps: number;
  skins: string[];
}

export class RankedTrackProgress {
  level = 1;
  /** XP into the current level, 0..RANKED_XP_PER_LEVEL-1. */
  xp = 0;
  private readonly claimed = new Set<number>();

  isClaimed(level: number): boolean {
    return this.claimed.has(level);
  }

  canClaim(level: number): boolean {
    return level <= this.level && !this.claimed.has(level);
  }

  claimable(): number[] {
    const out: number[] = [];
    for (let l = 1; l <= this.level; l++) if (this.canClaim(l)) out.push(l);
    return out;
  }

  /** The first level above the current one that pays a skin, if any. */
  nextSkinLevel(): number | null {
    for (let l = this.level + 1; l <= RANKED_MAX_LEVEL; l++) {
      if (rankedReward(l).type === "skin") return l;
    }
    return null;
  }

  addXp(amount: number): number {
    const before = this.level;
    this.xp += Math.max(0, Math.floor(amount));
    while (this.xp >= RANKED_XP_PER_LEVEL && this.level < RANKED_MAX_LEVEL) {
      this.xp -= RANKED_XP_PER_LEVEL;
      this.level++;
    }
    if (this.level >= RANKED_MAX_LEVEL) this.xp = 0;
    return this.level - before;
  }

  setLevel(level: number) {
    this.level = Math.min(RANKED_MAX_LEVEL, Math.max(1, Math.floor(level)));
    this.xp = 0;
  }

  /** Marks the levels claimed and returns what they pay (not yet granted). */
  take(levels: number[]): RankedClaimResult {
    const got: RankedClaimResult = { caps: 0, skins: [] };
    for (const l of levels) {
      if (!this.canClaim(l)) continue;
      this.claimed.add(l);
      const r = rankedReward(l);
      if (r.type === "caps") got.caps += r.amount;
      else got.skins.push(r.skinId);
    }
    return got;
  }

  /** Forgets which levels were claimed, keeping the level reached. */
  clearClaims() {
    this.claimed.clear();
  }

  reset() {
    this.level = 1;
    this.xp = 0;
    this.claimed.clear();
  }
}

export class RankedProgressState extends EventTarget {
  readonly tracks: Record<RankedTrack, RankedTrackProgress> = {
    "1v1": new RankedTrackProgress(),
    "2v2": new RankedTrackProgress(),
  };

  constructor() {
    super();
    // The battle pass lab's Reset empties the shared collection the skins
    // were claimed into; drop the claim marks with it so the rewards can be
    // claimed again instead of showing as owned but missing.
    testState.addEventListener(TEST_STATE_RESET, () => {
      for (const mode of RANKED_TRACKS) this.tracks[mode].clearClaims();
      this.changed();
    });
  }

  private changed() {
    this.dispatchEvent(new Event(RANKED_STATE_CHANGED));
  }

  track(mode: RankedTrack): RankedTrackProgress {
    return this.tracks[mode];
  }

  addXp(mode: RankedTrack, amount: number): number {
    const gained = this.tracks[mode].addXp(amount);
    this.changed();
    return gained;
  }

  setLevel(mode: RankedTrack, level: number) {
    this.tracks[mode].setLevel(level);
    this.changed();
  }

  /**
   * Claims the levels (skipping any that can't be claimed). Skins go straight
   * into the shared test collection; CAPS are left for the caller to add to
   * the wallet, so it can animate them in.
   */
  claim(mode: RankedTrack, levels: number[]): RankedClaimResult {
    const got = this.tracks[mode].take(levels);
    for (const id of got.skins) testState.grantSkin(id, "ranked");
    this.changed();
    return got;
  }

  reset(mode: RankedTrack) {
    this.tracks[mode].reset();
    this.changed();
  }
}

/** One sandbox per page load. */
export const rankedProgress = new RankedProgressState();
