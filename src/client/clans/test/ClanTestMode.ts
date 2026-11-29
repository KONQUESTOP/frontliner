import { GameEnv } from "@openfront/shared/configuration/Env";
import { ClientEnv } from "../../ClientEnv";
import { isFrontlinerApi } from "../../FrontlinerFlag";

// Test clans run in dev builds without the Frontliner API only: the clan API
// there is the in-memory TestClanStore, with a test player switch instead of
// sign-in. Production, and any build with FRONTLINER_API, talks to the real
// API.
export function isClanTestMode(): boolean {
  if (isFrontlinerApi()) return false;
  try {
    return ClientEnv.env() === GameEnv.Dev;
  } catch {
    // Bootstrap config not loaded (unit tests, very early boot).
    return false;
  }
}

/**
 * Clan donations, funds and boosts: only the upstream API has them. The test
 * clans and the Frontliner edge do not (their routes 404), so they're hidden.
 */
export function clanFundsAvailable(): boolean {
  return !isClanTestMode() && !isFrontlinerApi();
}
