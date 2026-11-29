import type { ClanMemberStats, ClanSkillInput } from "./ClanSkill";

/**
 * SAMPLE DATA, dev builds only.
 *
 * The stats API isn't reachable locally, and the clan skill board needs
 * per-member stats the API doesn't serve yet, so dev builds fill the boards
 * with this made-up data (shown under a "Sample data · test mode" pill).
 * Nothing here is a real player or a real result. Tags borrow from the
 * KON_QUEST tournament line-up purely so the board looks familiar.
 */

/** Small seeded PRNG (mulberry32) so the sample board is the same every load. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface SampleClanSpec {
  tag: string;
  name: string;
  size: number;
  /** Typical member win rate. */
  rate: number;
  /** How far members stray from it. */
  spread: number;
  /** Typical games per member. */
  games: number;
}

const CLAN_SPECS: SampleClanSpec[] = [
  // The mass clan: huge, busy, average. Tops any totals board, not this one.
  {
    tag: "MASS",
    name: "Mass Clan (sample)",
    size: 214,
    rate: 0.41,
    spread: 0.12,
    games: 60,
  },
  {
    tag: "OAK",
    name: "Oak Guard (sample)",
    size: 9,
    rate: 0.66,
    spread: 0.08,
    games: 120,
  },
  {
    tag: "FOX",
    name: "Fox Den (sample)",
    size: 14,
    rate: 0.61,
    spread: 0.1,
    games: 90,
  },
  {
    tag: "OWL",
    name: "Night Owls (sample)",
    size: 6,
    rate: 0.63,
    spread: 0.06,
    games: 75,
  },
  {
    tag: "LYNX",
    name: "Lynx (sample)",
    size: 22,
    rate: 0.56,
    spread: 0.1,
    games: 80,
  },
  {
    tag: "HAWK",
    name: "Hawkeyes (sample)",
    size: 11,
    rate: 0.53,
    spread: 0.09,
    games: 55,
  },
  {
    tag: "PINE",
    name: "Pine Ridge (sample)",
    size: 31,
    rate: 0.5,
    spread: 0.11,
    games: 70,
  },
  {
    tag: "IRON",
    name: "Iron Line (sample)",
    size: 8,
    rate: 0.58,
    spread: 0.07,
    games: 65,
  },
  {
    tag: "TIDE",
    name: "Tidebreakers (sample)",
    size: 17,
    rate: 0.48,
    spread: 0.12,
    games: 45,
  },
  {
    tag: "WOLF",
    name: "Wolfpack (sample)",
    size: 45,
    rate: 0.45,
    spread: 0.13,
    games: 50,
  },
  {
    tag: "ACE",
    name: "Aces (sample)",
    size: 4,
    rate: 0.6,
    spread: 0.05,
    games: 40,
  },
  // A star and their friends who barely play: unranked, the star can't carry it.
  {
    tag: "SOLO",
    name: "One-Man Army (sample)",
    size: 5,
    rate: 0.3,
    spread: 0.1,
    games: 4,
  },
];

const NAME_PARTS = [
  "Falcon",
  "Viper",
  "Nova",
  "Raven",
  "Titan",
  "Ember",
  "Frost",
  "Onyx",
  "Comet",
  "Rook",
  "Atlas",
  "Lynx",
  "Drift",
  "Echo",
  "Saber",
  "Quartz",
];

function clamp01(x: number): number {
  return Math.min(0.97, Math.max(0.03, x));
}

function makeMembers(
  spec: SampleClanSpec,
  rand: () => number,
): ClanMemberStats[] {
  const members: ClanMemberStats[] = [];
  for (let i = 0; i < spec.size; i++) {
    // Uneven activity: some members play a lot, many play a little.
    const games = Math.max(0, Math.round(spec.games * (0.1 + rand() * 1.9)));
    const rate = clamp01(spec.rate + (rand() * 2 - 1) * spec.spread);
    members.push({
      player: `sample_${spec.tag.toLowerCase()}_${i + 1}`,
      games,
      wins: Math.round(games * rate),
    });
  }
  if (spec.tag === "SOLO") {
    // The outlier: one perfect, very active player.
    members[0] = { player: "sample_solo_star", games: 80, wins: 80 };
  }
  return members;
}

let cachedClans: ClanSkillInput[] | null = null;

/** ~12 sample clans with per-member stats, for the clan skill board. */
export function sampleClans(): ClanSkillInput[] {
  if (cachedClans) return cachedClans;
  const rand = prng(0x5eed);
  cachedClans = CLAN_SPECS.map((spec) => ({
    tag: spec.tag,
    name: spec.name,
    members: makeMembers(spec, rand),
  }));
  return cachedClans;
}

/** One sample ladder row, shaped like the API's player leaderboard rows. */
export interface SampleLadderRow {
  rank: number;
  playerId: string;
  accountUsername: string;
  elo: number;
  games: number;
  wins: number;
  losses: number;
  winRate: number;
}

export type SampleLadder = "1v1" | "2v2" | "ffa";

const LADDER_SEEDS: Record<SampleLadder, number> = {
  "1v1": 11,
  "2v2": 22,
  ffa: 33,
};

/** ~15 made-up players for one ranked ladder, best first. */
export function samplePlayers(
  ladder: SampleLadder,
  count = 15,
): SampleLadderRow[] {
  const rand = prng(LADDER_SEEDS[ladder]);
  const top = ladder === "ffa" ? 2050 : ladder === "2v2" ? 1980 : 2140;
  const rows: SampleLadderRow[] = [];
  let elo = top;
  for (let i = 0; i < count; i++) {
    const games = 30 + Math.round(rand() * 260);
    const rate = clamp01(0.74 - i * 0.017 + (rand() * 2 - 1) * 0.05);
    const wins = Math.round(games * rate);
    const name = NAME_PARTS[(i * 5 + LADDER_SEEDS[ladder]) % NAME_PARTS.length];
    rows.push({
      rank: i + 1,
      playerId: `sample-${ladder}-${i + 1}`,
      accountUsername: `Sample${name}${i + 1}`,
      elo,
      games,
      wins,
      losses: games - wins,
      winRate: wins / games,
    });
    elo -= 12 + Math.round(rand() * 38);
  }
  return rows;
}
