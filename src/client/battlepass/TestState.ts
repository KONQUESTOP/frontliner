import { CrateKind } from "./CrateArt";
import { LEGENDARY_SKIN_ID, skinPool, TEST_SKINS } from "./Skins";

// The battle pass test sandbox. Everything lives in this object only: nothing
// is written to localStorage, cookies or any server, so a reload starts over.
// When Frontliner has a real backend, rollCrateOutcome, XP and the grant
// methods move server-side and this becomes a thin client cache.

export const MAX_LEVEL = 50;
export const XP_PER_LEVEL = 1000;

/**
 * How a skin reached the inventory. "host" = granted by the host tools,
 * "ranked" = claimed on a ranked progression track (src/client/ranked/).
 */
export type GrantSource = "crate" | "pass" | "ranked" | "host";

export interface OwnedSkin {
  count: number;
  /** True if any copy came from the host tools, so test grants stay marked. */
  hostGranted: boolean;
}

export type CrateOutcome =
  | { kind: "nothing" }
  | { kind: "skin"; skinId: string };

export type Track = "free" | "premium";

export type PassReward =
  | { type: "caps"; amount: number }
  | { type: "ticket"; crate: CrateKind; count: number }
  | { type: "skin"; skinId: string };

/**
 * What each level pays on each track. Normal levels pay CAPS, every 10th
 * level a common ticket and every 25th a rare ticket (25 and 50 are rare, not
 * common). The Frontliner Pass pays the same schedule, with more CAPS and two
 * tickets instead of one. Skins come from the crates those tickets open.
 */
export function passReward(track: Track, level: number): PassReward {
  const premium = track === "premium";
  const tickets = premium ? 2 : 1;
  if (level % 25 === 0)
    return { type: "ticket", crate: "rare", count: tickets };
  if (level % 10 === 0)
    return { type: "ticket", crate: "common", count: tickets };
  return { type: "caps", amount: premium ? 150 : 50 };
}

function randomUnit(): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0] / 2 ** 32;
}

/** The exact odds shown to players. No hidden weighting anywhere. */
export const NOTHING_CHANCE = 0.5;
export const LEGENDARY_CHANCE = 0.01;

/**
 * The crate odds, exactly as shown: 50% nothing, 1% the legendary skin, and
 * 49% one skin picked evenly from the crate's own pool (common crates drop
 * common skins, rare crates rare ones). The opening animation's teasing is
 * purely visual and never changes this result.
 */
export function rollCrateOutcome(
  kind: CrateKind,
  rand: () => number = randomUnit,
): CrateOutcome {
  const r = rand();
  if (r < NOTHING_CHANCE) return { kind: "nothing" };
  if (r < NOTHING_CHANCE + LEGENDARY_CHANCE)
    return { kind: "skin", skinId: LEGENDARY_SKIN_ID };
  const pool = skinPool(kind);
  const skin =
    pool[Math.min(pool.length - 1, Math.floor(rand() * pool.length))];
  return { kind: "skin", skinId: skin.id };
}

export const TEST_STATE_CHANGED = "bp-test-state-changed";
/** Fired by reset(), before TEST_STATE_CHANGED, so other sandboxes that
 * grant into this collection (the ranked tracks) can drop their claim marks. */
export const TEST_STATE_RESET = "bp-test-state-reset";

export interface ClaimResult {
  caps: number;
  common: number;
  rare: number;
  skins: string[];
}

const claimKey = (track: Track, level: number) => `${track}:${level}`;

export class BattlePassTestState extends EventTarget {
  level = 1;
  /** XP into the current level, 0..XP_PER_LEVEL-1. */
  xp = 0;
  hasPremium = false;
  caps = 0;
  commonTickets = 0;
  rareTickets = 0;
  private readonly claimed = new Set<string>();
  readonly owned = new Map<string, OwnedSkin>();

  private changed() {
    this.dispatchEvent(new Event(TEST_STATE_CHANGED));
  }

  tickets(kind: CrateKind): number {
    return kind === "rare" ? this.rareTickets : this.commonTickets;
  }

  isClaimed(track: Track, level: number): boolean {
    return this.claimed.has(claimKey(track, level));
  }

