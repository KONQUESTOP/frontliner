import { bootcampDone } from "./BootCampFlags";
import { gamePortal } from "./GamePortal";
import { getGamesPlayed } from "./Utils";

/**
 * Frontliner (owner's rule, 2026-11-30): a portal player lands on the home
 * screen like everyone else; Boot Camp is one click away (the home chip, and
 * the first-visit offer that portals get too).
 */
const FRONTLINER_NO_AUTO_TUTORIAL = true;

/**
 * Opt-in exception to the rule above, wired but OFF (docs/BootCamp.md,
 * "Owner decision needed"): when true, a new portal player is dropped
 * straight into Boot Camp, as CrazyGames' guidance favours. Only the owner
 * turns this on.
 */
const FRONTLINER_PORTAL_BOOTCAMP_AUTOSTART: boolean = false;

/**
 * Whether this load drops the player straight into Boot Camp
 * (docs/BootCamp.md): a new player on Poki or CrazyGames, who expects to be
 * playing within seconds. Not when the portal sent them to a lobby (an
 * invite, or CrazyGames' instant multiplayer). Joining Boot Camp counts as a
 * game played, so it happens once.
 */
export async function shouldStartPortalTutorial(): Promise<boolean> {
  if (FRONTLINER_NO_AUTO_TUTORIAL && !FRONTLINER_PORTAL_BOOTCAMP_AUTOSTART) {
    return false;
  }
  if (!gamePortal.isOnGamePortal() || getGamesPlayed() > 0) return false;
  if (bootcampDone()) return false;
  if ((await gamePortal.getInviteGameId()) !== null) return false;
  return !(await gamePortal.isInstantMultiplayer());
}

/**
 * Whether the first-visit offer should stand aside because the portal
 * autostart takes the player into Boot Camp instead.
 */
export function portalBootCampAutostartOn(): boolean {
  return FRONTLINER_PORTAL_BOOTCAMP_AUTOSTART && gamePortal.isOnGamePortal();
}
