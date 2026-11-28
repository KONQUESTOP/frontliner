import { GameEnv } from "@openfront/shared/configuration/Env";
import { ClientEnv } from "../../ClientEnv";

// Test clans run in dev builds only: the clan API there is the in-memory
// TestClanStore, with a test player switch instead of sign-in. Production
// always talks to the real API.
export function isClanTestMode(): boolean {
  try {
    return ClientEnv.env() === GameEnv.Dev;
  } catch {
    // Bootstrap config not loaded (unit tests, very early boot).
    return false;
  }
}
