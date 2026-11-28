import { svg, SVGTemplateResult } from "lit";

// Battle pass test skins. Original placeholder artwork drawn as inline SVG:
// swap `art` for final assets once they exist. Every piece is a 120x120 tile,
// so one drawing serves as the inventory thumbnail and the large preview.
//
// The ids and rarities are mirrored as plain data in
// packages/shared/src/TestSkins.ts (for the dev Inventory and the server).
// The in-game territory textures resources/images/skins/test/<id>.png are
// seamless repeats designed after this art in scripts/genTestSkinTextures.ts:
// update them there when a skin's look changes.

export type SkinRarity = "common" | "rare" | "epic" | "legendary";

export interface TestSkin {
  id: string;
  /** en.json key under battle_pass_lab.skins */
  nameKey: string;
  rarity: SkinRarity;
  /** Accent colour used for glows and borders around the skin. */
  accent: string;
  art: () => SVGTemplateResult;
  /**
   * Earned only on the ranked progression tracks (src/client/ranked/): never
   * in a crate pool, so the crate odds stay exactly as shown.
   */
  rankedOnly?: boolean;
}

const frame = (inner: SVGTemplateResult): SVGTemplateResult => svg`
  <svg viewBox="0 0 120 120" xmlns="http://www.w3.org/2000/svg" role="img">
    ${inner}
  </svg>`;

// --- Common: clean military / field designs ---------------------------------

const fieldOlive = () =>
  frame(svg`
    <rect width="120" height="120" fill="#4b5a2e"/>
    <path d="M0 18c18-10 30 6 46-2s26-14 40-4 22 8 34 0v26c-16 10-28-4-44 4s-30 12-46 2S12 40 0 46z" fill="#6b7a3c"/>
    <path d="M0 70c14-8 28 4 42-2s24-16 40-6 26 10 38 2v24c-14 8-26-6-40 0s-28 14-42 4S12 86 0 92z" fill="#323d1e"/>
    <circle cx="30" cy="58" r="9" fill="#7d8b48"/>
    <circle cx="92" cy="44" r="7" fill="#2a3318"/>
    <path d="M60 30l7 14 15 2-11 10 3 15-14-7-14 7 3-15-11-10 15-2z" fill="#d9d3a3" opacity=".9"/>
  `);

const arcticGrid = () =>
  frame(svg`
    <defs>
      <pattern id="ag" width="15" height="15" patternUnits="userSpaceOnUse">
        <path d="M15 0H0v15" fill="none" stroke="#9cc9e6" stroke-width="1"/>
      </pattern>
    </defs>
    <rect width="120" height="120" fill="#e9f4fb"/>
    <rect width="120" height="120" fill="url(#ag)"/>
    <path d="M0 120L120 0v30L30 120z" fill="#bfe0f4" opacity=".7"/>
    <circle cx="60" cy="60" r="22" fill="none" stroke="#2f7fb8" stroke-width="5"/>
    <path d="M60 30v60M30 60h60" stroke="#2f7fb8" stroke-width="3"/>
  `);

const desertOps = () =>
  frame(svg`
    <defs>
      <pattern id="ds" width="20" height="20" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width="10" height="20" fill="#c9a66b"/>
        <rect x="10" width="10" height="20" fill="#b48c52"/>
      </pattern>
    </defs>
    <rect width="120" height="120" fill="url(#ds)"/>
    <rect x="18" y="44" width="84" height="32" rx="4" fill="#5b4326"/>
    <text x="60" y="66" text-anchor="middle" font-family="Arial Black, Arial" font-size="17" fill="#f1dfb7">OPS</text>
    <circle cx="20" cy="20" r="6" fill="#8a2b1f"/>
  `);

