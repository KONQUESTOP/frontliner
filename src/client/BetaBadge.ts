// The bottom-left BETA PHASE badge (index.html, #beta-badge). It is a plain
// link to the Discord, so it works before this runs or if the popup fails to
// load; a click opens the beta tester rewards popup instead (loaded on
// demand: BetaRewardsModal pulls in the skin swatch, which the homepage chunk
// must not import statically). It starts hidden and is shown only once we
// know we are not inside a game portal (CrazyGames forbids outbound links).

import { gamePortal } from "./GamePortal";

export const BETA_DISCORD_URL = "https://discord.gg/uYB5fPg58";

export function installBetaBadge(): void {
  const badge = document.getElementById("beta-badge");
  if (!badge || gamePortal.isOnGamePortal()) return;
  badge.classList.remove("hidden!");
  badge.addEventListener("click", (e) => {
    // Let modified clicks (new tab, new window) follow the link.
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    void import("./BetaRewardsModal").then(
      (m) => m.showBetaRewards(),
      (err) => {
        console.warn("beta rewards popup failed to load", err);
        window.open(BETA_DISCORD_URL, "_blank", "noopener");
      },
    );
  });
}
