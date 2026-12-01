// Which `iss` claims userAuth() accepts on a JWT the API handed this page.
// Pure, in a module of its own, so the edge's node tests can check it against
// the edge's own jwtIssuer()/jwtAudience() (edge/test/node/jwtIssuer.test.ts).

/**
 * True when `iss` names this deployment's API: the API base this page talks
 * to (`apiBase`), or the `/papi` API on the deployment's canonical host, which
 * is the JWT audience.
 *
 * The second form matters when the page is served from another host of the
 * same Worker. The edge signs every token with its PUBLIC_ORIGIN
 * (https://playfrontliner.com/papi), while a page on the old workers.dev host
 * calls the API on its own origin. Top-level visits there are redirected to the
 * canonical host, but the CrazyGames frame stays on workers.dev, and comparing
 * against the page's own origin alone rejected every token it was given:
 * userAuth() logged the player out right after each successful sign-in.
 */
export function isAcceptedJwtIssuer(
  iss: unknown,
  apiBase: string,
  audience: string,
): boolean {
  if (typeof iss !== "string") return false;
  if (iss === apiBase) return true;
  try {
    const url = new URL(iss);
    // Local dev: the audience is "localhost" and the API runs on plain http
    // with a port (http://localhost:9000/papi).
    const local = audience === "localhost";
    return (
      (url.protocol === "https:" || (local && url.protocol === "http:")) &&
      (local ? url.hostname === audience : url.host === audience) &&
      url.pathname === "/papi" &&
      url.search === "" &&
      url.hash === ""
    );
  } catch {
    return false;
  }
}