const harborSteel = () =>
  frame(svg`
    <defs>
      <pattern id="hx" width="24" height="21" patternUnits="userSpaceOnUse">
        <path d="M6 0h12l6 10.5-6 10.5H6L0 10.5z" fill="#4f6577" stroke="#2b3a46" stroke-width="2"/>
      </pattern>
      <linearGradient id="hs" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#ffffff" stop-opacity=".25"/>
        <stop offset=".5" stop-color="#ffffff" stop-opacity="0"/>
      </linearGradient>
    </defs>
    <rect width="120" height="120" fill="#33454f"/>
    <rect width="120" height="120" fill="url(#hx)"/>
    <rect width="120" height="120" fill="url(#hs)"/>
    <path d="M60 28l26 12v20c0 16-11 27-26 32-15-5-26-16-26-32V40z" fill="#22303a" stroke="#9fb7c9" stroke-width="3"/>
    <path d="M48 60h24M60 48v24" stroke="#9fb7c9" stroke-width="4"/>
  `);

// --- Rare: dark metal, purple neon, animated effects -------------------------

const voidSentinel = () =>
  frame(svg`
    <defs>
      <linearGradient id="vm" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#2a2733"/>
        <stop offset=".5" stop-color="#14121b"/>
        <stop offset="1" stop-color="#2e2a3a"/>
      </linearGradient>
      <filter id="vg"><feGaussianBlur stdDeviation="2.2"/></filter>
    </defs>
    <rect width="120" height="120" fill="url(#vm)"/>
    <g stroke="#b26bff" stroke-width="2" fill="none" opacity=".85">
      <path d="M0 30h30l10 10h30l10-10h40"/>
      <path d="M0 90h24l12-12h48l12 12h24"/>
      <path d="M60 0v20M60 100v20"/>
    </g>
    <g stroke="#d9a8ff" stroke-width="5" fill="none" filter="url(#vg)">
      <path d="M0 30h30l10 10h30l10-10h40">
        <animate attributeName="opacity" values=".2;1;.2" dur="2.4s" repeatCount="indefinite"/>
      </path>
    </g>
    <path d="M60 34l22 26-22 26-22-26z" fill="#1b1724" stroke="#c48bff" stroke-width="3"/>
    <circle cx="60" cy="60" r="7" fill="#e2c2ff">
      <animate attributeName="r" values="5;8;5" dur="1.8s" repeatCount="indefinite"/>
    </circle>
  `);

const neonFrontline = () =>
  frame(svg`
    <defs><filter id="nf"><feGaussianBlur stdDeviation="2.5"/></filter></defs>
    <rect width="120" height="120" fill="#07060d"/>
    <g fill="none" stroke-width="6" stroke-linejoin="round">
      <path d="M10 40l30 20-30 20" stroke="#ff3fd2" filter="url(#nf)"/>
      <path d="M10 40l30 20-30 20" stroke="#ff9bea" stroke-width="2"/>
      <path d="M45 40l30 20-30 20" stroke="#8a5cff" filter="url(#nf)"/>
      <path d="M45 40l30 20-30 20" stroke="#c6b3ff" stroke-width="2"/>
      <path d="M80 40l30 20-30 20" stroke="#36e6ff" filter="url(#nf)"/>
      <path d="M80 40l30 20-30 20" stroke="#b3f5ff" stroke-width="2"/>
    </g>
    <rect x="0" y="0" width="120" height="120" fill="#07060d">
      <animate attributeName="x" values="0;120" dur="2.2s" repeatCount="indefinite"/>
      <animate attributeName="opacity" values=".85;0" dur="2.2s" repeatCount="indefinite"/>
    </rect>
    <path d="M0 104h120M0 16h120" stroke="#ff3fd2" stroke-width="1" opacity=".6"/>
  `);

const obsidianCrown = () =>
  frame(svg`
    <defs>
      <linearGradient id="oc" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#1d1a24"/>
        <stop offset="1" stop-color="#0b0a10"/>
      </linearGradient>
      <linearGradient id="og" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stop-color="#ffd27a"/>
        <stop offset=".5" stop-color="#e7a6ff"/>
        <stop offset="1" stop-color="#ffd27a"/>
      </linearGradient>
      <linearGradient id="os" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stop-color="#fff" stop-opacity="0"/>
        <stop offset=".5" stop-color="#fff" stop-opacity=".35"/>
        <stop offset="1" stop-color="#fff" stop-opacity="0"/>
      </linearGradient>
    </defs>
    <rect width="120" height="120" fill="url(#oc)"/>
    <path d="M0 0l40 30L0 60zM120 0L80 30l40 30zM0 120l40-30L0 60zM120 120L80 90l40-30z" fill="#26222f"/>
    <path d="M28 82l6-36 16 16 10-24 10 24 16-16 6 36z" fill="#16131c" stroke="url(#og)" stroke-width="3"/>
    <rect x="28" y="84" width="64" height="8" rx="2" fill="url(#og)"/>
    <rect x="-60" y="0" width="60" height="120" fill="url(#os)" transform="skewX(-20)">
      <animate attributeName="x" values="-60;180" dur="3s" repeatCount="indefinite"/>
    </rect>
  `);

