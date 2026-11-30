import {
  type CrateKind,
  cratePoolSkins,
} from "@openfront/shared/FrontlinerCatalog";
import {
  type CatalogExtra,
  FRONTLINER_EXTRAS,
} from "@openfront/shared/FrontlinerCosmetics";
import {
  BP_DAILY_XP_CAP,
  BP_MAX_LEVEL,
  BP_XP_PER_LEVEL,
  CRATE_BONUS,
  CRATE_ODDS,
  gameBattlePassXp,
  passPlutonium,
  passReward,
  type PassReward,
  type PassTrack,
} from "@openfront/shared/FrontlinerRewards";

// What this season's Battle Pass and crates offer, derived from the same
// tables the edge grants from (FrontlinerRewards.ts, FrontlinerCatalog.ts), so
// the Collection tab and the explainer can never disagree with the server.
// Pure: no DOM, no state; edge/test/node/seasonOffer.test.ts checks it.

/** A cosmetic one pass track pays at one level. */
export interface PassCosmetic {
  level: number;
  skinId: string;
}

/** A ticket one pass track pays at one level. */
export interface PassMilestone {
  level: number;
  crate: CrateKind;
  count: number;
}

/**
 * The flags, crowns and bomb effects a pass track unlocks, by level
 * (FrontlinerCosmetics.ts). Owned while the track's level is reached, so
 * there is nothing to claim.
 */
export function passExtras(track: PassTrack): CatalogExtra[] {
  const premium = track === "premium";
  return FRONTLINER_EXTRAS.filter(
    (e) => e.source.type === "pass" && e.source.premium === premium,
  ).sort((a, b) => extraLevel(a) - extraLevel(b));
}

/** The pass level of a pass item (0 for any other source). */
export function extraLevel(e: CatalogExtra): number {
  return e.source.type === "pass" ? e.source.level : 0;
}

// The catalog is a frozen const: index each track's items by level once (the
// reward track asks for all 200 tiles on every render).
const EXTRAS_BY_LEVEL = new Map<string, CatalogExtra[]>();
for (const track of ["free", "premium"] as const)
  for (const e of passExtras(track)) {
    const key = `${track}:${extraLevel(e)}`;
    EXTRAS_BY_LEVEL.set(key, [...(EXTRAS_BY_LEVEL.get(key) ?? []), e]);
  }

/** The items a pass track unlocks at exactly this level. */
export function passExtrasAt(
  track: PassTrack,
  level: number,
): readonly CatalogExtra[] {
  return EXTRAS_BY_LEVEL.get(`${track}:${level}`) ?? [];
}

export interface PassOffer {
  track: PassTrack;
  cosmetics: PassCosmetic[];
  /** Flags, crowns and bomb effects, by level. */
  extras: CatalogExtra[];
  milestones: PassMilestone[];
  /** CAPS over the whole track, and on how many levels. */
  capsTotal: number;
  capsLevels: number;
  /** Plutonium over the whole track (on top of those levels' rewards). */
  plutoniumTotal: number;
  plutoniumLevels: number;
}

export interface CrateOffer {
  crate: CrateKind;
  /** Chance of an empty crate, 0..1. */
  nothing: number;
  /** Chance of a skin from the crate's own pool, 0..1. */
  pool: number;
  /** Chance of each pool skin (pool / pool size), 0..1. */
  perSkin: number;
  poolSkinIds: string[];
  /** Chance of the crate's bonus skin, 0..1. */
  bonus: number;
  /** The bonus skin: the epic in a common crate, the legendary in a rare one. */
  bonusSkinId: string;
  bonusRarity: "epic" | "legendary";
}

