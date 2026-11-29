// Ratings applied at ingest (docs/Frontliner-Cloudflare.md §6.1). Pure: the
// edge is not the deterministic engine, so plain Math is fine here.
//
//   Ranked 1v1 / 2v2 (matchmade only): Elo, K=40 for a player's first 10
//   games in that mode and K=32 after. A side's rating is the average of its
//   players' ratings, so 2v2 uses the team average.
//
//   FFA and public team games: a zero-sum simple rating. With w winners and
//   l losers (n = w + l credited players), each winner gains K*l/n and each
//   loser loses K*w/n. For one winner that is +K(n-1)/n and -K/n.

export const ELO_START = 1000;
export const ELO_K_NEW = 40;
export const ELO_K = 32;
/** Games in a mode played with the higher K. */
export const ELO_PROVISIONAL_GAMES = 10;

export function eloK(gamesPlayed: number): number {
  return gamesPlayed < ELO_PROVISIONAL_GAMES ? ELO_K_NEW : ELO_K;
}

/** Expected score of a side rated `a` against a side rated `b`. */
export function expectedScore(a: number, b: number): number {
  return 1 / (1 + Math.pow(10, (b - a) / 400));
}

export interface RatedPlayer {
  /** Any stable key (the caller maps deltas back by it). */
  key: string;
  rating: number;
  /** Games already played in this mode (wins + losses), for K. */
  games: number;
  won: boolean;
}

function average(xs: readonly number[]): number {
  return xs.length === 0
    ? ELO_START
    : xs.reduce((s, x) => s + x, 0) / xs.length;
}

/**
 * Elo deltas for a two-sided game (winners vs losers). `others` are players
 * that take part in the side averages but get no delta (e.g. guests). With no
 * winner or no loser every delta is 0.
 */
export function eloDeltas(
  players: readonly RatedPlayer[],
  others: readonly { rating: number; won: boolean }[] = [],
): Map<string, number> {
  const out = new Map<string, number>();
  const all = [...players, ...others];
  const winners = all.filter((p) => p.won).map((p) => p.rating);
  const losers = all.filter((p) => !p.won).map((p) => p.rating);
  if (winners.length === 0 || losers.length === 0) {
    for (const p of players) out.set(p.key, 0);
    return out;
  }
  const w = average(winners);
  const l = average(losers);
  for (const p of players) {
    const own = p.won ? w : l;
    const opp = p.won ? l : w;
    const score = p.won ? 1 : 0;
    out.set(p.key, eloK(p.games) * (score - expectedScore(own, opp)));
  }
  return out;
}

/** The FFA / public-team simple rating deltas. */
export function simpleRatingDeltas(
  players: readonly RatedPlayer[],
): Map<string, number> {
  const out = new Map<string, number>();
  const n = players.length;
  const w = players.filter((p) => p.won).length;
  const l = n - w;
  for (const p of players) {
    if (w === 0 || l === 0) {
      out.set(p.key, 0);
      continue;
    }
    const k = eloK(p.games);
    out.set(p.key, p.won ? (k * l) / n : (-k * w) / n);
  }
  return out;
}