const plasmaRift = () =>
  frame(svg`
    <defs>
      <radialGradient id="pr" cx=".5" cy=".5" r=".7">
        <stop offset="0" stop-color="#3a0f63"/>
        <stop offset="1" stop-color="#0d0418"/>
      </radialGradient>
      <filter id="pg"><feGaussianBlur stdDeviation="3"/></filter>
    </defs>
    <rect width="120" height="120" fill="url(#pr)"/>
    <path d="M58 0l-8 30 14 12-12 22 10 16-6 40" fill="none" stroke="#d56bff" stroke-width="9" filter="url(#pg)">
      <animate attributeName="stroke-width" values="6;12;6" dur="1.6s" repeatCount="indefinite"/>
    </path>
    <path d="M58 0l-8 30 14 12-12 22 10 16-6 40" fill="none" stroke="#fbe6ff" stroke-width="2.5"/>
    <g fill="#f0b8ff">
      <circle cx="30" cy="40" r="2"><animate attributeName="cy" values="40;20;40" dur="3s" repeatCount="indefinite"/></circle>
      <circle cx="90" cy="70" r="2.5"><animate attributeName="cy" values="70;48;70" dur="2.6s" repeatCount="indefinite"/></circle>
      <circle cx="80" cy="25" r="1.6"><animate attributeName="cy" values="25;10;25" dur="2.2s" repeatCount="indefinite"/></circle>
      <circle cx="26" cy="92" r="2"><animate attributeName="cy" values="92;74;92" dur="3.4s" repeatCount="indefinite"/></circle>
    </g>
  `);

// --- Legendary: gold, radiant, the one everybody wants -----------------------

const sovereignAurum = () =>
  frame(svg`
    <defs>
      <radialGradient id="sa-bg" cx=".5" cy=".45" r=".75">
        <stop offset="0" stop-color="#5a3a05"/>
        <stop offset=".55" stop-color="#241503"/>
        <stop offset="1" stop-color="#0c0702"/>
      </radialGradient>
      <linearGradient id="sa-gold" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#fff4c2"/>
        <stop offset=".35" stop-color="#ffd34d"/>
        <stop offset=".7" stop-color="#e09b12"/>
        <stop offset="1" stop-color="#fff0a8"/>
      </linearGradient>
      <linearGradient id="sa-shine" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stop-color="#fff" stop-opacity="0"/>
        <stop offset=".5" stop-color="#fff" stop-opacity=".55"/>
        <stop offset="1" stop-color="#fff" stop-opacity="0"/>
      </linearGradient>
      <filter id="sa-glow"><feGaussianBlur stdDeviation="3"/></filter>
    </defs>
    <rect width="120" height="120" fill="url(#sa-bg)"/>
    <g transform="translate(60 56)">
      <g fill="#ffcf40" opacity=".22">
        <animateTransform attributeName="transform" type="rotate" from="0" to="360" dur="14s" repeatCount="indefinite"/>
        <path d="M0-70l5 62-5 8-5-8z"/><path d="M0 70l5-62-5-8-5 8z"/>
        <path d="M-70 0l62 5 8-5-8-5z"/><path d="M70 0l-62 5-8-5 8-5z"/>
        <path d="M-50-50l47 41 3 9-9-3z"/><path d="M50 50l-47-41-3-9 9 3z"/>
        <path d="M50-50l-41 47-9 3 3-9z"/><path d="M-50 50l41-47 9-3-3 9z"/>
      </g>
    </g>
    <path d="M60 22l26 12v22c0 18-12 30-26 36-14-6-26-18-26-36V34z" fill="url(#sa-gold)" filter="url(#sa-glow)" opacity=".7"/>
    <path d="M60 22l26 12v22c0 18-12 30-26 36-14-6-26-18-26-36V34z" fill="#1d1203" stroke="url(#sa-gold)" stroke-width="4"/>
    <path d="M44 62l4-18 7 8 5-12 5 12 7-8 4 18z" fill="url(#sa-gold)"/>
    <rect x="44" y="64" width="32" height="5" rx="1.5" fill="url(#sa-gold)"/>
    <g fill="#fff6d0">
      <circle cx="24" cy="26" r="1.6"><animate attributeName="opacity" values="0;1;0" dur="1.8s" repeatCount="indefinite"/></circle>
      <circle cx="98" cy="34" r="2"><animate attributeName="opacity" values="0;1;0" dur="2.3s" begin=".6s" repeatCount="indefinite"/></circle>
      <circle cx="92" cy="96" r="1.4"><animate attributeName="opacity" values="0;1;0" dur="2s" begin="1.1s" repeatCount="indefinite"/></circle>
      <circle cx="28" cy="92" r="1.8"><animate attributeName="opacity" values="0;1;0" dur="2.6s" begin=".3s" repeatCount="indefinite"/></circle>
    </g>
    <rect x="-70" y="0" width="50" height="120" fill="url(#sa-shine)" transform="skewX(-18)">
      <animate attributeName="x" values="-70;190" dur="2.6s" repeatCount="indefinite"/>
    </rect>
  `);

