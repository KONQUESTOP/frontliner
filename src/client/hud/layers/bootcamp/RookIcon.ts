import { html, LitElement } from "lit";
import { customElement, property } from "lit/decorators.js";

/**
 * Rook, Boot Camp's drill officer: an original two-colour bust (helmet with
 * a cyan visor slit, a chevron on the shoulder). Our own art, inline SVG,
 * no third-party assets. Sizes 48 (briefing, end card) and 28 (step cards).
 */
@customElement("rook-icon")
export class RookIcon extends LitElement {
  @property({ type: Number }) size = 28;

  createRenderRoot() {
    return this;
  }

  render() {
    const s = this.size;
    return html`<svg
      width=${s}
      height=${s}
      viewBox="0 0 48 48"
      role="img"
      aria-hidden="true"
      class="block shrink-0"
    >
      <defs>
        <clipPath id="rook-icon-clip">
          <circle cx="24" cy="24" r="23" />
        </clipPath>
      </defs>
      <circle cx="24" cy="24" r="23" fill="#0a1426" />
      <g clip-path="url(#rook-icon-clip)">
        <!-- Shoulders -->
        <path d="M4 50 C6 38 14 34 24 34 C34 34 42 38 44 50 Z" fill="#1c2b44" />
        <!-- Shoulder chevron -->
        <path
          d="M33 40 l4 -3 l4 3 M33 43.5 l4 -3 l4 3"
          fill="none"
          stroke="#22e1ff"
          stroke-width="1.6"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
        <!-- Neck and jaw -->
        <path d="M19 28 h10 v7 h-10 Z" fill="#1c2b44" />
        <!-- Helmet: dome, brim and cheek guards -->
        <path
          d="M11 24 C11 14 17 8 24 8 C31 8 37 14 37 24 L37 28 C37 30 35 31 33 31 L15 31 C13 31 11 30 11 28 Z"
          fill="#24375a"
          stroke="#3c5684"
          stroke-width="1"
        />
        <path d="M9 23 h30 v3 h-30 Z" fill="#162540" />
        <!-- Visor slit -->
        <rect x="15" y="17.5" width="18" height="3.6" rx="1.8" fill="#22e1ff" />
        <rect
          x="15"
          y="17.5"
          width="18"
          height="3.6"
          rx="1.8"
          fill="none"
          stroke="#a5f3fc"
          stroke-opacity="0.6"
          stroke-width="0.6"
        />
        <!-- Crest ridge -->
        <path
          d="M24 8 V14"
          stroke="#3c5684"
          stroke-width="2"
          stroke-linecap="round"
        />
      </g>
      <circle
        cx="24"
        cy="24"
        r="23"
        fill="none"
        stroke="#22e1ff"
        stroke-opacity="0.55"
        stroke-width="1.2"
      />
    </svg>`;
  }
}
