// Frontliner reward tables and crate rules. Pure: no I/O, no globals except the
// optional default random source. The edge is the authority (it grants from
// these); the client imports the same functions to display what a level pays.
//
// Ported 1:1 from the dev sandboxes:
//   passReward   <- src/client/battlepass/TestState.ts passReward
//   rankedReward <- src/client/ranked/RankedProgress.ts rankedReward
// edge/test/node/rewardsParity.test.ts checks both against the client at
// levels 1..100, and the crate odds over 10^6 seeded rolls.
//
// Skin sources (edge/test/node/skinSources.test.ts enumerates them):
//   epic      ONLY rankedReward(RANKED_MAX_LEVEL) and the BONUS_PPM band of
//             a COMMON crate
//   legendary ONLY passReward("premium", PASS_LEGENDARY_LEVEL) and the
//             BONUS_PPM band of a RARE crate
// Crates otherwise drop only their own rarity (common or rare). The daily
// store (FrontlinerStore.ts) sells skins for Plutonium or CAPS. The admin
// grant tool is an operator tool outside these rules.
//
// Crate tickets come ONLY from the battle pass tracks (passReward): ranked,
// the store, game ingest and new accounts never grant one (the admin grant
// tool can, as an operator tool). Plutonium has no real-money source: it is
// earned on a few pass levels (passPlutonium), every 25th ranked level
// (rankedPlutonium) and from admin grants (tournament prizes).

import {
  type CatalogSkin,
  type CrateKind,
  cratePoolSkins,
  EPIC_SKIN_ID,
  LEGENDARY_SKIN_ID,
  RANKED_EPIC_SKIN_ID,
  type SkinRarity,
  catalogSkin,
} from "./FrontlinerCatalog";
import { STORE_PRICES } from "./FrontlinerStore";

// --- Battle pass -------------------------------------------------------------

export type PassTrack = "free" | "premium";
export const PASS_TRACKS = ["free", "premium"] as const;

export const BP_MAX_LEVEL = 100;
/** The Frontliner Pass (premium track) level that pays the legendary skin. */
export const PASS_LEGENDARY_LEVEL = 100;
export const BP_XP_PER_LEVEL = 1000;
/** Battle-pass XP one account can earn per UTC day. */
export const BP_DAILY_XP_CAP = 1500;
/** Battle-pass XP for finishing a game, and for winning one. */
export const BP_XP_PER_GAME = 100;
export const BP_XP_PER_WIN = 300;

export type PassReward =
  | { type: "caps"; amount: number }
  | { type: "ticket"; crate: CrateKind; count: number }
  | { type: "skin"; skinId: string };

/**
 * What each level pays on each track: CAPS on normal levels, a common ticket
 * every 10th level and a rare ticket every 25th (25, 50, 75 and 100 are rare,
 * not common). Premium pays 150 CAPS instead of 50 and two tickets instead of
 * one, and its level 100 pays the legendary skin. The free track never pays
 * a skin.
 */
export function passReward(track: PassTrack, level: number): PassReward {
  const premium = track === "premium";
  if (premium && level === PASS_LEGENDARY_LEVEL)
    return { type: "skin", skinId: LEGENDARY_SKIN_ID };
  const tickets = premium ? 2 : 1;
  if (level % 25 === 0)
    return { type: "ticket", crate: "rare", count: tickets };
  if (level % 10 === 0)
    return { type: "ticket", crate: "common", count: tickets };
  return { type: "caps", amount: premium ? 150 : 50 };
}

/**
 * Free Pass levels that also pay Plutonium, on top of their CAPS: the 5s that
 * are not ticket levels. 50 Plutonium over the season.
 */
const FREE_PLUTONIUM: Readonly<Record<number, number>> = {
  5: 5,
  15: 5,
  35: 5,
  45: 10,
  55: 5,
  65: 5,
  85: 5,
  95: 10,
};