// --- Ranked rewards: common frontline designs (levels 10-90) -----------------

const trenchLine = () =>
  frame(svg`
    <rect width="120" height="120" fill="#5a4330"/>
    <path d="M0 30c20 6 30-8 50-2s34 10 70-4v14c-30 12-48 4-68-1S18 46 0 42z" fill="#6f553c"/>
    <path d="M-4 78l24-18 22 18 22-18 22 18 22-18 16 12" fill="none" stroke="#2b1e13" stroke-width="16" stroke-linejoin="round"/>
    <path d="M-4 78l24-18 22 18 22-18 22 18 22-18 16 12" fill="none" stroke="#8a6a49" stroke-width="3" stroke-linejoin="round" transform="translate(0 -9)"/>
    <g fill="#b9a06e" stroke="#6b5434" stroke-width="1.5">
      <rect x="10" y="94" width="20" height="10" rx="5"/><rect x="32" y="94" width="20" height="10" rx="5"/>
      <rect x="54" y="94" width="20" height="10" rx="5"/><rect x="76" y="94" width="20" height="10" rx="5"/>
      <rect x="21" y="84" width="20" height="10" rx="5"/><rect x="43" y="84" width="20" height="10" rx="5"/>
      <rect x="65" y="84" width="20" height="10" rx="5"/>
    </g>
    <path d="M0 16h120" stroke="#cfc6b0" stroke-width="1.5"/>
    <path d="M10 12l8 8M18 12l-8 8M50 12l8 8M58 12l-8 8M90 12l8 8M98 12l-8 8" stroke="#cfc6b0" stroke-width="1.5"/>
  `);

