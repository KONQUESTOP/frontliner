/**
 * Skill ranking for clans.
 *
 * A clan's size must not decide its place: a mass clan with hundreds of
 * average players would top any board built on totals (wins, games, weighted
 * scores). This ranks clans on how good their *typical* active player is:
 *
 * 1. Each member's win rate is `wins / games`.
 * 2. Only members with at least {@link CLAN_SKILL_MIN_GAMES} games count
 *    ("qualifying members"), so a 3-for-3 newcomer can't skew anything.
 * 3. The clan's skill score is the MEDIAN of its qualifying members' win
 *    rates. A median ignores a single star or a single dead weight: one 100%
 *    player cannot carry a clan, and a few inactive alts cannot sink one.
 * 4. A clan needs at least {@link CLAN_SKILL_MIN_PLAYERS} qualifying members
 *    to be ranked at all; the rest are returned as unranked.
 * 5. Ties are broken by more qualifying members, then more total games, then
 *    tag (alphabetical) so the order is stable.
 *
 * Pure: no I/O, no globals, deterministic for a given input.
 */

/** Games a member needs before their win rate counts toward the clan. */
export const CLAN_SKILL_MIN_GAMES = 10;
/** Qualifying members a clan needs to be ranked. */
export const CLAN_SKILL_MIN_PLAYERS = 3;

export interface ClanMemberStats {
  player: string;
  wins: number;
  games: number;
}

export interface ClanSkillInput {
  tag: string;
  name?: string;
  members: readonly ClanMemberStats[];
}

export interface ClanSkillOptions {
  minGames?: number;
  minPlayers?: number;
}

export interface ClanSkillEntry {
  tag: string;
  name: string;
  /** Median win rate of qualifying members, 0..1 (0 when unranked). */
  skill: number;
  /** Members with at least `minGames` games. */
  qualifying: number;
  /** All listed members. */
  members: number;
  /** Games played by all listed members, summed. */
  totalGames: number;
}

export interface RankedClanSkillEntry extends ClanSkillEntry {
  /** 1-based position on the board. */
  rank: number;
}

export interface ClanSkillResult {
  /** Clans with enough qualifying members, best first. */
  ranked: RankedClanSkillEntry[];
  /** Clans below the qualifying-member threshold, most qualifying first. */
  unranked: ClanSkillEntry[];
}

/** Median of a list of numbers; 0 for an empty list. Does not mutate. */
export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** A member's win rate, with bad data clamped (wins never above games). */
export function memberWinRate(member: ClanMemberStats): number {
  if (!(member.games > 0)) return 0;
  const wins = Math.min(Math.max(member.wins, 0), member.games);
  return wins / member.games;
}

/** Scores one clan without ranking it. */
export function scoreClan(
  clan: ClanSkillInput,
  options: ClanSkillOptions = {},
): ClanSkillEntry {
  const minGames = options.minGames ?? CLAN_SKILL_MIN_GAMES;
  const rates: number[] = [];
  let totalGames = 0;
  for (const member of clan.members) {
    const games = member.games > 0 ? member.games : 0;
    totalGames += games;
    if (games >= minGames) rates.push(memberWinRate(member));
  }
  return {
    tag: clan.tag,
    name: clan.name ?? clan.tag,
    skill: median(rates),
    qualifying: rates.length,
    members: clan.members.length,
    totalGames,
  };
}

/** Ranks clans by the median win rate of their qualifying members. */
export function rankClansBySkill(
  clans: readonly ClanSkillInput[],
  options: ClanSkillOptions = {},
): ClanSkillResult {
  const minPlayers = options.minPlayers ?? CLAN_SKILL_MIN_PLAYERS;
  const scored = clans.map((clan) => scoreClan(clan, options));

  const eligible = scored.filter((c) => c.qualifying >= minPlayers);
  eligible.sort(
    (a, b) =>
      b.skill - a.skill ||
      b.qualifying - a.qualifying ||
      b.totalGames - a.totalGames ||
      a.tag.localeCompare(b.tag),
  );

  const unranked = scored
    .filter((c) => c.qualifying < minPlayers)
    .map((c) => ({ ...c, skill: 0 }))
    .sort(
      (a, b) =>
        b.qualifying - a.qualifying ||
        b.totalGames - a.totalGames ||
        a.tag.localeCompare(b.tag),
    );

  return {
    ranked: eligible.map((c, i) => ({ ...c, rank: i + 1 })),
    unranked,
  };
}