/**
 * Frontliner Pass levels that also pay Plutonium: 25 on the same eight levels
 * as the free track, 20 on every level ending in 8. 400 over the season, so
 * both tracks together (450) buy two rares and the epic (2 x 100 + 250).
 */
function premiumPlutonium(level: number): number {
  if (FREE_PLUTONIUM[level] !== undefined) return 25;
  if (level % 10 === 8) return 20;
  return 0;
}

/**
 * The Plutonium a pass level pays, in addition to its passReward (0 on most
 * levels). Never on ticket levels or the level 100 skin.
 */
export function passPlutonium(track: PassTrack, level: number): number {
  if (!Number.isInteger(level) || level < 1 || level > BP_MAX_LEVEL) return 0;
  return track === "premium"
    ? premiumPlutonium(level)
    : (FREE_PLUTONIUM[level] ?? 0);
}

/** Plutonium a whole season of one track pays. */
export function seasonPlutonium(track: PassTrack): number {
  let sum = 0;
  for (let level = 1; level <= BP_MAX_LEVEL; level++)
    sum += passPlutonium(track, level);
  return sum;
}

/**
 * The same reward as wallet deltas plus the skin it grants (or null), with
 * the level's Plutonium.
 */
export function passRewardDelta(
  track: PassTrack,
  level: number,
): {
  caps: number;
  common: number;
  rare: number;
  plutonium: number;
  skin: string | null;
} {
  const r = passReward(track, level);
  const plutonium = passPlutonium(track, level);
  if (r.type === "caps")
    return { caps: r.amount, common: 0, rare: 0, plutonium, skin: null };
  if (r.type === "skin")
    return { caps: 0, common: 0, rare: 0, plutonium, skin: r.skinId };
  return r.crate === "rare"
    ? { caps: 0, common: 0, rare: r.count, plutonium, skin: null }
    : { caps: 0, common: r.count, rare: 0, plutonium, skin: null };
}

/**
 * The level a total XP reaches. A new account is level 1 with 0 XP, as in the
 * client sandbox (whose level-1 rewards are claimable at once), and every
 * `xpPerLevel` XP adds a level up to `maxLevel`.
 */
export function levelForXp(
  totalXp: number,
  xpPerLevel: number,
  maxLevel: number,
): number {
  const xp = Math.max(0, Math.floor(totalXp));
  return Math.min(maxLevel, 1 + Math.floor(xp / xpPerLevel));
}

/** XP into the current level (0 at the max level), as the client shows it. */
export function xpIntoLevel(
  totalXp: number,
  xpPerLevel: number,
  maxLevel: number,
): number {
  const level = levelForXp(totalXp, xpPerLevel, maxLevel);
  if (level >= maxLevel) return 0;
  return Math.max(0, Math.floor(totalXp)) - (level - 1) * xpPerLevel;
}

/**
 * Battle-pass XP for one ingested game, before the daily cap: a flat
 * BP_XP_PER_GAME for playing, BP_XP_PER_WIN for winning (instead of, not on
 * top of), whatever the length (owner's rule, 2026-11-30). Private lobbies
 * earn half (rounded down). `durationS` is kept for the callers.
 */
export function gameBattlePassXp(args: {
  won: boolean;
  durationS: number;
  privateLobby: boolean;
}): number {
  const base = args.won ? BP_XP_PER_WIN : BP_XP_PER_GAME;
  return args.privateLobby ? Math.floor(base / 2) : base;
}

/** How much of `xp` fits under the daily cap after `alreadyToday`. */
export function capDailyXp(xp: number, alreadyToday: number): number {
  return Math.max(0, Math.min(xp, BP_DAILY_XP_CAP - alreadyToday));
}

/** The UTC day number (days since the epoch) that `xp_day` stores. */
export function utcDay(nowMs: number): number {
  return Math.floor(nowMs / 86_400_000);
}