const nightVision = () =>
  frame(svg`
    <defs>
      <pattern id="nv-grid" width="15" height="15" patternUnits="userSpaceOnUse">
        <path d="M15 0H0v15" fill="none" stroke="#1d5f33" stroke-width="1"/>
      </pattern>
      <pattern id="nv-scan" width="4" height="4" patternUnits="userSpaceOnUse">
        <rect width="4" height="1" fill="#7dff9b" opacity=".07"/>
      </pattern>
      <radialGradient id="nv-vig" cx=".5" cy=".5" r=".7">
        <stop offset=".55" stop-color="#000" stop-opacity="0"/>
        <stop offset="1" stop-color="#000" stop-opacity=".75"/>
      </radialGradient>
      <filter id="nv-g"><feGaussianBlur stdDeviation="2"/></filter>
    </defs>
    <rect width="120" height="120" fill="#06180c"/>
    <rect width="120" height="120" fill="url(#nv-grid)"/>
    <g fill="none" stroke="#5dff86" stroke-width="5" filter="url(#nv-g)" opacity=".6">
      <circle cx="60" cy="60" r="28"/>
    </g>
    <g fill="none" stroke="#a4ffb8" stroke-width="2">
      <circle cx="60" cy="60" r="28"/>
      <path d="M60 22v20M60 78v20M22 60h20M78 60h20"/>
      <circle cx="60" cy="60" r="3" fill="#d6ffe0"/>
    </g>
    <g fill="#7dff9b" font-family="monospace" font-size="8" opacity=".85">
      <text x="8" y="14">NV-2</text><text x="86" y="112">+04</text>
    </g>
    <rect width="120" height="120" fill="url(#nv-scan)"/>
    <rect y="0" width="120" height="10" fill="#7dff9b" opacity=".12">
      <animate attributeName="y" values="-10;120" dur="2.8s" repeatCount="indefinite"/>
    </rect>
    <rect width="120" height="120" fill="url(#nv-vig)"/>
  `);

const hazardChevron = () =>
  frame(svg`
    <defs>
      <pattern id="hz-stripe" width="24" height="24" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width="12" height="24" fill="#f5c400"/>
        <rect x="12" width="12" height="24" fill="#16140f"/>
      </pattern>
    </defs>
    <rect width="120" height="120" fill="#1f1d18"/>
    <rect y="0" width="120" height="22" fill="url(#hz-stripe)"/>
    <rect y="98" width="120" height="22" fill="url(#hz-stripe)"/>
    <path d="M0 22h120M0 98h120" stroke="#0c0b08" stroke-width="3"/>
    <g fill="#f5c400" stroke="#0c0b08" stroke-width="2" stroke-linejoin="round">
      <path d="M30 76l30-22 30 22v-14L60 40 30 62z"/>
      <path d="M30 92l30-22 30 22v-10L60 60 30 82z" opacity=".75"/>
    </g>
    <circle cx="14" cy="60" r="3" fill="#8a8370"/><circle cx="106" cy="60" r="3" fill="#8a8370"/>
  `);

// Ocean digital camo: a fixed 10x10 grid of 12px pixels.
const MARINE_PIXELS = (() => {
  const colors = ["#16233d", "#24406b", "#3b6aa3", "#0d1628"];
  let seed = 41;
  const out: { x: number; y: number; c: string }[] = [];
  for (let y = 0; y < 10; y++) {
    for (let x = 0; x < 10; x++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      out.push({ x: x * 12, y: y * 12, c: colors[seed % colors.length] });
    }
  }
  return out;
})();

const marinePixel = () =>
  frame(svg`
    <rect width="120" height="120" fill="#1b2d4d"/>
    ${MARINE_PIXELS.map((p) => svg`<rect x=${p.x} y=${p.y} width="12" height="12" fill=${p.c}/>`)}
    <g transform="translate(60 60)">
      <circle r="24" fill="#0d1628" stroke="#9cc4ef" stroke-width="3"/>
      <path d="M0-14v28M-10 4c2 8 18 8 20 0M-7-10h14" fill="none" stroke="#9cc4ef" stroke-width="3.5" stroke-linecap="round"/>
      <circle cy="-16" r="3" fill="none" stroke="#9cc4ef" stroke-width="2.5"/>
    </g>
  `);

