import type { GameXpPanelState } from "./components/GameXpPanel";
import {
  isMilestoneLevel,
  levelsReachedInGame,
  MAX_LEVEL,
} from "./Progression";
import { playerProfileUrl } from "./utilities/PlayerProfileUrl";
import { translateText } from "./Utils";

// A progression moment worth sharing: a milestone level. Shared as the
// player's profile link with the moment named in `?moment=`, so the link
// unfurls into a card for it.
export type ShareMoment = { kind: "level"; level: number };

/**
 * The moment a finished game is worth sharing for, or null. Only the server's
 * result counts (never a provisional figure), and only a milestone level: an
 * ordinary level-up isn't shared. Of several milestones reached in one game
 * the highest is shared.
 */
export function gameShareMoment(view: GameXpPanelState): ShareMoment | null {
  if (view.kind !== "result" || !view.data.eligible) return null;
  const milestones = levelsReachedInGame(view.data)
    .map((l) => l.level)
    .filter(isMilestoneLevel);
  if (milestones.length === 0) return null;
  return { kind: "level", level: Math.max(...milestones) };
}

// The moments the site's card route draws: a level from 2 (the first one
// reached) to the last. It answers anything else with a 400, which unfurls as
// no image at all.
function inRange(n: number, min: number, max: number): boolean {
  return Number.isInteger(n) && n >= min && n <= max;
}

/**
 * The `?moment=` value: `level50`. Null for a level the card route wouldn't
 * draw (a surprising server value), so the share is dropped rather than
 * sending a link that unfurls without a card.
 */
export function momentSlug(moment: ShareMoment): string | null {
  return inRange(moment.level, 2, MAX_LEVEL) ? `level${moment.level}` : null;
}

/**
 * The player's profile link with the moment: `/player/<id>?moment=level50`.
 * Null when the moment has no slug (see momentSlug): nothing to share.
 */
export function momentShareUrl(
  publicId: string,
  moment: ShareMoment,
): string | null {
  const slug = momentSlug(moment);
  return slug === null ? null : `${playerProfileUrl(publicId)}?moment=${slug}`;
}

/** The line that goes with the link ("I just reached Level 50 on Frontliner!"). */
export function momentShareText(moment: ShareMoment): string {
  return translateText("progression.share_text_level", {
    level: moment.level,
  });
}

/** The share button's label for a game's moment ("Share Level 50"). */
export function momentShareLabel(moment: ShareMoment): string {
  return translateText("progression.share_moment_level", {
    level: moment.level,
  });
}
