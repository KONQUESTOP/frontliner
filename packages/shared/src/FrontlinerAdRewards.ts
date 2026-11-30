// Optional reward ads (CrazyGames only). The player chooses to watch one;
// nothing plays an ad on its own (owner's rule, 2026-11-30). Shared so the
// client shows the same numbers the edge grants.

export type AdRewardKind = "caps" | "bp";

export const AD_REWARDS: Record<
  AdRewardKind,
  { amount: number; perDay: number }
> = {
  /** CAPS per ad; a common skin (3,000 CAPS) is about a week of ads. */
  caps: { amount: 100, perDay: 5 },
  /** Battle pass XP per ad; 4 ads = one level (1,000 XP). */
  bp: { amount: 250, perDay: 4 },
};

/** Minimum time between two rewards (an ad takes ~15-30 s to watch). */
export const AD_REWARD_COOLDOWN_MS = 45_000;
