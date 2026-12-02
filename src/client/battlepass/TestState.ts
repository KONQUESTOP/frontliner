import type { Wallet } from "@openfront/shared/FrontlinerApiSchemas";
import {
  catalogExtra,
  extraUnlocked,
} from "@openfront/shared/FrontlinerCosmetics";
import {
  BONUS_PPM,
  BP_MAX_LEVEL,
  BP_XP_PER_LEVEL,
  crateBonusSkin,
  duplicateRefund,
  NOTHING_PPM,
  PASS_LEGENDARY_LEVEL,
  passPlutonium,
  trackDuplicatePlutonium,
  ROLL_RANGE,
  passReward as sharedPassReward,
  type PassReward as SharedPassReward,
} from "@openfront/shared/FrontlinerRewards";
import { isFrontlinerApi } from "../FrontlinerFlag";
import { CrateKind } from "./CrateArt";
import { registerSandboxOwnership } from "./SandboxOwnership";
import { skinPool, TEST_SKINS } from "./Skins";

// The battle pass state, in one of two modes:
//
// - Sandbox (dev build without FRONTLINER_API): everything lives in this
//   object only. Nothing is written to localStorage, cookies or any server,
//   so a reload starts over, and crates roll locally.
// - Remote (FRONTLINER_API set): a cache over the edge API
//   (docs/Frontliner-Cloudflare.md §5.2). refresh() reads the server's state,
//   claims and crate opens ask the server, and the server alone decides a
//   crate's outcome. The *Remote methods live in FrontlinerApi-backed code
//   below, loaded lazily so the sandbox never imports the API helpers.

export const MAX_LEVEL = BP_MAX_LEVEL;
export const XP_PER_LEVEL = BP_XP_PER_LEVEL;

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
  | {
      kind: "skin";
      skinId: string;
      /** Remote only: already owned, so the server refunded CAPS instead. */
      duplicate?: boolean;
      refundCaps?: number;
    };

export type Track = "free" | "premium";

export type PassReward = SharedPassReward;

/**
 * What each level pays on each track: the server's own table
 * (FrontlinerRewards.passReward). Normal levels pay CAPS, level 3 a common
 * skin, every 5th level a common ticket and levels 13, 25, 38 and 50 a rare
 * ticket. The Frontliner Pass pays the same schedule with more CAPS, two
 * tickets and its own level 3 common, and its level 50 pays the legendary.
 */
export function passReward(track: Track, level: number): PassReward {
  return sharedPassReward(track, level);
}

function randomUnit(): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0] / 2 ** 32;
}

/** The exact odds shown to players (FrontlinerRewards). No hidden weighting. */
export const NOTHING_CHANCE = NOTHING_PPM / ROLL_RANGE;
/** The 1% bonus band: the epic in a common crate, the legendary in a rare one. */
export const BONUS_CHANCE = BONUS_PPM / ROLL_RANGE;
/** @deprecated The bonus band is not always the legendary: use BONUS_CHANCE. */
export const LEGENDARY_CHANCE = BONUS_CHANCE;

/**
 * The crate odds, exactly as shown: 50% nothing, 1% the crate's bonus skin
 * (a common crate the epic, a rare crate the legendary), and 49% one skin
 * picked evenly from the crate's own pool (common crates drop common skins,
 * rare crates rare ones). The opening animation's teasing is purely visual
 * and never changes this result.
 */
export function rollCrateOutcome(
  kind: CrateKind,
  rand: () => number = randomUnit,
): CrateOutcome {
  const r = rand();
  if (r < NOTHING_CHANCE) return { kind: "nothing" };
  if (r < NOTHING_CHANCE + BONUS_CHANCE)
    return { kind: "skin", skinId: crateBonusSkin(kind) };
  const pool = skinPool(kind);
  const skin =
    pool[Math.min(pool.length - 1, Math.floor(rand() * pool.length))];
  return { kind: "skin", skinId: skin.id };
}

export const TEST_STATE_CHANGED = "bp-test-state-changed";
/** Fired by reset(), before TEST_STATE_CHANGED, so other sandboxes that
 * grant into this collection (the ranked tracks) can drop their claim marks. */
export const TEST_STATE_RESET = "bp-test-state-reset";
/** Remote mode: fired when refresh() replaced the state with the server's. */
export const TEST_STATE_SYNCED = "bp-test-state-synced";