// --- Ranked progression -------------------------------------------------------
// One shared track: 1v1 and 2v2 ranked games both add XP to it. Ratings stay
// per mode; only the progression and its rewards are shared.

export const RANKED_MAX_LEVEL = 100;
export const RANKED_XP_PER_LEVEL = 1000;
export const RANKED_CAPS_NORMAL = 25;
export const RANKED_CAPS_MILESTONE = 100;
/** Plutonium every RANKED_PLUTONIUM_EVERY-th ranked level pays, on top. */
export const RANKED_PLUTONIUM = 25;
export const RANKED_PLUTONIUM_EVERY = 25;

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

export type RankedReward =
  | { type: "caps"; amount: number }
  | { type: "skin"; skinId: string };

/**
 * What each ranked level pays: 25 CAPS, 100 on every 5th
 * level, a common skin every 10th (levels 10..90) and the epic at 100.
 */
export function rankedReward(level: number): RankedReward {
  if (level === RANKED_MAX_LEVEL)
    return { type: "skin", skinId: RANKED_EPIC_SKIN_ID };
  if (level % 10 === 0)
    return { type: "skin", skinId: RANKED_COMMON_SKINS[level / 10 - 1] };
  if (level % 5 === 0) return { type: "caps", amount: RANKED_CAPS_MILESTONE };
  return { type: "caps", amount: RANKED_CAPS_NORMAL };
}

/**
 * The Plutonium a ranked level pays in addition to its rankedReward: 25 at
 * levels 25, 50, 75 and 100 (100 over the whole track).
 */
export function rankedPlutonium(level: number): number {
  if (!Number.isInteger(level) || level < 1 || level > RANKED_MAX_LEVEL)
    return 0;
  return level % RANKED_PLUTONIUM_EVERY === 0 ? RANKED_PLUTONIUM : 0;
}

export function rankedLevelForXp(totalXp: number): number {
  return levelForXp(totalXp, RANKED_XP_PER_LEVEL, RANKED_MAX_LEVEL);
}

/** Ranked XP for one matchmade game: 300 win / 100 loss, +50 at 5+ minutes. */
export function gameRankedXp(args: {
  won: boolean;
  durationS: number;
}): number {
  return (args.won ? 300 : 100) + (args.durationS >= 300 ? 50 : 0);
}

// --- Crates -------------------------------------------------------------------

/** Rolls are uniform integers in [0, ROLL_RANGE). */
export const ROLL_RANGE = 1_000_000;
/** rollPpm below this: nothing. */
export const NOTHING_PPM = 500_000;
/**
 * rollPpm in [NOTHING_PPM, NOTHING_PPM + BONUS_PPM): the crate's bonus skin,
 * the epic from a common crate, the legendary from a rare one.
 */
export const BONUS_PPM = 10_000;

/** The skin a crate's 1% bonus band drops (crateBonusSkin) and its rarity. */
export const CRATE_BONUS: Readonly<
  Record<CrateKind, { skinId: string; rarity: "epic" | "legendary" }>
> = {
  common: { skinId: EPIC_SKIN_ID, rarity: "epic" },
  rare: { skinId: LEGENDARY_SKIN_ID, rarity: "legendary" },
};

export function crateBonusSkin(kind: CrateKind): string {
  return CRATE_BONUS[kind].skinId;
}

/** The odds as shown to players, the same for both crates. No hidden weighting. */
export const CRATE_ODDS = {
  nothing: NOTHING_PPM / ROLL_RANGE,
  /** The bonus band: epic (common crate) or legendary (rare crate). */
  bonus: BONUS_PPM / ROLL_RANGE,
  sameRarity: (ROLL_RANGE - NOTHING_PPM - BONUS_PPM) / ROLL_RANGE,
} as const;

/** "50%", "49%", "1%": the odds as the crate cards print them. */
export function oddsPercent(p: number): string {
  return `${Math.round(p * 1000) / 10}%`;
}

