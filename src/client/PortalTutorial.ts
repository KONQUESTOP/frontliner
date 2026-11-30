import { gamePortal } from "./GamePortal";
import { getGamesPlayed } from "./Utils";

const FRONTLINER_NO_AUTO_TUTORIAL = true;

/**
 * Whether this load drops the player straight into the onboarding tutorial
 * (docs/OnboardingTutorial.md): a new player on Poki or CrazyGames, who
 * expects to be playing within seconds. Not when the portal sent them to a
 * lobby (an invite, or CrazyGames' instant multiplayer). Joining the tutorial
 * counts as a game played, so it happens once.
 */
export async function shouldStartPortalTutorial(): Promise<boolean> {
  // Frontliner (owner's rule, 2026-11-30): a portal player lands on the home
  // screen like everyone else; the tutorial is one click away (TUTORIAL).
  if (FRONTLINER_NO_AUTO_TUTORIAL) return false;
  if (!gamePortal.isOnGamePortal() || getGamesPlayed() > 0) return false;
  if ((await gamePortal.getInviteGameId()) !== null) return false;
  return !(await gamePortal.isInstantMultiplayer());
}