/** Remote mode: why a server call did not go through (a server error code). */
export type RemoteFailure = { error: string };

export interface ClaimResult {
  caps: number;
  common: number;
  rare: number;
  /**
   * Plutonium the claim paid: the levels' (passPlutonium), any earlier
   * claimed level's still owed, and duplicate skins' (their store price).
   */
  plutonium: number;
  skins: string[];
  /**
   * Those of `skins` that were already owned and paid their store price in
   * Plutonium (the level 50 legendary).
   */
  duplicates: string[];
  /**
   * Those of `skins` that were already owned and paid the crate duplicate
   * refund in CAPS instead, counted in `caps` (the level 3 commons).
   */
  refunded: string[];
}

const claimKey = (track: Track, level: number) => `${track}:${level}`;

export class BattlePassTestState extends EventTarget {
  /** True when this is a cache over the edge API rather than a sandbox. */
  readonly remote = isFrontlinerApi();
  /** Remote mode: the last refresh() reached the server with a session. */
  loaded = false;
  /** Remote mode: the last refresh() found no signed-in account. */
  signedOut = false;
  /** Remote mode: this account's public id (the admin grant target). */
  publicId: string | null = null;
  level = 1;
  /** XP into the current level, 0..XP_PER_LEVEL-1. */
  xp = 0;
  hasPremium = false;
  caps = 0;
  /** The earn-only store currency some pass levels pay. */
  plutonium = 0;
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
    const got: ClaimResult = {
      caps: 0,
      common: 0,
      rare: 0,
      plutonium: 0,
      skins: [],
      duplicates: [],
      refunded: [],
    };
    for (const { track, level } of list) {
      if (!this.canClaim(track, level)) continue;
      this.claimed.add(claimKey(track, level));
      const r = passReward(track, level);
      got.plutonium += passPlutonium(track, level);
      if (r.type === "caps") got.caps += r.amount;
      else if (r.type === "ticket") {
        if (r.crate === "rare") got.rare += r.count;
        else got.common += r.count;
      } else {
        got.skins.push(r.skinId);
        // As the server does: an owned level 50 skin also pays its price, an
        // owned level 3 common the crate duplicate refund in CAPS.
        if (this.owned.has(r.skinId)) {
          if (level === PASS_LEGENDARY_LEVEL) {
            got.duplicates.push(r.skinId);
            got.plutonium += trackDuplicatePlutonium(r.skinId);
          } else {
            got.refunded.push(r.skinId);
            got.caps += duplicateRefund(r.skinId);
          }
        }
      }
    }
    // CAPS are left for the caller to add, so it can animate them in.
    this.commonTickets += got.common;
    this.rareTickets += got.rare;
    this.plutonium += got.plutonium;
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

  /** Sandbox: Plutonium a ranked claim paid. */
  addPlutonium(amount: number) {
    if (amount <= 0) return;
    this.plutonium += amount;
    this.changed();
  }

