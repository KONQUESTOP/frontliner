/**
 * Timing for the falling-bomb whistle. Pure, so the rule can be read (and
 * tested) without a game: SoundEffectController feeds it tile distances and
 * speeds it measures from successive unit positions.
 */

/** Length of bomb-whistle.m4a: the cue should end on the detonation. */
export const WHISTLE_MS = 1600;

/**
 * Below this much time left the whistle would mostly ring on after the boom
 * (a target right next to the silo), so it is skipped rather than played late.
 */
export const WHISTLE_MIN_LEAD_MS = 300;

/**
 * Ticks faster than this (singleplayer "fastest", catch-up bursts) leave no
 * time to place a 1.6 s cue: a bomb lands in a fraction of a second.
 */
export const WHISTLE_MIN_MS_PER_TICK = 40;

/**
 * Lead time of the whistle: 16 ticks at the normal 100 ms per tick. Kept for
 * callers that do not measure the tick rate.
 */
export const WHISTLE_LEAD_TICKS = 16;
export const WHISTLE_MIN_LEAD_TICKS = 3;

/**
 * Lead and minimum lead, in ticks, for the measured wall-clock tick length.
 * Singleplayer can run at 2x speed (50 ms ticks) or half speed (200 ms), so a
 * fixed 16 ticks would put the whistle past the boom or end it far too early.
 * Returns null when ticks are too fast for the whistle to mean anything.
 */
export function whistleLeadTicks(
  msPerTick: number,
): { lead: number; minLead: number } | null {
  if (!(msPerTick >= WHISTLE_MIN_MS_PER_TICK) || !Number.isFinite(msPerTick)) {
    return null;
  }
  return {
    lead: Math.round(WHISTLE_MS / msPerTick),
    minLead: Math.ceil(WHISTLE_MIN_LEAD_MS / msPerTick),
  };
}

/**
 * Exact ticks until a unit on a grid motion plan reaches the plan's last
 * tile. Nukes fly a precomputed trajectory, one tile per step, starting at
 * startTick (which already includes any wait in the silo queue).
 */
export function ticksToPlanEnd(
  plan: { startTick: number; ticksPerStep: number; path: ArrayLike<number> },
  now: number,
): number {
  const end =
    plan.startTick +
    Math.max(0, plan.path.length - 1) * Math.max(1, plan.ticksPerStep);
  return Math.max(0, end - now);
}

/**
 * Ticks until a unit `remainingTiles` from its target arrives at
 * `tilesPerTick`. Infinity while the speed is unknown (fewer than two
 * samples) or not positive, so an unmeasured bomb never whistles.
 */
export function ticksToImpact(
  remainingTiles: number,
  tilesPerTick: number,
): number {
  if (!(tilesPerTick > 0) || !Number.isFinite(tilesPerTick)) return Infinity;
  return Math.max(0, remainingTiles) / tilesPerTick;
}

export type WhistleDecision = "wait" | "play" | "skip";

/**
 * "wait" while impact is further off than the lead, then once: "play" when
 * there is still time for the cue to land on the boom, "skip" when it is
 * already too close. Either of the last two retires the bomb.
 */
export function whistleDecision(
  etaTicks: number,
  leadTicks: number = WHISTLE_LEAD_TICKS,
  minLeadTicks: number = WHISTLE_MIN_LEAD_TICKS,
): WhistleDecision {
  if (etaTicks > leadTicks) return "wait";
  return etaTicks >= minLeadTicks ? "play" : "skip";
}
