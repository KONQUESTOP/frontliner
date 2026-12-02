// Which games run the Field Guide (hud/layers/TutorialPanel.ts) in tips mode:
// a few first-time one-liners instead of the 22-step panel. Set by
// SinglePlayerModal.startQuickSkirmish, read by the panel once the game is up.
// Keyed by game ID, so only the game it was set for is affected. Imports
// nothing: the modal chunk and the game client share this one module.

let tipsGameID: string | null = null;

/** The game with this ID shows Field Guide tips instead of the full guide. */
export function markFieldGuideTips(gameID: string): void {
  tipsGameID = gameID;
}

export function fieldGuideTipsFor(gameID: string): boolean {
  return tipsGameID !== null && tipsGameID === gameID;
}
