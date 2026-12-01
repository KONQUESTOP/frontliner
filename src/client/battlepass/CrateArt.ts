import { svg, SVGTemplateResult } from "lit";

export type CrateKind = "common" | "rare";

// The two vault crates, drawn as layered SVG so the lid can be animated apart
// from the body: an armoured strongbox seen from the front and a little
// above, with neon strips in the crate's colour (common blue, rare purple)
// and the crown emblem on its front plate. Both use a 240x210 viewBox; the
// lid group is `.crate-lid` (its hinge line is y=80) and the light inside is
// `.crate-glow`, for the opening animation. `pedestalArt` is the glowing
// plinth a crate stands on.

const NEON: Record<CrateKind, { c: string; light: string; deep: string }> = {
  common: { c: "#38a8ff", light: "#bfe3ff", deep: "#0b4f99" },
  rare: { c: "#b05cff", light: "#ead4ff", deep: "#5b1aa8" },
};

export function crateNeon(kind: CrateKind): string {
  return NEON[kind].c;
}

const CROWN =
  "M104 160 L100 132 L113 143 L120 126 L127 143 L140 132 L136 160 Z";

export function crateArt(kind: CrateKind): SVGTemplateResult {
  const k = NEON[kind];
  const id = (s: string) => `cr-${kind}-${s}`;
  const url = (s: string) => `url(#${id(s)})`;
  const neon = (d: string, w = 3) => svg`
    <path d=${d} fill="none" stroke=${k.c} stroke-width=${w * 3} opacity=".55" filter=${url("blur")} stroke-linecap="round" stroke-linejoin="round"/>
    <path d=${d} fill="none" stroke=${k.light} stroke-width=${w * 0.55} stroke-linecap="round" stroke-linejoin="round"/>
    <path d=${d} fill="none" stroke=${k.c} stroke-width=${w} opacity=".85" stroke-linecap="round" stroke-linejoin="round"/>`;
  return svg`
  <svg viewBox="0 0 240 210" xmlns="http://www.w3.org/2000/svg" class="crate-svg crate-${kind}" aria-hidden="true">
    <defs>
      <linearGradient id=${id("face")} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#2e3644"/>
        <stop offset=".55" stop-color="#171c25"/>
        <stop offset="1" stop-color="#0c0f15"/>
      </linearGradient>
      <linearGradient id=${id("side")} x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stop-color="#0b0e13"/>
        <stop offset="1" stop-color="#232a35"/>
      </linearGradient>
      <linearGradient id=${id("top")} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#4a5466"/>
        <stop offset="1" stop-color="#262d39"/>
      </linearGradient>
      <linearGradient id=${id("band")} x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stop-color="#141921"/>
        <stop offset=".5" stop-color="#2b3341"/>
        <stop offset="1" stop-color="#141921"/>
      </linearGradient>
      <radialGradient id=${id("light")} cx=".5" cy=".5" r=".5">
        <stop offset="0" stop-color="#ffffff" stop-opacity=".95"/>
        <stop offset=".35" stop-color=${k.light} stop-opacity=".8"/>
        <stop offset="1" stop-color=${k.c} stop-opacity="0"/>
      </radialGradient>
      <filter id=${id("blur")} x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="3"/></filter>
    </defs>
    <ellipse cx="120" cy="196" rx="100" ry="9" fill="#000" opacity=".55"/>
    <g class="crate-glow"><ellipse cx="120" cy="84" rx="110" ry="34" fill=${url("light")}/></g>
    <g class="crate-body">
      <path d="M18 104 L34 96 V190 L18 180 Z" fill=${url("side")} stroke="#06080b" stroke-width="2"/>
      <path d="M222 104 L206 96 V190 L222 180 Z" fill=${url("side")} stroke="#06080b" stroke-width="2"/>
      <path d="M30 96 H210 L218 106 V182 L208 192 H32 L22 182 V106 Z" fill=${url("face")} stroke="#06080b" stroke-width="2.5"/>
      <path d="M34 100 H206" stroke="rgba(255,255,255,.12)" stroke-width="1"/>
      <!-- armoured corner brackets -->
      <path d="M22 106 L30 96 H64 L57 105 H34 V134 L22 142 Z" fill=${url("top")} stroke="#06080b" stroke-width="1.8"/>
      <path d="M218 106 L210 96 H176 L183 105 H206 V134 L218 142 Z" fill=${url("top")} stroke="#06080b" stroke-width="1.8"/>
      <path d="M31 99 H60 M209 99 H180" stroke="rgba(255,255,255,.18)" stroke-width="1"/>
      <path d="M22 140 H52 M188 140 H218" stroke="#06080b" stroke-width="2"/>
      <rect x="22" y="160" width="26" height="30" rx="3" fill="#1d232d" stroke="#06080b" stroke-width="1.5"/>
      <rect x="192" y="160" width="26" height="30" rx="3" fill="#1d232d" stroke="#06080b" stroke-width="1.5"/>
      <g fill="#8d97a8"><circle cx="28" cy="166" r="1.8"/><circle cx="42" cy="184" r="1.8"/><circle cx="212" cy="166" r="1.8"/><circle cx="198" cy="184" r="1.8"/></g>
      ${neon("M44 112 V150 L54 160")}
      ${neon("M196 112 V150 L186 160")}
      ${neon("M78 184 H162", 2.5)}
      <path d="M90 118 H150 L156 124 V170 L150 176 H90 L84 170 V124 Z" fill="#0a0d12" stroke="#2f3846" stroke-width="2"/>
      ${neon(CROWN, 2.6)}
      <rect x="104" y="164" width="32" height="3.5" rx="1" fill=${k.c} opacity=".9"/>
    </g>
    <g class="crate-lid">
      <path d="M44 48 H196 L224 80 H16 Z" fill=${url("top")} stroke="#06080b" stroke-width="2.5"/>
      <path d="M58 54 H182 L196 72 H44 Z" fill="none" stroke="rgba(255,255,255,.07)" stroke-width="1.2"/>
      <path d="M16 80 L44 48 H66 L42 80 Z" fill="#3b4453" stroke="#06080b" stroke-width="1.8"/>
      <path d="M224 80 L196 48 H174 L198 80 Z" fill="#3b4453" stroke="#06080b" stroke-width="1.8"/>
      <path d="M46 50 H64 M194 50 H176" stroke="rgba(255,255,255,.22)" stroke-width="1"/>
      ${neon("M52 52 H188", 2)}
      <rect x="98" y="56" width="44" height="10" rx="3" fill="#141921" stroke="#06080b" stroke-width="1.5"/>
      <path d="M16 80 H224 V98 L216 106 H24 L16 98 Z" fill=${url("band")} stroke="#06080b" stroke-width="2.5"/>
      ${neon("M30 92 H92 M148 92 H210", 2.2)}
      <rect x="106" y="84" width="28" height="16" rx="2" fill="#0a0d12" stroke=${k.c} stroke-width="1.5"/>
      <circle cx="120" cy="92" r="3" fill=${k.light}/>
    </g>
  </svg>`;
}

