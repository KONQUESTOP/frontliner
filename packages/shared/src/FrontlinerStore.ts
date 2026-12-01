// The Frontliner store: skin prices and the daily rotation. Pure, so the edge
// (the authority: edge/src/core/economy/store.ts) and the tests share it.
//
// Every UTC day the store offers the same six skins to everyone:
//   3 commons, 2 rares, and 1 slot that is the epic or (1 day in 3) the
//   legendary.
// Each is sold for Plutonium (STORE_PRICES). Two of the commons and one of the
// rares can also be bought with CAPS; the epic and the legendary only with
// Plutonium. The ranked-only commons are never offered (storeEligibleSkins).
//
// The rotation is a pure function of (seed, UTC day): the edge passes its
// STORE_ROTATION_SEED (or DEFAULT_STORE_ROTATION_SEED). Plutonium has no
// real-money source anywhere (FrontlinerRewards.ts lists where it is earned).

import {
  catalogSkin,
  type SkinRarity,
  storeEligibleSkins,
} from "./FrontlinerCatalog";

export type StoreCurrency = "plutonium" | "caps";
export const STORE_CURRENCIES = ["plutonium", "caps"] as const;

/** Plutonium price by rarity. */
export const STORE_PRICES: Readonly<Record<SkinRarity, number>> = {
  common: 75,
  rare: 100,
  epic: 250,
  legendary: 600,
};

/** CAPS price for the offers that also take CAPS (common and rare only). */
export const STORE_CAPS_PRICES: Readonly<Record<"common" | "rare", number>> = {
  common: 3_000,
  rare: 9_000,
};

export const STORE_COMMON_OFFERS = 3;
export const STORE_RARE_OFFERS = 2;
/** How many of the day's commons / rares also take CAPS. */
export const STORE_CAPS_COMMONS = 2;
export const STORE_CAPS_RARES = 1;
/** The chance that the top slot is the legendary rather than the epic. */
export const STORE_LEGENDARY_SLOT_CHANCE = 1 / 3;
export const STORE_OFFERS_PER_DAY = STORE_COMMON_OFFERS + STORE_RARE_OFFERS + 1;

/** Used when the edge has no STORE_ROTATION_SEED of its own. */
export const DEFAULT_STORE_ROTATION_SEED = "frontliner-store-rotation-v1";

const DAY_MS = 86_400_000;

export interface StoreOffer {
  skinId: string;
  rarity: SkinRarity;
  /** The Plutonium price. Every offer takes Plutonium. */
  plutonium: number;
  /** The CAPS price, or null when this offer is Plutonium only. */
  caps: number | null;
}

export interface StoreRotation {
  /** UTC day number (days since the epoch). */
  day: number;
  /** When this rotation started and when the next one starts (ms). */
  startsAt: number;
  endsAt: number;
  offers: StoreOffer[];
}

/** The UTC day number of `nowMs`. */
export function storeDay(nowMs: number): number {
  return Math.floor(nowMs / DAY_MS);
}

/** cyrb128: four 32-bit words from a string (seeds sfc32). */
function cyrb128(str: string): [number, number, number, number] {
  let h1 = 1779033703;
  let h2 = 3144134277;
  let h3 = 1013904242;
  let h4 = 2773480762;
  for (let i = 0; i < str.length; i++) {
    const k = str.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4;
  h2 ^= h1;
  h3 ^= h1;
  h4 ^= h1;
  return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
}

/** sfc32: a small, fast, well-mixed 32-bit generator. */
function sfc32(seed: [number, number, number, number]): () => number {
  let [a, b, c, d] = seed;
  const next = () => {
    a |= 0;
    b |= 0;
    c |= 0;
    d |= 0;
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return t >>> 0;
  };
  // Discard the first outputs, as the generator's authors recommend.
  for (let i = 0; i < 15; i++) next();
  return next;
}

/** `n` items of `list` in a seeded random order (partial Fisher-Yates). */
function pick<T>(list: readonly T[], n: number, next: () => number): T[] {
  const a = [...list];
  const k = Math.min(n, a.length);
  for (let i = 0; i < k; i++) {
    // Rejection sampling: no modulo bias.
    const range = a.length - i;
    const limit = 0x1_0000_0000 - (0x1_0000_0000 % range);
    let r = next();
    while (r >= limit) r = next();
    const j = i + (r % range);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, k);
}

function offer(skinId: string, rarity: SkinRarity, caps: boolean): StoreOffer {
  return {
    skinId,
    rarity,
    plutonium: STORE_PRICES[rarity],
    caps:
      caps && (rarity === "common" || rarity === "rare")
        ? STORE_CAPS_PRICES[rarity]
        : null,
  };
}

/**
 * The rotation of UTC day `day`: the same for every player, a pure function
 * of the seed and the day. Offers are ordered commons, rares, then the top
 * slot; within a rarity, in catalog order.
 */
export function storeRotation(day: number, seed: string): StoreRotation {
  if (!Number.isInteger(day) || day < 0)
    throw new RangeError(`store day: ${day}`);
  const next = sfc32(cyrb128(`${seed}|${day}`));
  const byCatalog = (rarity: SkinRarity) => storeEligibleSkins(rarity);
  const order = (ids: string[], rarity: SkinRarity) => {
    const pos = new Map(byCatalog(rarity).map((s, i) => [s.id, i]));
    return ids.sort((x, y) => pos.get(x)! - pos.get(y)!);
  };

  const commons = pick(
    byCatalog("common").map((s) => s.id),
    STORE_COMMON_OFFERS,
    next,
  );
  const rares = pick(
    byCatalog("rare").map((s) => s.id),
    STORE_RARE_OFFERS,
    next,
  );
  const capsCommons = new Set(pick(commons, STORE_CAPS_COMMONS, next));
  const capsRares = new Set(pick(rares, STORE_CAPS_RARES, next));
  const topRarity: SkinRarity =
    next() / 0x1_0000_0000 < STORE_LEGENDARY_SLOT_CHANCE ? "legendary" : "epic";
  const top = pick(
    byCatalog(topRarity).map((s) => s.id),
    1,
    next,
  );

  const offers: StoreOffer[] = [
    ...order(commons, "common").map((id) =>
      offer(id, "common", capsCommons.has(id)),
    ),
    ...order(rares, "rare").map((id) => offer(id, "rare", capsRares.has(id))),
    ...top.map((id) => offer(id, topRarity, false)),
  ];
  return {
    day,
    startsAt: day * DAY_MS,
    endsAt: (day + 1) * DAY_MS,
    offers,
  };
}

/** The offer for `skinId` in `rotation`, or undefined. */
export function findOffer(
  rotation: StoreRotation,
  skinId: string,
): StoreOffer | undefined {
  return rotation.offers.find((o) => o.skinId === skinId);
}

/** The price of `offer` in `currency`, or null when it does not take it. */
export function offerPrice(
  offer: StoreOffer,
  currency: StoreCurrency,
): number | null {
  return currency === "plutonium" ? offer.plutonium : offer.caps;
}

/** True when `skinId` is a skin the store could ever sell. */
export function isStoreSkin(skinId: string): boolean {
  const s = catalogSkin(skinId);
  return s !== undefined && s.active && !s.rankedOnly && !s.exclusive;
}
