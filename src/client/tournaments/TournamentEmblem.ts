// The tournaments page's event emblem: a struck-metal crest (a red enamel
// shield in a bevelled gold rim, a gold cup on it, laurel sprigs either side),
// drawn as inline SVG so it stays sharp at any size. Decorative only.
import { svg, type TemplateResult } from "lit";

// The laurel stem: a quadratic curve from the foot of the crest up its side.
const P0: readonly [number, number] = [40, 104];
const P1: readonly [number, number] = [12, 86];
const P2: readonly [number, number] = [16, 42];

/** Leaves along the stem, alternating outside and inside: [x, y, angle]. */
const LEAVES: readonly (readonly [number, number, number])[] = (() => {
  const out: [number, number, number][] = [];
  const n = 7;
  for (let i = 0; i < n; i++) {
    const t = 0.08 + (i / (n - 1)) * 0.9;
    const mt = 1 - t;
    const x = mt * mt * P0[0] + 2 * mt * t * P1[0] + t * t * P2[0];
    const y = mt * mt * P0[1] + 2 * mt * t * P1[1] + t * t * P2[1];
    // Tangent direction, as an angle in degrees from "up".
    const dx = 2 * mt * (P1[0] - P0[0]) + 2 * t * (P2[0] - P1[0]);
    const dy = 2 * mt * (P1[1] - P0[1]) + 2 * t * (P2[1] - P1[1]);
    const along = (Math.atan2(dx, -dy) * 180) / Math.PI;
    const side = i % 2 === 0 ? -42 : 38;
    out.push([
      Math.round(x * 10) / 10,
      Math.round(y * 10) / 10,
      Math.round(along + side),
    ]);
  }
  return out;
})();

/**
 * `id` keeps the gradient ids unique when the emblem appears more than once
 * in the same shadow root.
 */