const radarSweep = () =>
  frame(svg`
    <defs>
      <radialGradient id="rs-bg" cx=".5" cy=".5" r=".7">
        <stop offset="0" stop-color="#0b3d3d"/>
        <stop offset="1" stop-color="#041a1c"/>
      </radialGradient>
      <linearGradient id="rs-beam" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stop-color="#5ef2dc" stop-opacity="0"/>
        <stop offset="1" stop-color="#5ef2dc" stop-opacity=".55"/>
      </linearGradient>
    </defs>
    <rect width="120" height="120" fill="url(#rs-bg)"/>
    <g fill="none" stroke="#1fa39a" stroke-width="1.5">
      <circle cx="60" cy="60" r="16"/><circle cx="60" cy="60" r="32"/><circle cx="60" cy="60" r="48"/>
      <path d="M60 8v104M8 60h104" opacity=".6"/>
    </g>
    <g>
      <animateTransform attributeName="transform" type="rotate" from="0 60 60" to="360 60 60" dur="4s" repeatCount="indefinite"/>
      <path d="M60 60L108 60A48 48 0 0 0 94 26z" fill="url(#rs-beam)"/>
      <path d="M60 60h48" stroke="#a8fff1" stroke-width="2"/>
    </g>
    <g fill="#a8fff1">
      <circle cx="84" cy="44" r="3"><animate attributeName="opacity" values="1;.2;1" dur="4s" repeatCount="indefinite"/></circle>
      <circle cx="40" cy="80" r="2.5"><animate attributeName="opacity" values=".2;1;.2" dur="4s" repeatCount="indefinite"/></circle>
      <circle cx="70" cy="92" r="2"><animate attributeName="opacity" values=".6;.1;.6" dur="4s" repeatCount="indefinite"/></circle>
    </g>
  `);

// --- Epic: crimson ember, the ranked level 100 reward ------------------------

const infernoVanguard = () =>
  frame(svg`
    <defs>
      <radialGradient id="iv-bg" cx=".5" cy=".62" r=".75">
        <stop offset="0" stop-color="#6b1206"/>
        <stop offset=".5" stop-color="#2a0705"/>
        <stop offset="1" stop-color="#0d0303"/>
      </radialGradient>
      <linearGradient id="iv-fire" x1="0" y1="1" x2="0" y2="0">
        <stop offset="0" stop-color="#ff2d2d"/>
        <stop offset=".55" stop-color="#ff6a1f"/>
        <stop offset="1" stop-color="#ffd2a1"/>
      </linearGradient>
      <linearGradient id="iv-plate" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#3a0d0a"/>
        <stop offset="1" stop-color="#160505"/>
      </linearGradient>
      <filter id="iv-glow"><feGaussianBlur stdDeviation="2.6"/></filter>
    </defs>
    <rect width="120" height="120" fill="url(#iv-bg)"/>
    <g fill="none" stroke-linejoin="round">
      <path d="M0 96l18-6 10 8 16-10 14 6M120 92l-16-4-10 8-14-8M8 20l14 10 4 14M112 24l-12 8-2 16" stroke="#ff3b1f" stroke-width="6" filter="url(#iv-glow)">
        <animate attributeName="opacity" values=".45;1;.45" dur="1.7s" repeatCount="indefinite"/>
      </path>
      <path d="M0 96l18-6 10 8 16-10 14 6M120 92l-16-4-10 8-14-8M8 20l14 10 4 14M112 24l-12 8-2 16" stroke="#ffb27a" stroke-width="1.6"/>
    </g>
    <path d="M60 18c10 14 26 22 26 44 0 18-12 30-26 36-14-6-26-18-26-36 0-22 16-30 26-44z" fill="url(#iv-fire)" filter="url(#iv-glow)" opacity=".8">
      <animate attributeName="opacity" values=".55;.95;.55" dur="1.3s" repeatCount="indefinite"/>
    </path>
    <path d="M60 30l24 12v18c0 16-10 26-24 32-14-6-24-16-24-32V42z" fill="url(#iv-plate)" stroke="#ff4d2e" stroke-width="3"/>
    <path d="M44 70l16-12 16 12v-9L60 49 44 61z" fill="url(#iv-fire)"/>
    <path d="M44 56l16-12 16 12v-8L60 36 44 48z" fill="url(#iv-fire)" opacity=".8"/>
    <g fill="#ffb27a">
      <circle cx="28" cy="100" r="1.8"><animate attributeName="cy" values="104;64" dur="2.4s" repeatCount="indefinite"/><animate attributeName="opacity" values="1;0" dur="2.4s" repeatCount="indefinite"/></circle>
      <circle cx="92" cy="100" r="2.2"><animate attributeName="cy" values="106;58" dur="2.9s" begin=".7s" repeatCount="indefinite"/><animate attributeName="opacity" values="1;0" dur="2.9s" begin=".7s" repeatCount="indefinite"/></circle>
      <circle cx="74" cy="100" r="1.4"><animate attributeName="cy" values="110;70" dur="2.1s" begin="1.2s" repeatCount="indefinite"/><animate attributeName="opacity" values="1;0" dur="2.1s" begin="1.2s" repeatCount="indefinite"/></circle>
      <circle cx="44" cy="100" r="1.6"><animate attributeName="cy" values="112;66" dur="2.6s" begin=".3s" repeatCount="indefinite"/><animate attributeName="opacity" values="1;0" dur="2.6s" begin=".3s" repeatCount="indefinite"/></circle>
    </g>
  `);

