import { svg, SVGTemplateResult } from "lit";

export type CrateKind = "common" | "rare";

// Two crates drawn as layered SVG so the lid can be animated apart from the
// body. Original placeholder artwork. Both use a 200x200 viewBox; the lid group
// is `.crate-lid` and the glow group `.crate-glow` for the opening animation.

const commonCrate = (): SVGTemplateResult => svg`
  <svg viewBox="0 0 200 200" xmlns="http://www.w3.org/2000/svg" class="crate-svg">
    <defs>
      <linearGradient id="cc-body" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#6f7b46"/>
        <stop offset="1" stop-color="#3f4826"/>
      </linearGradient>
      <linearGradient id="cc-lid" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#85924f"/>
        <stop offset="1" stop-color="#56622f"/>
      </linearGradient>
      <radialGradient id="cc-light" cx=".5" cy=".5" r=".5">
        <stop offset="0" stop-color="#fff3c4" stop-opacity=".9"/>
        <stop offset="1" stop-color="#fff3c4" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <ellipse cx="100" cy="182" rx="74" ry="9" fill="#000" opacity=".45"/>
    <g class="crate-glow"><ellipse cx="100" cy="78" rx="70" ry="26" fill="url(#cc-light)"/></g>
    <g class="crate-body">
      <rect x="30" y="80" width="140" height="96" rx="6" fill="url(#cc-body)" stroke="#262c15" stroke-width="3"/>
      <path d="M30 104h140M30 152h140" stroke="#2c3318" stroke-width="3"/>
      <rect x="22" y="80" width="16" height="96" rx="3" fill="#2d331a"/>
      <rect x="162" y="80" width="16" height="96" rx="3" fill="#2d331a"/>
      <g fill="#a7a98f">
        <circle cx="30" cy="90" r="2.5"/><circle cx="30" cy="166" r="2.5"/>
        <circle cx="170" cy="90" r="2.5"/><circle cx="170" cy="166" r="2.5"/>
      </g>
      <rect x="72" y="116" width="56" height="26" rx="3" fill="#d6cf9a"/>
      <text x="100" y="134" text-anchor="middle" font-family="Arial Black, Arial" font-size="12" fill="#3a4022">SUPPLY</text>
      <path d="M44 120l12 12M52 112l20 20" stroke="#e9c84a" stroke-width="5" opacity=".75"/>
      <rect x="92" y="96" width="16" height="16" rx="2" fill="#2d331a" stroke="#c9b45a" stroke-width="2"/>
    </g>
    <g class="crate-lid">
      <rect x="24" y="60" width="152" height="26" rx="5" fill="url(#cc-lid)" stroke="#262c15" stroke-width="3"/>
      <path d="M40 64v18M160 64v18" stroke="#2c3318" stroke-width="4"/>
      <rect x="84" y="52" width="32" height="10" rx="3" fill="#2d331a"/>
    </g>
  </svg>`;

const rareCrate = (): SVGTemplateResult => svg`
  <svg viewBox="0 0 200 200" xmlns="http://www.w3.org/2000/svg" class="crate-svg">
    <defs>
      <linearGradient id="rc-body" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#3a3547"/>
        <stop offset=".5" stop-color="#16141d"/>
        <stop offset="1" stop-color="#2b2736"/>
      </linearGradient>
      <linearGradient id="rc-lid" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stop-color="#2a2635"/>
        <stop offset=".5" stop-color="#4a4459"/>
        <stop offset="1" stop-color="#2a2635"/>
      </linearGradient>
      <radialGradient id="rc-light" cx=".5" cy=".5" r=".5">
        <stop offset="0" stop-color="#d9a3ff" stop-opacity=".95"/>
        <stop offset="1" stop-color="#9b4dff" stop-opacity="0"/>
      </radialGradient>
      <filter id="rc-blur"><feGaussianBlur stdDeviation="3"/></filter>
    </defs>
    <ellipse cx="100" cy="182" rx="76" ry="10" fill="#7d3cff" opacity=".35" filter="url(#rc-blur)"/>
    <g class="crate-glow"><ellipse cx="100" cy="78" rx="80" ry="34" fill="url(#rc-light)"/></g>
    <g class="crate-body">
      <path d="M34 80h132l8 12v76l-8 8H34l-8-8V92z" fill="url(#rc-body)" stroke="#0c0b10" stroke-width="3"/>
      <g fill="none" stroke="#b26bff" stroke-width="2.5">
        <path d="M40 98h40l8 8h24l8-8h40"/>
        <path d="M40 160h30l6-6h48l6 6h30"/>
      </g>
      <g fill="none" stroke="#e7c6ff" stroke-width="6" filter="url(#rc-blur)" opacity=".7">
        <path d="M40 98h40l8 8h24l8-8h40">
          <animate attributeName="opacity" values=".3;1;.3" dur="2s" repeatCount="indefinite"/>
        </path>
      </g>
      <path d="M100 114l18 16-18 16-18-16z" fill="#0f0d15" stroke="#c48bff" stroke-width="3"/>
      <circle cx="100" cy="130" r="6" fill="#f0d6ff">
        <animate attributeName="r" values="4;7;4" dur="1.6s" repeatCount="indefinite"/>
      </circle>
      <g fill="#8d84a3">
        <rect x="30" y="96" width="6" height="64" rx="2"/><rect x="164" y="96" width="6" height="64" rx="2"/>
      </g>
    </g>
    <g class="crate-lid">
      <path d="M30 58h140l10 14v12H20V72z" fill="url(#rc-lid)" stroke="#0c0b10" stroke-width="3"/>
      <path d="M36 74h128" stroke="#b26bff" stroke-width="3"/>
      <path d="M36 74h128" stroke="#e7c6ff" stroke-width="7" opacity=".55" filter="url(#rc-blur)"/>
      <path d="M86 50h28l6 8H80z" fill="#1c1925" stroke="#c48bff" stroke-width="2"/>
    </g>
  </svg>`;

export function crateArt(kind: CrateKind): SVGTemplateResult {
  return kind === "rare" ? rareCrate() : commonCrate();
}
