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
//   epic      ONLY rankedReward(RANKED_MAX_LEVEL)
//   legendary ONLY passReward("premium", PASS_LEGENDARY_LEVEL) and the
//             LEGENDARY_PPM band of rollCrateOutcome
// Crates otherwise drop only their own rarity (common or rare). The admin
// grant tool is an operator tool outside these rules.

import {
  type CatalogSkin,
  type CrateKind,
  cratePoolSkins,
  LEGENDARY_SKIN_ID,
  RANKED_EPIC_SKIN_ID,
  type SkinRarity,
  catalogSkin,
} from "./FrontlinerCatalog";

// --- Battle pass -------------------------------------------------------------

export type PassTrack = "free" | "premium";
export const PASS_TRACKS = ["free", "premium"] as const;

export const BP_MAX_LEVEL = 100;
/** The Frontliner Pass (premium track) level that pays the legendary skin. */
export const PASS_LEGENDARY_LEVEL = 100;
export const BP_XP_PER_LEVEL = 1000;
/** Battle-pass XP one account can earn per UTC day. */
export const BP_DAILY_XP_CAP = 1500;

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

/** The same reward as wallet deltas plus the skin it grants (or null). */
export function passRewardDelta(
  track: PassTrack,
  level: number,
): { caps: number; common: number; rare: number; skin: string | null } {
  const r = passReward(track, level);
  if (r.type === "caps")
    return { caps: r.amount, common: 0, rare: 0, skin: null };
  if (r.type === "skin") return { caps: 0, common: 0, rare: 0, skin: r.skinId };
  return r.crate === "rare"
    ? { caps: 0, common: 0, rare: r.count, skin: null }
    : { caps: 0, common: r.count, rare: 0, skin: null };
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
 * Battle-pass XP for one ingested game, before the daily cap: 100 for
 * playing, +150 for a win, +10 per full minute up to +100. Private lobbies
 * earn half (rounded down).
 */
export function gameBattlePassXp(args: {
  won: boolean;
  durationS: number;
  privateLobby: boolean;
}): number {
  const minutes = Math.floor(Math.max(0, args.durationS) / 60);
  const base = 100 + (args.won ? 150 : 0) + Math.min(10 * minutes, 100);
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
/** rollPpm in [NOTHING_PPM, NOTHING_PPM + LEGENDARY_PPM): the legendary. */
export const LEGENDARY_PPM = 10_000;

/** The odds as shown to players. No hidden weighting anywhere. */
export const CRATE_ODDS = {
  nothing: NOTHING_PPM / ROLL_RANGE,
  legendary: LEGENDARY_PPM / ROLL_RANGE,
  sameRarity: (ROLL_RANGE - NOTHING_PPM - LEGENDARY_PPM) / ROLL_RANGE,
} as const;

/** CAPS refunded for a duplicate, by the rarity of the skin dropped. */
export const DUPLICATE_REFUND_CAPS: Readonly<Record<SkinRarity, number>> = {
  common: 25,
  rare: 100,
  epic: 100,
  legendary: 100,
};

export type CrateRoll =
  | { kind: "nothing" }
  | { kind: "skin"; skinId: string; rarity: SkinRarity };

/**
 * The crate rule: below 50% nothing, the next 1% the legendary, otherwise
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
  if (rollPpm < NOTHING_PPM + LEGENDARY_PPM) {
    return { kind: "skin", skinId: LEGENDARY_SKIN_ID, rarity: "legendary" };
  }
  const pool = cratePoolSkins(kind);
  const picked: CatalogSkin = pool[Math.abs(Math.floor(pickInt)) % pool.length];
  return { kind: "skin", skinId: picked.id, rarity: picked.rarity };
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
    pickInt: uniformInt(cratePoolSkins(kind).length, words),
  };
}