export function tournamentEmblem(id = "te", extraClass = ""): TemplateResult {
  const u = (name: string) => `${id}-${name}`;
  const url = (name: string) => `url(#${u(name)})`;
  // One laurel sprig, drawn on the left; the right one is its mirror.
  const sprig = svg`<path
      d=${`M${P0[0]} ${P0[1]}Q${P1[0]} ${P1[1]} ${P2[0]} ${P2[1]}`}
      fill="none"
      stroke=${url("gold")}
      stroke-width="2"
      stroke-linecap="round"
    />
    ${LEAVES.map(
      ([x, y, r]) =>
        svg`<path
          transform="translate(${x} ${y}) rotate(${r})"
          d="M0 0C-4.5 -2.5 -5.5 -9 -2.2 -14.5C2 -10 2.4 -4 0 0Z"
          fill=${url("gold")}
          stroke=${url("rimDark")}
          stroke-width="0.5"
        />`,
    )}`;
  return svg`<svg
    class="t-emblem ${extraClass}"
    viewBox="0 0 120 120"
    aria-hidden="true"
    focusable="false"
  >
    <defs>
      <linearGradient id=${u("gold")} x1="0" y1="0" x2="0.35" y2="1">
        <stop offset="0" stop-color="#fff6cf" />
        <stop offset="0.28" stop-color="#f7cf5c" />
        <stop offset="0.55" stop-color="#b9821f" />
        <stop offset="0.78" stop-color="#f2c14e" />
        <stop offset="1" stop-color="#7a4f0c" />
      </linearGradient>
      <linearGradient id=${u("rimDark")} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#8a5a10" />
        <stop offset="1" stop-color="#3d2504" />
      </linearGradient>
      <linearGradient id=${u("enamel")} x1="0.2" y1="0" x2="0.8" y2="1">
        <stop offset="0" stop-color="#ff6b5e" />
        <stop offset="0.45" stop-color="#d42a2a" />
        <stop offset="1" stop-color="#5c0a0d" />
      </linearGradient>
      <radialGradient id=${u("sheen")} cx="0.35" cy="0.18" r="0.7">
        <stop offset="0" stop-color="#fff" stop-opacity="0.55" />
        <stop offset="0.45" stop-color="#fff" stop-opacity="0.08" />
        <stop offset="1" stop-color="#fff" stop-opacity="0" />
      </radialGradient>
      <linearGradient id=${u("cup")} x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stop-color="#8a5a10" />
        <stop offset="0.3" stop-color="#ffe9a3" />
        <stop offset="0.5" stop-color="#f4c34a" />
        <stop offset="0.8" stop-color="#a26b13" />
        <stop offset="1" stop-color="#e9b543" />
      </linearGradient>
      <clipPath id=${u("inner")}>
        <path
          d="M60 22L88 31V58C88 76 77 89 60 97C43 89 32 76 32 58V31Z"
        />
      </clipPath>
    </defs>

    <!-- Laurel sprigs behind the crest -->
    <g class="t-emblem__laurel">
      ${sprig}
      <g transform="translate(120 0) scale(-1 1)">${sprig}</g>
    </g>

    <!-- Rim: a thick bevelled gold shield, a dark edge outside and inside -->
    <path
      d="M60 12L96 24V58C96 82 81 98 60 108C39 98 24 82 24 58V24Z"
      fill=${url("rimDark")}
    />
    <path
      d="M60 14L94 25.5V58C94 80.5 80 95.5 60 105C40 95.5 26 80.5 26 58V25.5Z"
      fill=${url("gold")}
    />
    <path
      d="M60 19L90 29V58C90 78 78 91.5 60 100C42 91.5 30 78 30 58V29Z"
      fill=${url("rimDark")}
      opacity="0.85"
    />

    <!-- Enamel field with a glossy sheen -->
    <path
      d="M60 22L88 31V58C88 76 77 89 60 97C43 89 32 76 32 58V31Z"
      fill=${url("enamel")}
    />
    <g clip-path=${url("inner")}>
      <path d="M60 22V100" stroke="#fff" stroke-opacity="0.08" stroke-width="28" />
      <ellipse cx="50" cy="30" rx="34" ry="22" fill=${url("sheen")} />
    </g>

    <!-- The cup -->
    <g class="t-emblem__cup">
      <path
        d="M47 40C40 40 37 44 38 49C39 55 44 58 50 58"
        fill="none"
        stroke=${url("cup")}
        stroke-width="3.2"
        stroke-linecap="round"
      />
      <path
        d="M73 40C80 40 83 44 82 49C81 55 76 58 70 58"
        fill="none"
        stroke=${url("cup")}
        stroke-width="3.2"
        stroke-linecap="round"
      />
      <path
        d="M45 36H75V46C75 56 69 63 60 64C51 63 45 56 45 46Z"
        fill=${url("cup")}
        stroke="#5a3a07"
        stroke-width="0.8"
      />
      <path
        d="M49 38.5H54V47C54 53 56.5 57.5 59 59.5C52 58.5 49 53 49 47Z"
        fill="#fff8dc"
        opacity="0.55"
      />
      <path d="M57 64H63V71H57Z" fill=${url("cup")} />
      <path
        d="M50 71H70L72 77H48Z"
        fill=${url("cup")}
        stroke="#5a3a07"
        stroke-width="0.8"
      />
      <path d="M46 77H74V81H46Z" fill=${url("rimDark")} />
      <path d="M45 35.2H75" stroke="#fff6cf" stroke-width="1.2" opacity="0.9" />
    </g>

    <!-- A star over the cup -->
    <path
      d="M60 82.5L61.6 85.9L65.3 86.3L62.5 88.8L63.3 92.4L60 90.5L56.7 92.4L57.5 88.8L54.7 86.3L58.4 85.9Z"
      fill=${url("gold")}
    />

    <!-- Rim highlight along the upper edge -->
    <path
      d="M27.5 26.5L60 15.5L92.5 26.5"
      fill="none"
      stroke="#fffbe6"
      stroke-width="1.1"
      stroke-linejoin="round"
      opacity="0.8"
    />
  </svg>`;
}