export const TEST_SKINS: readonly TestSkin[] = [
  {
    id: "field_olive",
    nameKey: "field_olive",
    rarity: "common",
    accent: "#9bb062",
    art: fieldOlive,
  },
  {
    id: "arctic_grid",
    nameKey: "arctic_grid",
    rarity: "common",
    accent: "#7cc4f0",
    art: arcticGrid,
  },
  {
    id: "desert_ops",
    nameKey: "desert_ops",
    rarity: "common",
    accent: "#d6b075",
    art: desertOps,
  },
  {
    id: "harbor_steel",
    nameKey: "harbor_steel",
    rarity: "common",
    accent: "#9fb7c9",
    art: harborSteel,
  },
  {
    id: "void_sentinel",
    nameKey: "void_sentinel",
    rarity: "rare",
    accent: "#b26bff",
    art: voidSentinel,
  },
  {
    id: "neon_frontline",
    nameKey: "neon_frontline",
    rarity: "rare",
    accent: "#ff3fd2",
    art: neonFrontline,
  },
  {
    id: "obsidian_crown",
    nameKey: "obsidian_crown",
    rarity: "rare",
    accent: "#e7a6ff",
    art: obsidianCrown,
  },
  {
    id: "plasma_rift",
    nameKey: "plasma_rift",
    rarity: "rare",
    accent: "#d56bff",
    art: plasmaRift,
  },
  {
    id: "sovereign_aurum",
    nameKey: "sovereign_aurum",
    rarity: "legendary",
    accent: "#ffcf40",
    art: sovereignAurum,
  },
  {
    id: "trench_line",
    nameKey: "trench_line",
    rarity: "common",
    accent: "#b9a06e",
    art: trenchLine,
    rankedOnly: true,
  },
  {
    id: "night_vision",
    nameKey: "night_vision",
    rarity: "common",
    accent: "#5dff86",
    art: nightVision,
    rankedOnly: true,
  },
  {
    id: "hazard_chevron",
    nameKey: "hazard_chevron",
    rarity: "common",
    accent: "#f5c400",
    art: hazardChevron,
    rankedOnly: true,
  },
  {
    id: "marine_pixel",
    nameKey: "marine_pixel",
    rarity: "common",
    accent: "#6f9fd8",
    art: marinePixel,
    rankedOnly: true,
  },
  {
    id: "radar_sweep",
    nameKey: "radar_sweep",
    rarity: "common",
    accent: "#5ef2dc",
    art: radarSweep,
    rankedOnly: true,
  },
  {
    id: "inferno_vanguard",
    nameKey: "inferno_vanguard",
    rarity: "epic",
    accent: "#ff4d2e",
    art: infernoVanguard,
    rankedOnly: true,
  },
];

export function skinById(id: string): TestSkin | undefined {
  return TEST_SKINS.find((s) => s.id === id);
}

/** The one legendary skin: in every crate, at LEGENDARY_CHANCE. */
export const LEGENDARY_SKIN_ID = "sovereign_aurum";

/** A crate's drop pool: the skins of that rarity, minus ranked-only ones. */
export function skinPool(rarity: SkinRarity): readonly TestSkin[] {
  return TEST_SKINS.filter((s) => s.rarity === rarity && !s.rankedOnly);
}

/** Every skin of a rarity, ranked-only ones included (the Collection). */
export function skinsOfRarity(rarity: SkinRarity): readonly TestSkin[] {
  return TEST_SKINS.filter((s) => s.rarity === rarity);
}
