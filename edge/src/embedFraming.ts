// Who may frame a page load. The static CSP (scripts/frontliner/prepareAssets.ts
// writes it into _headers) lists the sites that embed Frontliner by name
// (scripts/frontliner/frameAncestors.ts). GameMonetize can't be listed that
// way: its partner sites frame html5.gamemonetize.co, which frames us, and
// frame-ancestors checks every ancestor, so the chain holds sites nobody can
// name in advance. For those loads the Worker opens frame-ancestors to any
// site:
//
//  - the wrapper's first load: ?ref=gamemonetize, framed (Sec-Fetch-Dest:
//    iframe) by a page on GameMonetize's hosts (the Referer; the wrapper's
//    iframe sends it with referrerpolicy="origin"), and
//  - our own page navigating inside a frame (leaving a match reloads "/",
//    joining loads "/game/<id>"). The browser sends Sec-Fetch-Site:
//    same-origin only when our own page started the load, and a frame keeps
//    its ancestors when it navigates, so this frame already passed the
//    check on its first load.
//
// Framed, the page is a guest page: the session cookies are SameSite=Lax or
// Strict and never reach a cross-site frame, and browsers partition a third-
// party frame's storage. Everything else keeps the static policy.

/** Upload sites whose wrapper may be framed by any site. */
export const OPEN_FRAMING_REFS: ReadonlySet<string> = new Set(["gamemonetize"]);

/** The wrapper's hosts (html5.gamemonetize.co serves uploads). */
const GAMEMONETIZE_HOST = /(^|\.)gamemonetize\.(com|co)$/;

function isGameMonetizeUrl(url: string | null): boolean {
  if (url === null) return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && GAMEMONETIZE_HOST.test(u.hostname);
  } catch {
    return false;
  }
}

/** Page paths the Worker sees (wrangler.toml run_worker_first). */
export function isPagePath(pathname: string): boolean {
  return (
    pathname === "/" ||
    pathname === "/index.html" ||
    /^\/game\/[^/]+\/?$/.test(pathname)
  );
}

/** Whether this page load may be framed by any site. */
export function opensFraming(req: Request): boolean {
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  const url = new URL(req.url);
  if (!isPagePath(url.pathname)) return false;
  const ref = url.searchParams.get("ref");
  if (ref !== null && OPEN_FRAMING_REFS.has(ref)) {
    // Only when GameMonetize's own wrapper is the page framing us: the ref
    // alone is public and would let any site embed the game.
    return (
      req.headers.get("sec-fetch-dest") === "iframe" &&
      isGameMonetizeUrl(req.headers.get("referer"))
    );
  }
  return (
    req.headers.get("sec-fetch-dest") === "iframe" &&
    req.headers.get("sec-fetch-site") === "same-origin"
  );
}

/** The CSP with its frame-ancestors opened to any site; null if absent. */
export function openFrameAncestors(csp: string): string | null {
  const directives = csp
    .split(";")
    .map((d) => d.trim())
    .filter((d) => d !== "");
  const at = directives.findIndex((d) => /^frame-ancestors(\s|$)/i.test(d));
  if (at < 0) return null;
  directives[at] = "frame-ancestors *";
  return directives.join("; ");
}

/** The response with framing opened, when the request allows it. */
export function withEmbedFraming(req: Request, res: Response): Response {
  if (!opensFraming(req)) return res;
  const csp = res.headers.get("content-security-policy");
  if (csp === null) return res;
  const opened = openFrameAncestors(csp);
  if (opened === null) return res;
  const out = new Response(res.body, res);
  out.headers.set("content-security-policy", opened);
  // The same URL answers differently framed and not: keep caches apart.
  out.headers.append("vary", "sec-fetch-dest, sec-fetch-site, referer");
  return out;
}
