// Who may frame Frontliner (the CSP's frame-ancestors, written into
// static-edge/_headers by prepareAssets.ts). Each entry is a site that embeds
// the game: CrazyGames (its documented sitelock setup; the iOS app frames
// from capacitor://), itch.io and Newgrounds (the dist-portal wrapper from
// buildPortalZip.ts, served from their upload hosts) and Poki.
export const FRAME_ANCESTORS: readonly string[] = [
  "'self'",
  // CrazyGames
  "https://crazygames.com",
  "https://*.crazygames.com",
  "capacitor://*.crazygames.com",
  // itch.io (uploads play from html-classic.itch.zone)
  "https://itch.io",
  "https://*.itch.io",
  "https://*.itch.zone",
  // Newgrounds (uploads play from uploads.ungrounded.net / ngfiles.com)
  "https://www.newgrounds.com",
  "https://*.newgrounds.com",
  "https://*.ngfiles.com",
  "https://uploads.ungrounded.net",
  // Poki
  "https://poki.com",
  "https://*.poki.com",
  "https://*.poki-gdn.com",
];

/** The CSP directive itself. */
export function frameAncestorsDirective(): string {
  return `frame-ancestors ${FRAME_ANCESTORS.join(" ")}`;
}
