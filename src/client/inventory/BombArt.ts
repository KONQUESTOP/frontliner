import { NUKE_BLAST_COLORS } from "@openfront/shared/FrontlinerEffects";
import type { BlastLook } from "./BlastCanvas";

// The falling bomb's art and the plain bomb's blast look, shared by the
// Inventory's island (IslandPreview.ts) and your land on the front page
// (party/PartyLand.ts). Homepage-safe: data only.

/** A bomb pointing down (nose at the bottom), as a CSS background. */
export function bombArt(
  body: string,
  band: string,
  fin: string,
  mark: string,
): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 64"><path d="M9 6 L4 0 L12 3 Z M23 6 L28 0 L20 3 Z" fill="${fin}"/><path d="M16 2 C9 2 7 10 7 22 V42 C7 52 11 60 16 63 C21 60 25 52 25 42 V22 C25 10 23 2 16 2 Z" fill="${body}" stroke="#0b0f17" stroke-width="1.5"/><rect x="7" y="18" width="18" height="5" fill="${band}"/><rect x="7" y="27" width="18" height="2" fill="${band}" opacity=".7"/>${mark}<path d="M11 10 C11 6 14 4 16 4" fill="none" stroke="#fff" stroke-opacity=".45" stroke-width="2" stroke-linecap="round"/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

const RADIATION = `<circle cx="16" cy="40" r="5.5" fill="#facc15"/><circle cx="16" cy="40" r="1.6" fill="#111"/><path d="M16 40 L13 35.3 A5.4 5.4 0 0 1 19 35.3 Z M16 40 L21.4 40.8 A5.4 5.4 0 0 1 18.4 45.2 Z M16 40 L13.6 45.2 A5.4 5.4 0 0 1 10.6 40.8 Z" fill="#111"/>`;

export const ATOM_BOMB_ART = bombArt(
  "#5b6472",
  "#ef4444",
  "#3b4250",
  RADIATION,
);
export const HYDROGEN_BOMB_ART = bombArt(
  "#2f3b52",
  "#facc15",
  "#1f2737",
  `${RADIATION}<rect x="7" y="50" width="18" height="3" fill="#facc15"/>`,
);

function hexRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1, 7), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * The plain bomb (no effect equipped) as a BlastCanvas look: one energy ring
 * in the game's default nuke colours (NUKE_BLAST_COLORS).
 */
export const DEFAULT_BLAST_LOOK: BlastLook = {
  style: "shockwave",
  palette: [...NUKE_BLAST_COLORS, "#fff1c4"].map(hexRgb),
  thickness: 0.1,
  transitionSpeed: 1.2,
  particles: [],
  hydrogen: false,
};
