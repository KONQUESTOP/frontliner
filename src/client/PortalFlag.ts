// Whether the page runs inside a game portal's frame (CrazyGames). Main sets
// the .game-portal class on <html> at startup (gamePortal.isOnGamePortal());
// reading the class keeps text-only modules free of the portal SDK imports.

/**
 * Quick-chat phrases that point players to our Discord: cross-promotion a
 * portal does not allow, so they are neither offered nor shown inside one.
 */
export const PORTAL_HIDDEN_PHRASES: ReadonlySet<string> = new Set([
  "join_discord",
]);

export function onGamePortal(): boolean {
  return (
    typeof document !== "undefined" &&
    document.documentElement.classList.contains("game-portal")
  );
}