/**
 * The plinth under a crate: a two-step steel drum (a wide base and a raised
 * top) with amber rims and the crate's colour glowing in its top rings.
 */
export function pedestalArt(kind: CrateKind): SVGTemplateResult {
  const k = NEON[kind];
  const id = (s: string) => `pd-${kind}-${s}`;
  const url = (s: string) => `url(#${id(s)})`;
  // Vertical ribs on the drum's side, spaced as on a cylinder.
  const ribs = [-0.82, -0.56, -0.28, 0, 0.28, 0.56, 0.82].map((t) => {
    const x = 150 + t * 128;
    const y = 38 + Math.sqrt(1 - t * t) * 24;
    return svg`<path d=${`M${x.toFixed(1)} ${(y + 3).toFixed(1)} V${(y + 17).toFixed(1)}`} stroke="#05070a" stroke-width="2"/>
      <path d=${`M${(x + 1.6).toFixed(1)} ${(y + 3).toFixed(1)} V${(y + 17).toFixed(1)}`} stroke="rgba(255,255,255,.06)" stroke-width="1"/>`;
  });
  return svg`
  <svg viewBox="0 0 300 96" xmlns="http://www.w3.org/2000/svg" class="pedestal-svg" aria-hidden="true">
    <defs>
      <linearGradient id=${id("side")} x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stop-color="#06080b"/>
        <stop offset=".3" stop-color="#1a2029"/>
        <stop offset=".55" stop-color="#2a313d"/>
        <stop offset="1" stop-color="#06080b"/>
      </linearGradient>
      <linearGradient id=${id("base")} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#1b2029"/>
        <stop offset="1" stop-color="#0a0d12"/>
      </linearGradient>
      <radialGradient id=${id("top")} cx=".5" cy=".45" r=".55">
        <stop offset="0" stop-color=${k.c} stop-opacity=".6"/>
        <stop offset=".55" stop-color="#171c25"/>
        <stop offset="1" stop-color="#0e1117"/>
      </radialGradient>
      <filter id=${id("blur")} x="-20%" y="-60%" width="140%" height="220%"><feGaussianBlur stdDeviation="3.5"/></filter>
    </defs>
    <ellipse cx="150" cy="80" rx="146" ry="14" fill="#000" opacity=".6"/>
    <path d="M4 66 V74 A146 18 0 0 0 296 74 V66 Z" fill=${url("side")}/>
    <ellipse cx="150" cy="66" rx="146" ry="18" fill=${url("base")} stroke="#2b3240" stroke-width="1.5"/>
    <path d="M4 74 A146 18 0 0 0 296 74" fill="none" stroke="#ff9f1c" stroke-width="4" opacity=".55" filter=${url("blur")}/>
    <path d="M4 74 A146 18 0 0 0 296 74" fill="none" stroke="#ffc35a" stroke-width="1.3"/>
    <path d="M22 38 V56 A128 24 0 0 0 278 56 V38 Z" fill=${url("side")} stroke="#05070a" stroke-width="1.5"/>
    ${ribs}
    <path d="M22 56 A128 24 0 0 0 278 56" fill="none" stroke=${k.c} stroke-width="5" opacity=".55" filter=${url("blur")}/>
    <path d="M22 56 A128 24 0 0 0 278 56" fill="none" stroke=${k.light} stroke-width="1.2" opacity=".85"/>
    <ellipse cx="150" cy="38" rx="128" ry="24" fill=${url("top")} stroke="#2b3240" stroke-width="2"/>
    <ellipse class="pd-ring" cx="150" cy="38" rx="128" ry="24" fill="none" stroke="#ffae2b" stroke-width="5" opacity=".5" filter=${url("blur")}/>
    <ellipse cx="150" cy="38" rx="128" ry="24" fill="none" stroke="#ffc35a" stroke-width="1.5"/>
    <ellipse class="pd-ring" cx="150" cy="38" rx="94" ry="17" fill="none" stroke=${k.c} stroke-width="6" opacity=".75" filter=${url("blur")}/>
    <ellipse cx="150" cy="38" rx="94" ry="17" fill="none" stroke=${k.light} stroke-width="1.4"/>
    <ellipse cx="150" cy="38" rx="62" ry="10" fill="none" stroke="rgba(255,255,255,.08)" stroke-width="1"/>
  </svg>`;
}