export function passOffer(track: PassTrack): PassOffer {
  const out: PassOffer = {
    track,
    cosmetics: [],
    extras: passExtras(track),
    milestones: [],
    capsTotal: 0,
    capsLevels: 0,
    plutoniumTotal: 0,
    plutoniumLevels: 0,
  };
  for (let level = 1; level <= BP_MAX_LEVEL; level++) {
    const plutonium = passPlutonium(track, level);
    if (plutonium > 0) {
      out.plutoniumTotal += plutonium;
      out.plutoniumLevels++;
    }
    const r: PassReward = passReward(track, level);
    if (r.type === "skin") out.cosmetics.push({ level, skinId: r.skinId });
    else if (r.type === "ticket")
      out.milestones.push({ level, crate: r.crate, count: r.count });
    else {
      out.capsTotal += r.amount;
      out.capsLevels++;
    }
  }
  return out;
}

export function crateOffer(crate: CrateKind): CrateOffer {
  const pool = cratePoolSkins(crate).map((s) => s.id);
  return {
    crate,
    nothing: CRATE_ODDS.nothing,
    pool: CRATE_ODDS.sameRarity,
    perSkin: pool.length ? CRATE_ODDS.sameRarity / pool.length : 0,
    poolSkinIds: pool,
    bonus: CRATE_ODDS.bonus,
    bonusSkinId: CRATE_BONUS[crate].skinId,
    bonusRarity: CRATE_BONUS[crate].rarity,
  };
}

/** Every skin the passes and crates can give this season, each once. */
export function seasonSkinIds(): string[] {
  const ids = new Set<string>();
  for (const track of ["free", "premium"] as const)
    for (const c of passOffer(track).cosmetics) ids.add(c.skinId);
  for (const crate of ["common", "rare"] as const) {
    const o = crateOffer(crate);
    for (const id of o.poolSkinIds) ids.add(id);
    if (o.bonus > 0) ids.add(o.bonusSkinId);
  }
  return [...ids];
}

/** The first level of a track that pays a ticket of this kind (0 if none). */
export function firstTicketLevel(track: PassTrack, crate: CrateKind): number {
  return passOffer(track).milestones.find((m) => m.crate === crate)?.level ?? 0;
}

/**
 * The first level above `after` where a track pays a ticket of this kind, or
 * 0 when no later level does.
 */
export function nextTicketLevel(
  track: PassTrack,
  crate: CrateKind,
  after: number,
): number {
  return (
    passOffer(track).milestones.find(
      (m) => m.crate === crate && m.level > after,
    )?.level ?? 0
  );
}

/** The numbers the explainer quotes, straight from the XP rule. */
export function xpRules() {
  const base = gameBattlePassXp({
    won: false,
    durationS: 0,
    privateLobby: false,
  });
  const won = gameBattlePassXp({
    won: true,
    durationS: 0,
    privateLobby: false,
  });
  // Long enough that the time bonus is at its cap.
  const long = gameBattlePassXp({
    won: false,
    durationS: 24 * 3600,
    privateLobby: false,
  });
  return {
    perGame: base,
    winBonus: won - base,
    timeBonusMax: long - base,
    perLevel: BP_XP_PER_LEVEL,
    dailyCap: BP_DAILY_XP_CAP,
  };
}

/** A chance as players read it: 0.5 → "50%", 0.049 → "4.9%". */
/**
 * A crate's odds as one line ("50% nothing · 49% common skin · 1% epic"),
 * from its real odds: the crate card and the opening reel both show it.
 * `tr` translates a battle_pass_lab key.
 */
export function crateOddsLine(
  crate: CrateKind,
  tr: (key: string, params?: Record<string, string | number>) => string,
): string {
  const o = crateOffer(crate);
  return tr("odds_line", {
    nothing: formatChance(o.nothing),
    pool: formatChance(o.pool),
    rarity: tr(`rarity_${crate}`).toLowerCase(),
    bonus: formatChance(o.bonus),
    bonusRarity: tr(`rarity_${o.bonusRarity}`).toLowerCase(),
  });
}

export function formatChance(p: number): string {
  const pct = Math.round(p * 1000) / 10;
  return `${pct.toLocaleString(undefined, { maximumFractionDigits: 1 })}%`;
}
