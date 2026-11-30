// The CAPS a win pays (owner's request, 2026-11-30). Shared so the win screen
// shows the same numbers the edge credits.
//
// Paid by the edge's game credit (edge/src/core/economy/gameCredit.ts) to each
// winning account of a credit-eligible online game: singleplayer and other
// ineligible games (too short, one account, one network, custom rules) pay
// nothing, and private lobbies never pay it. There is no daily limit: every
// eligible win pays (owner's rule, 2026-11-30).

/** CAPS credited to each winning account of an eligible public game. */
export const WIN_CAPS = 500;
/** CAPS for a ranked (matchmade) win instead (owner's rule, 2026-11-30). */
export const WIN_CAPS_RANKED = 100;

/** What one win pays: ranked games pay WIN_CAPS_RANKED, others WIN_CAPS. */
export function winCaps(ranked: boolean): number {
  return ranked ? WIN_CAPS_RANKED : WIN_CAPS;
}
/** A game shorter than this earns no credit at all (MIN_CREDIT_DURATION_S). */
export const WIN_CAPS_MIN_DURATION_S = 180;
