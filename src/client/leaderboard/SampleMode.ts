import { GameEnv } from "@openfront/shared/configuration/Env";
import { ClientEnv } from "../ClientEnv";
import { isFrontlinerApi } from "../FrontlinerFlag";

/**
 * Dev builds without the Frontliner API only: the leaderboards fall back to
 * the made-up boards in SampleData.ts (behind a "Sample data · test mode"
 * pill). Any other build shows real data or an empty state, never samples.
 */
export function leaderboardSamplesAllowed(): boolean {
  if (isFrontlinerApi()) return false;
  try {
    return ClientEnv.env() === GameEnv.Dev;
  } catch {
    return false;
  }
}
