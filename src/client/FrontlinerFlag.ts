// The FRONTLINER_API build flag (vite.config.ts `define`), in a module of its
// own: ApiBase, ClientEnv and the homepage nav read it, so it must not pull in
// the API helpers (FrontlinerApi.ts) or anything that imports ApiBase back.
//
// Set: every account, economy, clan and leaderboard call goes to the
// Cloudflare edge at `location.origin + "/papi"` (docs/Frontliner-Cloudflare.md
// §8). Unset: the upstream behaviour, dev test sandboxes included.

export function isFrontlinerApi(): boolean {
  return process.env.FRONTLINER_API === "1";
}

/** The edge API base on this page's own origin. */
export function frontlinerApiBase(): string {
  return `${location.origin}/papi`;
}
