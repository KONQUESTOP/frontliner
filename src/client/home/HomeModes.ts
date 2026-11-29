import { svg, type TemplateResult } from "lit";

/**
 * The homepage's four mode tiles (diep.io-style centre): Ranked opens the
 * ranked queue page; the other three open that bucket's lobby view in place.
 */
export const HOME_LOBBY_MODES = ["ffa", "team", "special"] as const;
export type HomeLobbyMode = (typeof HOME_LOBBY_MODES)[number];
export type HomeMode = "ranked" | HomeLobbyMode;

/** Lobbies a mode view shows: the one counting down plus the three queued. */
export const HOME_MODE_VIEW_LOBBIES = 4;

export interface HomeModeInfo {
  id: HomeMode;
  /** i18n key of the tile's title. */
  titleKey: string;
  /** i18n key of the tile's one-line subline. */
  subKey: string;
  /** Tailwind text colour of the tile's accent (its icon). */
  accent: string;
  /**
   * The accent as an "R G B" triple, set as the HUD's `--hud` colour: the
   * neon edge, corner marks, hex badge and glow (styles/home/hud.css).
   */
  hud: string;
  icon: TemplateResult;
}

const ICON_RANKED = svg`<path d="M12 2.5l2.6 5.3 5.9.9-4.2 4.1 1 5.8L12 15.9l-5.3 2.7 1-5.8-4.2-4.1 5.9-.9L12 2.5z" fill="currentColor"/>`;
const ICON_FFA = svg`<circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="3.2" fill="currentColor"/><path d="M12 1.5v4M12 18.5v4M1.5 12h4M18.5 12h4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`;
const ICON_TEAMS = svg`<circle cx="8" cy="8" r="3.2" fill="currentColor"/><circle cx="16.5" cy="8.5" r="2.7" fill="currentColor" opacity=".75"/><path d="M2.5 19.5c0-3.3 2.5-5.6 5.5-5.6s5.5 2.3 5.5 5.6z" fill="currentColor"/><path d="M14 19.5c.1-2.2-.6-3.9-1.8-5 1.1-.6 2.2-.9 3.6-.9 2.7 0 4.9 2 4.9 5.9z" fill="currentColor" opacity=".75"/>`;
const ICON_SPECIAL = svg`<path d="M13 2L4.5 13.5H11L10 22l8.5-11.5H12L13 2z" fill="currentColor"/>`;

export const HOME_MODES: readonly HomeModeInfo[] = [
  {
    id: "ranked",
    titleKey: "mode_selector.ranked_title",
    subKey: "home.mode_ranked_sub",
    accent: "text-cyber-yellow",
    hud: "255 215 0",
    icon: ICON_RANKED,
  },
  {
    id: "ffa",
    titleKey: "home.mode_ffa",
    subKey: "home.mode_ffa_sub",
    accent: "text-sky-300",
    hud: "56 189 248",
    icon: ICON_FFA,
  },
  {
    id: "team",
    titleKey: "home.mode_teams",
    subKey: "home.mode_teams_sub",
    accent: "text-emerald-300",
    hud: "52 211 153",
    icon: ICON_TEAMS,
  },
  {
    id: "special",
    titleKey: "home.mode_special",
    subKey: "home.mode_special_sub",
    accent: "text-violet-300",
    hud: "167 139 250",
    icon: ICON_SPECIAL,
  },
];

export function homeModeInfo(id: HomeMode): HomeModeInfo {
  return HOME_MODES.find((m) => m.id === id)!;
}
