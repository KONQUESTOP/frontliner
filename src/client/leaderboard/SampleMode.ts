
/**
 * Dev builds without the Frontliner API only: the leaderboards fall back to
 * the made-up boards in SampleData.ts (behind a "Sample data · test mode"
 * pill). Any other build shows real data or an empty state, never samples.
 */
export function leaderboardSamplesAllowed(): boolean {
  // Owner decision (2026-11-29): no made-up boards anywhere, dev included.
  return false;
}
