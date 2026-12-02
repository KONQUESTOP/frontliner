// Frontliner framed by an upload site that is not a game portal: itch.io,
// Newgrounds and GameMonetize host a small wrapper page (dist-portal/
// index.html, built by scripts/frontliner/buildPortalZip.ts) whose iframe
// loads https://playfrontliner.com/?ref=itch (or ?ref=newgrounds,
// ?ref=gamemonetize). These sites own no accounts and allow links to our own
// site, so the game must not take them for CrazyGames (whose SDK check claims
// any iframe it can't identify). GameMonetize's ad SDK lives in its wrapper,
// not in our page: WrapperAds.ts asks the wrapper for an ad between matches.
//
// Our own sign-in can't work in such a frame: Discord and Google refuse to
// render inside iframes, and the session cookie would be a third-party cookie
// there. Auth.ts opens the site in a new tab instead; guests play as usual.
//
// index.html repeats this check (window.__onOpenWebFrame) to keep the
// CrazyGames SDK out; keep the two in step.

export type OpenWebFrameSite = "itch" | "newgrounds" | "gamemonetize";

const SESSION_KEY = "openWebFrame";

const SITE_HOSTS: Record<OpenWebFrameSite, RegExp> = {
  itch: /(^|\.)(itch\.io|itch\.zone)$/,
  newgrounds: /(^|\.)(newgrounds\.com|ngfiles\.com|ungrounded\.net)$/,
  // Uploads play from html5.gamemonetize.co; partner sites frame that page.
  gamemonetize: /(^|\.)gamemonetize\.(com|co)$/,
};

function siteOfUrl(url: string): OpenWebFrameSite | null {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return null;
  }
  for (const site of Object.keys(SITE_HOSTS) as OpenWebFrameSite[]) {
    if (SITE_HOSTS[site].test(host)) return site;
  }
  return null;
}

function siteOfRef(ref: string | null): OpenWebFrameSite | null {
  return ref === "itch" || ref === "newgrounds" || ref === "gamemonetize"
    ? ref
    : null;
}

export interface FrameContext {
  /** window.self !== window.top */
  framed: boolean;
  /** location.ancestorOrigins (absent in Firefox). */
  ancestors: readonly string[] | undefined;
  referrer: string;
  /** location.search */
  search: string;
  /** An answer kept for this frame's session, if any. */
  remembered: string | null;
}

/**
 * The upload site framing us, or null (top level, a game portal, or a frame
 * we don't know). The wrapper's ?ref= is the main signal (it is lost after
 * an in-frame navigation, hence the session copy); the framing origins catch
 * a wrapper of our page that sets no ref.
 */
export function openWebFrameSiteOf(ctx: FrameContext): OpenWebFrameSite | null {
  if (!ctx.framed) return null;
  const remembered = siteOfRef(ctx.remembered);
  if (remembered !== null) return remembered;
  const fromRef = siteOfRef(new URLSearchParams(ctx.search).get("ref"));
  if (fromRef !== null) return fromRef;
  const urls =
    ctx.ancestors !== undefined && ctx.ancestors.length > 0
      ? ctx.ancestors
      : [ctx.referrer];
  for (const url of urls) {
    const site = siteOfUrl(url);
    if (site !== null) return site;
  }
  return null;
}

let cached: OpenWebFrameSite | null | undefined;

/** The upload site (itch.io, Newgrounds, GameMonetize) framing us, or null. */
export function openWebFrameSite(): OpenWebFrameSite | null {
  if (cached !== undefined) return cached;
  if (typeof window === "undefined") return null;
  let framed: boolean;
  try {
    framed = window.self !== window.top;
  } catch {
    framed = true;
  }
  let remembered: string | null = null;
  try {
    remembered = sessionStorage.getItem(SESSION_KEY);
  } catch {
    // Storage blocked (third-party frame in some browsers): no memory.
  }
  const ancestors = window.location.ancestorOrigins;
  cached = openWebFrameSiteOf({
    framed,
    ancestors: ancestors === undefined ? undefined : Array.from(ancestors),
    referrer: document.referrer,
    search: window.location.search,
    remembered,
  });
  if (cached !== null) {
    try {
      sessionStorage.setItem(SESSION_KEY, cached);
    } catch {
      // See above.
    }
  }
  return cached;
}

/** The site's own address, opened in a new tab for sign-in. */
export function topLevelSiteUrl(): string {
  return `${window.location.origin}/`;
}