  /** Whether the collection holds this skin. */
  ownsSkin(skinId: string): boolean {
    return this.owned.has(skinId);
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

  // --- Remote mode (FRONTLINER_API) -------------------------------------------

  private applyWallet(w: Wallet) {
    this.caps = w.caps;
    this.commonTickets = w.commonTickets;
    this.rareTickets = w.rareTickets;
    this.plutonium = w.plutonium;
  }

  /** Remote: tickets only, so CAPS can be animated in by the caller. */
  applyTickets(w: Wallet) {
    this.commonTickets = w.commonTickets;
    this.rareTickets = w.rareTickets;
    this.changed();
  }

  /**
   * Remote: replaces everything with the server's state (level, XP, pass,
   * claims, wallet and owned skins). Resolves false when signed out or the
   * server could not be reached; the previous state is then kept.
   */
  async refresh(): Promise<boolean> {
    if (!this.remote) return true;
    const api = await import("../FrontlinerApi");
    const [bp, owned] = await Promise.all([
      api.fetchBattlePass(),
      api.fetchOwnedSkins(),
    ]);
    if (!bp.ok) {
      this.signedOut = bp.code === "signed_out" || bp.status === 401;
      this.changed();
      return false;
    }
    const d = bp.data;
    this.signedOut = false;
    this.loaded = true;
    this.level = Math.min(MAX_LEVEL, d.level);
    this.xp = d.xp;
    this.hasPremium = d.premium;
    this.caps = d.caps;
    this.commonTickets = d.tickets.common;
    this.rareTickets = d.tickets.rare;
    this.plutonium = d.plutonium;
    this.claimed.clear();
    for (const c of d.claimed) this.claimed.add(claimKey(c.track, c.level));
    if (owned) {
      this.publicId = owned.publicId;
      this.owned.clear();
      for (const id of owned.skins)
        this.owned.set(id, { count: 1, hostGranted: false });
    }
    this.dispatchEvent(new Event(TEST_STATE_SYNCED));
    this.changed();
    return true;
  }

  /**
   * Remote: claims on the server. Marks the levels claimed and the tickets
   * granted; CAPS are returned for the caller to animate in (the wallet's
   * CAPS minus the grant are applied now).
   */
  async claimRemote(
    list: { track: Track; level: number }[],
  ): Promise<ClaimResult | RemoteFailure> {
    const items = list.filter((i) => this.canClaim(i.track, i.level));
    if (items.length === 0)
      return {
        caps: 0,
        common: 0,
        rare: 0,
        plutonium: 0,
        skins: [],
        duplicates: [],
        refunded: [],
      };
    const api = await import("../FrontlinerApi");
    const res = await api.claimBattlePass(items);
    if (!res.ok) return { error: res.code };
    for (const i of items) this.claimed.add(claimKey(i.track, i.level));
    const g = res.data.granted;
    this.applyWallet(res.data.wallet);
    this.caps = Math.max(0, res.data.wallet.caps - g.caps);
    this.changed();
    const skins = g.skins ?? [];
    for (const id of skins) {
      const cur = this.owned.get(id);
      this.owned.set(id, {
        count: (cur?.count ?? 0) + 1,
        hostGranted: cur?.hostGranted ?? false,
      });
    }
    if (skins.length) this.changed();
    return {
      caps: g.caps,
      common: g.commonTickets,
      rare: g.rareTickets,
      plutonium: g.plutonium,
      skins,
      duplicates: g.duplicates ?? [],
      refunded: g.refunded ?? [],
    };
  }

  /**
   * Remote: asks the server to open a crate (one ticket). The server rolls;
   * this only returns its result. The ticket count updates now; the wallet's
   * CAPS (a duplicate refund) and the skin land when the reveal is collected
   * (collectRemote). `requestId` makes a retry return the same result.
   */
  async openCrateRemote(
    kind: CrateKind,
    requestId: string = crypto.randomUUID(),
  ): Promise<{ outcome: CrateOutcome; wallet: Wallet } | RemoteFailure> {
    const api = await import("../FrontlinerApi");
    const res = await api.openCrateRemote(kind, requestId);
    if (!res.ok) {
      // Another tab may have spent the ticket: show the server's count.
      if (res.code === "no_ticket") void this.refresh();
      return { error: res.code };
    }
    this.applyTickets(res.data.wallet);
    return { outcome: res.data.outcome, wallet: res.data.wallet };
  }

  /** Remote: the revealed crate result is now shown in the collection. */
  collectRemote(outcome: CrateOutcome) {
    if (outcome.kind === "skin" && !this.owned.has(outcome.skinId))
      this.owned.set(outcome.skinId, { count: 1, hostGranted: false });
    this.changed();
  }

  reset() {
    this.level = 1;
    this.xp = 0;
    this.hasPremium = false;
    this.caps = 0;
    this.plutonium = 0;
    this.commonTickets = 0;
    this.rareTickets = 0;
    this.claimed.clear();
    this.owned.clear();
    this.dispatchEvent(new Event(TEST_STATE_RESET));
    this.changed();
  }
}

/** One per page load: the sandbox, or the API cache when FRONTLINER_API is set. */
export const testState = new BattlePassTestState();

// What Cosmetics.ts (the in-game join refs) may treat as owned in the dev
// sandbox: only what this collection holds, as the Inventory shows it.
registerSandboxOwnership({
  skin: (id) => testState.owned.has(id),
  extra: (kind, id) => {
    const e = catalogExtra(kind, id);
    return (
      e !== undefined &&
      extraUnlocked(e, {
        passLevel: testState.level,
        passPremium: testState.hasPremium,
        rankedLevel: 0,
        ownedSkins: [...testState.owned.keys()],
      })
    );
  },
});
