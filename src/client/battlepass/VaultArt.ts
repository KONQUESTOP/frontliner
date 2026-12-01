import { svg, type SVGTemplateResult } from "lit";

// The Battle Pass's vault artwork, all drawn in code (SVG): the round vault
// door of the hero and the opening, the chamfered sci-fi panel frames (as
// 9-slice border images), the hexagon level nodes and the small icons.

const enc = (s: string) => `url("data:image/svg+xml,${encodeURIComponent(s)}")`;

export interface ChamferOpts {
  /** The edge line. */
  edge: string;
  /** The soft glow around the edge (none when omitted). */
  glow?: string;
  glowAlpha?: number;
  /** Fill, top to bottom. */
  fill: string;
  fill2?: string;
  /** Corner cut, in px of the 120px tile. */
  cut?: number;
  edgeWidth?: number;
}

/** Glow margin of a chamfer tile: the pseudo-element sits this far outside. */
export const CHAMFER_PAD = 12;
/** The 9-slice inset (and border-image width) of a chamfer tile. */
export const CHAMFER_SLICE = 34;

/**
 * A chamfered panel as a 120x120 SVG, drawn by `border-image` 9-slice: the
 * corners keep their cut and glow at any size, the edges and fill stretch.
 */
export function chamferUrl(o: ChamferOpts): string {
  const S = 120;
  const P = CHAMFER_PAD;
  const C = o.cut ?? 14;
  const a = P;
  const b = S - P;
  const d = `M${a + C} ${a}H${b - C}L${b} ${a + C}V${b - C}L${b - C} ${b}H${a + C}L${a} ${b - C}V${a + C}Z`;
  const i = 3; // inner highlight inset
  const di = `M${a + C + 1} ${a + i}H${b - C - 1}L${b - i} ${a + C + 1}V${b - C - 1}L${b - C - 1} ${b - i}H${a + C + 1}L${a + i} ${b - C - 1}V${a + C + 1}Z`;
  const glow = o.glow
    ? `<path d="${d}" fill="none" stroke="${o.glow}" stroke-width="4" opacity="${o.glowAlpha ?? 0.7}" filter="url(#b)"/>`
    : "";
  return enc(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" viewBox="0 0 ${S} ${S}"><defs><filter id="b" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="4"/></filter><linearGradient id="f" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${o.fill}"/><stop offset="1" stop-color="${o.fill2 ?? o.fill}"/></linearGradient></defs>${glow}<path d="${d}" fill="url(#f)"/><path d="${di}" fill="none" stroke="rgba(255,255,255,0.05)" stroke-width="1"/><path d="${d}" fill="none" stroke="${o.edge}" stroke-width="${o.edgeWidth ?? 1.5}"/></svg>`,
  );
}

/** A pointy-top hexagon (34x38) for the track's level nodes. */
export function hexUrl(stroke: string, fill: string, width = 2): string {
  const pts = "17,1.5 32.5,10.5 32.5,27.5 17,36.5 1.5,27.5 1.5,10.5";
  return enc(
    `<svg xmlns="http://www.w3.org/2000/svg" width="34" height="38" viewBox="0 0 34 38"><polygon points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="${width}" stroke-linejoin="round"/></svg>`,
  );
}

// --- The vault door ---------------------------------------------------------------

const C = 200;
const polar = (r: number, deg: number) => {
  const a = ((deg - 90) * Math.PI) / 180;
  return [C + r * Math.cos(a), C + r * Math.sin(a)] as const;
};
const n = (v: number) => v.toFixed(1);

/** The crown emblem, centred on the door (outline gold, as in the hero). */
const CROWN =
  "M164 226 L158 180 L181 199 L200 168 L219 199 L242 180 L236 226 Z";

function doorDefs(): SVGTemplateResult {
  return svg`<defs>
    <radialGradient id="vd-steel" cx=".42" cy=".36" r=".75">
      <stop offset="0" stop-color="#3b4554"/>
      <stop offset=".55" stop-color="#1c222c"/>
      <stop offset="1" stop-color="#0b0e14"/>
    </radialGradient>
    <linearGradient id="vd-ring" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#4a5466"/>
      <stop offset=".5" stop-color="#1a1f28"/>
      <stop offset="1" stop-color="#3a4352"/>
    </linearGradient>
    <linearGradient id="vd-gold" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#fff1c2"/>
      <stop offset=".45" stop-color="#ffb52e"/>
      <stop offset="1" stop-color="#b3620a"/>
    </linearGradient>
    <linearGradient id="vd-bolt" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#2a313c"/>
      <stop offset=".5" stop-color="#8b96a8"/>
      <stop offset="1" stop-color="#2a313c"/>
    </linearGradient>
    <radialGradient id="vd-core" cx=".5" cy=".5" r=".5">
      <stop offset="0" stop-color="#3a2a10"/>
      <stop offset=".7" stop-color="#120d06"/>
      <stop offset="1" stop-color="#07090d"/>
    </radialGradient>
    <linearGradient id="vd-sweep" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#fff" stop-opacity="0"/>
      <stop offset=".5" stop-color="#ffe2a8" stop-opacity=".55"/>
      <stop offset="1" stop-color="#fff" stop-opacity="0"/>
    </linearGradient>
    <filter id="vd-blur" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="4"/></filter>
    <filter id="vd-blur2" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="9"/></filter>
    <clipPath id="vd-clip"><circle cx="200" cy="200" r="171"/></clipPath>
  </defs>`;
}

/** The fixed frame around the door: steel ring, studs, amber rim lights. */
function doorFrame(solid: boolean): SVGTemplateResult {
  const studs = Array.from({ length: 28 }, (_, i) => {
    const [x, y] = polar(189, (i * 360) / 28);
    return svg`<circle cx=${n(x)} cy=${n(y)} r="3.2" fill="#9aa4b4" stroke="#0b0e14" stroke-width="1.2"/>`;
  });
  return svg`<g class="vd-frame">
    ${solid ? svg`<circle cx="200" cy="200" r="199" fill="#07090d"/>` : null}
    <circle cx="200" cy="200" r="189" fill="none" stroke="url(#vd-ring)" stroke-width="18"/>
    <circle cx="200" cy="200" r="198" fill="none" stroke="#3a4352" stroke-width="1.5"/>
    <circle cx="200" cy="200" r="179" fill="none" stroke="#05070a" stroke-width="3"/>
    ${studs}
    <g class="vd-rim">
      <circle cx="200" cy="200" r="196" fill="none" stroke="#ff9f1c" stroke-width="7" stroke-dasharray="70 120 30 160 90 140 40 581" filter="url(#vd-blur)" opacity=".9"/>
      <circle cx="200" cy="200" r="196" fill="none" stroke="#ffd27a" stroke-width="2" stroke-dasharray="70 120 30 160 90 140 40 581"/>
    </g>
  </g>`;
}

/** The door leaf: bolts, rotating rings, the wheel, the hub and the crown. */
function doorLeaf(): SVGTemplateResult {
  const bolts = Array.from({ length: 8 }, (_, i) => {
    const deg = i * 45 + 22.5;
    return svg`<g transform="rotate(${deg} 200 200)"><rect class="vd-bolt" style="--i:${i}" x="191" y="10" width="18" height="30" rx="3" fill="url(#vd-bolt)" stroke="#07090d" stroke-width="1.5"/></g>`;
  });
  const notches = Array.from({ length: 12 }, (_, i) => {
    const deg = i * 30;
    return svg`<rect transform="rotate(${deg} 200 200)" x="196" y="41" width="8" height="18" rx="1.5" fill="#0b0e14" stroke="#4b5566" stroke-width="1"/>`;
  });
  const spokes = [0, 120, 240].map(
    (deg) =>
      svg`<rect transform="rotate(${deg} 200 200)" x="195" y="92" width="10" height="56" rx="3" fill="url(#vd-ring)" stroke="#07090d" stroke-width="1.5"/>`,
  );
  const knobs = [0, 120, 240].map((deg) => {
    const [x, y] = polar(110, deg);
    return svg`<circle cx=${n(x)} cy=${n(y)} r="9" fill="url(#vd-ring)" stroke="#07090d" stroke-width="2"/>`;
  });
  return svg`<g class="vd-leaf">
    ${bolts}
    <circle cx="200" cy="200" r="172" fill="url(#vd-steel)" stroke="#05070a" stroke-width="3"/>
    <circle cx="200" cy="200" r="165" fill="none" stroke="rgba(255,255,255,.07)" stroke-width="1"/>
    <g class="vd-ring-a">
      <circle cx="200" cy="200" r="150" fill="none" stroke="#141921" stroke-width="22"/>
      <circle cx="200" cy="200" r="150" fill="none" stroke="#56627a" stroke-width="1.2" stroke-dasharray="3 9"/>
      <circle cx="200" cy="200" r="161" fill="none" stroke="#2c3440" stroke-width="1.5"/>
      ${notches}
    </g>
    <g class="vd-ring-b">
      <circle cx="200" cy="200" r="126" fill="none" stroke="#0e1218" stroke-width="10"/>
      <circle cx="200" cy="200" r="126" fill="none" stroke="#c98a2a" stroke-width="5" stroke-dasharray="1.6 9.4" opacity=".7"/>
      <circle cx="200" cy="200" r="132" fill="none" stroke="#ffb52e" stroke-width="1" opacity=".35"/>
    </g>
    <g class="vd-wheel">
      <circle cx="200" cy="200" r="110" fill="none" stroke="url(#vd-ring)" stroke-width="7"/>
      ${spokes} ${knobs}
    </g>
    <g class="vd-hub">
      <circle cx="200" cy="200" r="70" fill="url(#vd-core)" stroke="#05070a" stroke-width="3"/>
      <circle class="vd-hub-glow" cx="200" cy="200" r="66" fill="none" stroke="#ffae2b" stroke-width="6" filter="url(#vd-blur)"/>
      <circle cx="200" cy="200" r="66" fill="none" stroke="url(#vd-gold)" stroke-width="2.5"/>
      <circle cx="200" cy="200" r="58" fill="none" stroke="#ffcf6e" stroke-width="1" opacity=".35"/>
    </g>
    <g class="vd-emblem">
      <path class="vd-crown-glow" d=${CROWN} fill="none" stroke="#ff9f1c" stroke-width="12" stroke-linejoin="round" filter="url(#vd-blur2)"/>
      <path d=${CROWN} fill="rgba(255,174,43,.12)" stroke="url(#vd-gold)" stroke-width="6" stroke-linejoin="round"/>
      <rect x="164" y="232" width="72" height="7" rx="2" fill="url(#vd-gold)"/>
      <circle cx="158" cy="176" r="5" fill="url(#vd-gold)"/>
      <circle cx="200" cy="163" r="5.5" fill="url(#vd-gold)"/>
      <circle cx="242" cy="176" r="5" fill="url(#vd-gold)"/>
    </g>
    <g clip-path="url(#vd-clip)"><rect class="vd-sweep" x="-60" y="0" width="120" height="400" fill="url(#vd-sweep)"/></g>
  </g>`;
}

/**
 * The vault door. `part`: the whole door (hero), or the frame and leaf apart
 * (the opening swings the leaf away from its frame in 3D).
 */
export function vaultDoorArt(
  part: "all" | "frame" | "leaf" = "all",
): SVGTemplateResult {
  return svg`<svg class="vault-door-svg" viewBox="0 0 400 400" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    ${doorDefs()}
    ${part !== "leaf" ? doorFrame(part === "all") : null}
    ${part !== "frame" ? doorLeaf() : null}
  </svg>`;
}

// --- Small icons ---------------------------------------------------------------------

const icon = (body: SVGTemplateResult, cls = "") =>
  svg`<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const icons = {
  pass: () =>
    icon(
      svg`<path d="M3 7h18v3a2 2 0 0 0 0 4v3H3v-3a2 2 0 0 0 0-4z"/><path d="M14 7v10" stroke-dasharray="2 2"/>`,
    ),
  crates: () =>
    icon(svg`<path d="M3 8l2-3h14l2 3v11H3z"/><path d="M3 8h18M10 12h4"/>`),
  collection: () =>
    icon(
      svg`<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/><path d="M3 17.5l9 4.5 9-4.5" opacity=".6"/>`,
    ),
  lock: () =>
    svg`<svg class="ic lock" viewBox="0 0 24 24" aria-hidden="true"><rect x="4.5" y="10.5" width="15" height="11" rx="2.5" fill="currentColor"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" fill="none" stroke="currentColor" stroke-width="2.4"/><circle cx="12" cy="15.5" r="1.6" fill="#120a24"/></svg>`,
  check: () => icon(svg`<path d="M5 12.5l4.5 4.5L19 7.5" stroke-width="3"/>`),
  info: () =>
    icon(
      svg`<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5" stroke-width="2.4"/>`,
    ),
  host: () =>
    icon(
      svg`<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 9h8M8 13h5M8 17h3"/>`,
    ),
  close: () => icon(svg`<path d="M6 6l12 12M18 6L6 18" stroke-width="2.4"/>`),
  left: () => icon(svg`<path d="M15 5l-7 7 7 7" stroke-width="2.6"/>`),
  right: () => icon(svg`<path d="M9 5l7 7-7 7" stroke-width="2.6"/>`),
  arrow: () => icon(svg`<path d="M5 12h13M13 6l6 6-6 6" stroke-width="2.2"/>`),
};

/** The gold hexagon around the player's level (120x132, drawn past its box). */
export function hexBadge(): SVGTemplateResult {
  const outer = "60,8 109,36 109,96 60,124 11,96 11,36";
  const inner = "60,18 100,41 100,91 60,114 20,91 20,41";
  return svg`<svg viewBox="0 0 120 132" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <defs>
      <linearGradient id="hb-gold" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#fff1c2"/>
        <stop offset=".45" stop-color="#ffb52e"/>
        <stop offset="1" stop-color="#b3620a"/>
      </linearGradient>
      <radialGradient id="hb-fill" cx=".5" cy=".4" r=".6">
        <stop offset="0" stop-color="#2a1f0c"/>
        <stop offset="1" stop-color="#0b0c10"/>
      </radialGradient>
      <filter id="hb-blur" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="5"/></filter>
    </defs>
    <polygon class="hb-glow" points=${outer} fill="none" stroke="#ff9f1c" stroke-width="9" filter="url(#hb-blur)"/>
    <polygon points=${outer} fill="url(#hb-fill)" stroke="url(#hb-gold)" stroke-width="5" stroke-linejoin="round"/>
    <polygon points=${inner} fill="none" stroke="#ffcf6e" stroke-width="1.2" opacity=".45" stroke-linejoin="round"/>
  </svg>`;
}