  canClaim(track: Track, level: number): boolean {
    if (level > this.level || this.isClaimed(track, level)) return false;
    return track === "free" || this.hasPremium;
  }

  /** Every reward that can be claimed right now. */
  claimable(): { track: Track; level: number }[] {
    const out: { track: Track; level: number }[] = [];
    for (let l = 1; l <= this.level; l++) {
      for (const track of ["free", "premium"] as const) {
        if (this.canClaim(track, l)) out.push({ track, level: l });
      }
    }
    return out;
  }

  /** The first level above the current one, with both its rewards. */
  nextRewards(): {
    level: number;
    free: PassReward;
    premium: PassReward;
  } | null {
    if (this.level >= MAX_LEVEL) return null;
    const level = this.level + 1;
    return {
      level,
      free: passReward("free", level),
      premium: passReward("premium", level),
    };
  }

  addCaps(amount: number) {
    this.caps += Math.max(0, Math.floor(amount));
    this.changed();
  }

  addTickets(kind: CrateKind, n: number) {
    const add = Math.max(0, Math.floor(n));
    if (kind === "rare") this.rareTickets += add;
    else this.commonTickets += add;
    this.changed();
  }

  /** Adds XP, levelling up as it fills. Returns how many levels were gained. */
  addXp(amount: number): number {
    const before = this.level;
    this.xp += Math.max(0, Math.floor(amount));
    while (this.xp >= XP_PER_LEVEL && this.level < MAX_LEVEL) {
      this.xp -= XP_PER_LEVEL;
      this.level++;
    }
    if (this.level >= MAX_LEVEL) this.xp = 0;
    this.changed();
    return this.level - before;
  }

  setLevel(level: number) {
    this.level = Math.min(MAX_LEVEL, Math.max(1, Math.floor(level)));
    this.xp = 0;
    this.changed();
  }

  setPremium(on: boolean) {
    this.hasPremium = on;
    this.changed();
  }

  /** Claims the given rewards (skipping any that can't be claimed). */
  claim(list: { track: Track; level: number }[]): ClaimResult {
    const got: ClaimResult = { caps: 0, common: 0, rare: 0, skins: [] };
    for (const { track, level } of list) {
      if (!this.canClaim(track, level)) continue;
      this.claimed.add(claimKey(track, level));
      const r = passReward(track, level);
      if (r.type === "caps") got.caps += r.amount;
      else if (r.type === "ticket") {
        if (r.crate === "rare") got.rare += r.count;
        else got.common += r.count;
      } else got.skins.push(r.skinId);
    }
    // CAPS are left for the caller to add, so it can animate them in.
    this.commonTickets += got.common;
    this.rareTickets += got.rare;
    for (const id of got.skins) this.grantSkin(id, "pass", false);
    this.changed();
    return got;
  }

  /** Spends a ticket (unless `free`) and rolls. Null when out of tickets. */
  openCrate(kind: CrateKind, free = false): CrateOutcome | null {
    if (!free) {
      if (this.tickets(kind) <= 0) return null;
      if (kind === "rare") this.rareTickets--;
      else this.commonTickets--;
      this.changed();
    }
    return rollCrateOutcome(kind);
  }

  grantSkin(skinId: string, source: GrantSource, notify = true) {
    const cur = this.owned.get(skinId);
    this.owned.set(skinId, {
      count: (cur?.count ?? 0) + 1,
      hostGranted: (cur?.hostGranted ?? false) || source === "host",
    });
    if (notify) this.changed();
  }

  unlockAllSkins() {
    for (const s of TEST_SKINS) {
      if (!this.owned.has(s.id))
        this.owned.set(s.id, { count: 1, hostGranted: true });
    }
    this.changed();
  }

  reset() {
    this.level = 1;
    this.xp = 0;
    this.hasPremium = false;
    this.caps = 0;
    this.commonTickets = 0;
    this.rareTickets = 0;
    this.claimed.clear();
    this.owned.clear();
    this.dispatchEvent(new Event(TEST_STATE_RESET));
    this.changed();
  }
}

/** One sandbox per page load. */
export const testState = new BattlePassTestState();
