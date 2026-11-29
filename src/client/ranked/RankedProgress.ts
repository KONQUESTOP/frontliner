import type { RankedProgressResponse } from "@openfront/shared/FrontlinerApiSchemas";
import { RANKED_EPIC_SKIN_ID } from "@openfront/shared/FrontlinerCatalog";
import {
  rankedPlutonium,
  trackDuplicatePlutonium,
} from "@openfront/shared/FrontlinerRewards";
import {
  type RemoteFailure,
  TEST_STATE_RESET,
  testState,
} from "../battlepass/TestState";

// Ranked progression: one shared 1-100 track that 1v1 and 2v2 ranked games
// both feed (ratings stay per mode), in the same two modes as the battle pass
// (battlepass/TestState.ts):
//
// - Sandbox (dev build without FRONTLINER_API): in memory only, a reload
//   starts over, and XP comes from the dev host tools.
// - Remote (FRONTLINER_API): a cache over /papi/ranked/*. XP comes only from
//   ingested ranked games; claims are made on the server.
//
// CAPS and skins go into the battle pass wallet and collection (testState),
// so a skin claimed here shows in the battle pass Collection too.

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

/** The epic finale at level 100 (Sovereign Aurum), for players who reach the end. */
export const RANKED_EPIC_SKIN = RANKED_EPIC_SKIN_ID;

export const CAPS_NORMAL = 25;
export const CAPS_MILESTONE = 100;

export type RankedReward =
  | { type: "caps"; amount: number }
  | { type: "skin"; skinId: string };

/**
 * What each level pays: CAPS on normal levels (more every 5th), a common skin every 10th and the epic at 100.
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
  /** Plutonium the claim paid (every 25th level, and duplicate skins). */
  plutonium: number;
  /** Those of `skins` already owned, paid in Plutonium as well. */
  duplicates: string[];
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
    const got: RankedClaimResult = {
      caps: 0,
      skins: [],
      plutonium: 0,
      duplicates: [],
    };
    for (const l of levels) {
      if (!this.canClaim(l)) continue;
      this.claimed.add(l);
      got.plutonium += rankedPlutonium(l);
      const r = rankedReward(l);
      if (r.type === "caps") got.caps += r.amount;
      else got.skins.push(r.skinId);
    }
    return got;
  }

  /** Remote: the server's level, XP into it and claimed levels. */
  apply(level: number, xp: number, claimed: number[]) {
    this.level = Math.min(RANKED_MAX_LEVEL, Math.max(1, level));
    this.xp = xp;
    this.claimed.clear();
    for (const l of claimed) this.claimed.add(l);
  }

  /** Remote: marks levels the server confirmed as claimed. */
  markClaimed(levels: number[]) {
    for (const l of levels) this.claimed.add(l);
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
  /** The one track 1v1 and 2v2 share. */
  readonly progress = new RankedTrackProgress();

  constructor() {
    super();
    // The battle pass lab's Reset empties the shared collection the skins
    // were claimed into; drop the claim marks with it so the rewards can be
    // claimed again instead of showing as owned but missing.
    testState.addEventListener(TEST_STATE_RESET, () => {
      this.progress.clearClaims();
      this.changed();
    });
  }

  private changed() {
    this.dispatchEvent(new Event(RANKED_STATE_CHANGED));
  }

  track(): RankedTrackProgress {
    return this.progress;
  }

  addXp(amount: number): number {
    const gained = this.progress.addXp(amount);
    this.changed();
    return gained;
  }

  setLevel(level: number) {
    this.progress.setLevel(level);
    this.changed();
  }

  /**
   * Claims the levels (skipping any that can't be claimed). Skins go straight
   * into the shared test collection; CAPS are left for the caller to add to
   * the wallet, so it can animate them in.
   */
  claim(levels: number[]): RankedClaimResult {
    const got = this.progress.take(levels);
    for (const id of got.skins) {
      // As the server does: an owned level 100 skin also pays its price.
      if (id === RANKED_EPIC_SKIN && testState.ownsSkin(id)) {
        got.duplicates.push(id);
        got.plutonium += trackDuplicatePlutonium(id);
      }
      testState.grantSkin(id, "ranked");
    }
    testState.addPlutonium(got.plutonium);
    this.changed();
    return got;
  }

  reset() {
    this.progress.reset();
    this.changed();
  }

  /** Remote: re-reads the track from the server. False when it couldn't. */
  async refresh(): Promise<boolean> {
    if (!testState.remote) return true;
    const api = await import("../FrontlinerApi");
    const res = await api.fetchRankedProgress();
    if (!res.ok) return false;
    this.applyServer(res.data);
    return true;
  }

  private applyServer(d: RankedProgressResponse) {
    this.progress.apply(d.level, d.xp, d.claimed);
    this.changed();
  }

  /**
   * Remote: claims on the server. Skins land in the collection now; the
   * granted CAPS are returned for the caller to animate in (the wallet minus
   * the grant is applied now, as for the battle pass).
   */
  async claimRemote(
    levels: number[],
  ): Promise<RankedClaimResult | RemoteFailure> {
    const want = levels.filter((l) => this.progress.canClaim(l));
    if (want.length === 0)
      return { caps: 0, skins: [], plutonium: 0, duplicates: [] };
    const api = await import("../FrontlinerApi");
    const res = await api.claimRankedRemote(want);
    if (!res.ok) return { error: res.code };
    this.progress.markClaimed(want);
    const { granted, wallet } = res.data;
    testState.applyTickets(wallet);
    testState.plutonium = wallet.plutonium;
    testState.caps = Math.max(0, wallet.caps - granted.caps);
    for (const id of granted.skins)
      testState.collectRemote({ kind: "skin", skinId: id });
    this.changed();
    return {
      caps: granted.caps,
      skins: granted.skins,
      plutonium: granted.plutonium,
      duplicates: granted.duplicates ?? [],
    };
  }
}

/** One per page load: the sandbox, or the API cache when FRONTLINER_API is set. */
export const rankedProgress = new RankedProgressState();