/** CAPS refunded for a duplicate, by the rarity of the skin dropped. */
export const DUPLICATE_REFUND_CAPS: Readonly<Record<SkinRarity, number>> = {
  common: 25,
  rare: 100,
  epic: 100,
  legendary: 100,
};

// The catalog is a frozen const, so each crate's pool is computed once (a roll
// is on the hot path of the 10^6-roll parity test and of every open).
const POOLS: Readonly<Record<CrateKind, readonly CatalogSkin[]>> = {
  common: cratePoolSkins("common"),
  rare: cratePoolSkins("rare"),
};

export type CrateRoll =
  | { kind: "nothing" }
  | { kind: "skin"; skinId: string; rarity: SkinRarity };

/**
 * The crate rule: below 50% nothing, the next 1% the crate's bonus skin (a
 * common crate the epic, a rare crate the legendary), otherwise
 * `pool[pickInt % pool.length]` from the crate's own-rarity pool (ranked-only
 * skins excluded). `pickInt` must be uniform over a multiple of the pool size
 * (see uniformInt) for the pick to be even.
 */
export function rollCrateOutcome(
  kind: CrateKind,
  rollPpm: number,
  pickInt: number,
): CrateRoll {
  if (!Number.isInteger(rollPpm) || rollPpm < 0 || rollPpm >= ROLL_RANGE) {
    throw new RangeError(`rollPpm out of range: ${rollPpm}`);
  }
  if (rollPpm < NOTHING_PPM) return { kind: "nothing" };
  if (rollPpm < NOTHING_PPM + BONUS_PPM) {
    const bonus = CRATE_BONUS[kind];
    return { kind: "skin", skinId: bonus.skinId, rarity: bonus.rarity };
  }
  const pool = POOLS[kind];
  const picked: CatalogSkin = pool[Math.abs(Math.floor(pickInt)) % pool.length];
  return { kind: "skin", skinId: picked.id, rarity: picked.rarity };
}

/**
 * Plutonium a reward track pays instead when its skin (the Frontliner Pass
 * level 100 legendary, the ranked level 100 epic) is already owned, e.g.
 * bought in the store or pulled from a crate first: the skin's store price,
 * so the capstone is never worth nothing. The skin still lands (count + 1),
 * as a crate duplicate does.
 */
export function trackDuplicatePlutonium(skinId: string): number {
  const s = catalogSkin(skinId);
  return s ? STORE_PRICES[s.rarity] : 0;
}

export function duplicateRefund(skinId: string): number {
  const s = catalogSkin(skinId);
  return s ? DUPLICATE_REFUND_CAPS[s.rarity] : 0;
}

/** Fills a Uint32Array with uniform random words. */
export type RandomWords = (buf: Uint32Array<ArrayBuffer>) => void;

const cryptoWords: RandomWords = (buf) => {
  crypto.getRandomValues(buf);
};

/**
 * A uniform integer in [0, n) by rejection sampling over 32-bit words, so
 * there is no modulo bias. n must be in 1..2^32.
 */
export function uniformInt(
  n: number,
  words: RandomWords = cryptoWords,
): number {
  if (!Number.isInteger(n) || n < 1 || n > 0x1_0000_0000) {
    throw new RangeError(`uniformInt range: ${n}`);
  }
  const limit = 0x1_0000_0000 - (0x1_0000_0000 % n); // largest multiple of n
  const buf = new Uint32Array(1);
  for (;;) {
    words(buf);
    if (buf[0] < limit) return buf[0] % n;
  }
}

/** One crate's random draws: rollPpm in [0, 10^6), pickInt in [0, pool). */
export function drawCrateRandoms(
  kind: CrateKind,
  words: RandomWords = cryptoWords,
): { rollPpm: number; pickInt: number } {
  return {
    rollPpm: uniformInt(ROLL_RANGE, words),
    pickInt: uniformInt(POOLS[kind].length, words),
  };
}
