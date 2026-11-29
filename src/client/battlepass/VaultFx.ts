import { css, html, type TemplateResult, unsafeCSS } from "lit";

// The Battle Pass's "vault" look: the slowly drifting hexagon grid behind the
// panel and the two metal doors that slide apart when it opens. Pure CSS on
// composited transforms and opacity (no canvas, no per-frame script), so it
// costs next to nothing; the lab pauses the grid while the tab is hidden and
// drops all motion under prefers-reduced-motion.

/** Door timeline, in ms from the lab mounting. */
export const VAULT_TIMING = {
  /** The lock turns, then the doors start to part. */
  partAt: 200,
  /** The doors are fully open. */
  openAt: 720,
  /** The pass content has finished coming in; the doors leave the DOM. */
  doneAt: 880,
} as const;

/**
 * One tile of a pointy-top hexagon grid (circumradius `r`), as an SVG data
 * URL. The tile is sqrt(3)*r by 3r and repeats seamlessly; edges on the tile
 * border are drawn by both neighbours, half each.
 */
function hexTile(r: number, stroke: string, width: number) {
  const w = Math.sqrt(3) * r;
  const h = 3 * r;
  const hex = (cx: number, cy: number) => {
    const pts = [-90, -30, 30, 90, 150, 210].map((deg) => {
      const a = (deg * Math.PI) / 180;
      return `${(cx + r * Math.cos(a)).toFixed(2)},${(cy + r * Math.sin(a)).toFixed(2)}`;
    });
    return `M${pts.join("L")}Z`;
  };
  const d = [
    hex(0, 0),
    hex(w, 0),
    hex(w / 2, h / 2),
    hex(0, h),
    hex(w, h),
  ].join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w.toFixed(3)}" height="${h}" viewBox="0 0 ${w.toFixed(3)} ${h}"><path d="${d}" fill="none" stroke="${stroke}" stroke-width="${width}"/></svg>`;
  return {
    url: `url("data:image/svg+xml,${encodeURIComponent(svg)}")`,
    w,
    h,
  };
}

const R = 26;
const FAR = hexTile(R, "rgb(150,190,255)", 1);
const NEAR = hexTile(R, "rgb(170,205,255)", 1.4);
const NEAR_SCALE = 1.9;
/** A much dimmer grid embossed on the doors. */
const DOOR = hexTile(R, "rgba(160,200,255,0.07)", 1);

/** The background, first child of the panel. */
export function vaultBackground(): TemplateResult {
  return html`<div class="vault-bg" aria-hidden="true">
    <div class="vb-glow a"></div>
    <div class="vb-glow b"></div>
    <div class="vb-hex far"></div>
    <div class="vb-hex near"></div>
    <div class="vb-shine"><div class="vb-hex near lit"></div></div>
    <div class="vb-vignette"></div>
  </div>`;
}

/** The doors, over the whole panel; they never take a click. */
export function vaultDoors(): TemplateResult {
  return html`<div class="vault-doors" aria-hidden="true">
    <div class="door l"><span class="door-bolts"></span></div>
    <div class="door r"><span class="door-bolts"></span></div>
    <div class="seam"></div>
    <div class="lock">
      <span class="lock-ring"></span><span class="lock-core"></span>
    </div>
    <div class="flash"></div>
  </div>`;
}

const far = unsafeCSS(FAR.url);
const near = unsafeCSS(NEAR.url);
const door = unsafeCSS(DOOR.url);
const farW = unsafeCSS(`${FAR.w.toFixed(3)}px`);
const farH = unsafeCSS(`${FAR.h}px`);
const nearW = unsafeCSS(`${(NEAR.w * NEAR_SCALE).toFixed(3)}px`);
const nearH = unsafeCSS(`${NEAR.h * NEAR_SCALE}px`);
const s = (ms: number) => unsafeCSS(`${ms / 1000}s`);

export const vaultStyles = css`
  /* --- Background ---------------------------------------------------------- */
  .vault-bg {
    position: absolute;
    inset: 0;
    z-index: 0;
    overflow: hidden;
    pointer-events: none;
    contain: strict;
  }
  .vb-hex {
    position: absolute;
    /* Larger than the panel by more than a tile, so a one-tile drift never
       shows an edge. */
    inset: -240px;
    will-change: transform;
  }
  .vb-hex.far {
    background: ${far} 0 0 / ${farW} ${farH} repeat;
    opacity: 0.05;
    animation: vb-drift-far 70s linear infinite;
  }
  .vb-hex.near {
    background: ${near} 0 0 / ${nearW} ${nearH} repeat;
    opacity: 0.06;
    animation: vb-drift-near 46s linear infinite;
  }
  /* The same near grid, brighter, seen only through a soft spotlight: the
     cells drifting under it light up and fade as they pass. */
  .vb-shine {
    position: absolute;
    inset: 0;
    -webkit-mask-image: radial-gradient(
      ellipse 46% 38% at 72% 18%,
      #000,
      transparent 70%
    );
    mask-image: radial-gradient(
      ellipse 46% 38% at 72% 18%,
      #000,
      transparent 70%
    );
  }
  .vb-hex.near.lit {
    opacity: 0.16;
  }
  .vb-glow {
    position: absolute;
    width: 70%;
    aspect-ratio: 1;
    border-radius: 50%;
    will-change: transform;
  }
  .vb-glow.a {
    top: -35%;
    right: -15%;
    background: radial-gradient(
      circle,
      rgb(63 169 245 / 0.13),
      transparent 62%
    );
    animation: vb-float-a 26s ease-in-out infinite alternate;
  }
  .vb-glow.b {
    bottom: -45%;
    left: -20%;
    background: radial-gradient(
      circle,
      rgb(250 204 21 / 0.06),
      transparent 60%
    );
    animation: vb-float-b 34s ease-in-out infinite alternate;
  }
  .vb-vignette {
    position: absolute;
    inset: 0;
    background:
      linear-gradient(180deg, rgb(11 20 36 / 0) 40%, rgb(11 20 36 / 0.55)),
      radial-gradient(ellipse at 50% 0%, transparent 55%, rgb(2 6 15 / 0.45));
  }
  @keyframes vb-drift-far {
    to {
      transform: translate3d(calc(-2 * ${farW}), calc(-1 * ${farH}), 0);
    }
  }
  @keyframes vb-drift-near {
    to {
      transform: translate3d(calc(-2 * ${nearW}), calc(-1 * ${nearH}), 0);
    }
  }
  @keyframes vb-float-a {
    to {
      transform: translate3d(-18%, 14%, 0) scale(1.1);
    }
  }
  @keyframes vb-float-b {
    to {
      transform: translate3d(22%, -10%, 0) scale(0.92);
    }
  }
  :host([bg-paused]) .vault-bg *,
  :host([bg-paused]) .vault-bg {
    animation-play-state: paused !important;
  }

  /* --- Doors --------------------------------------------------------------- */
  .vault-doors {
    position: absolute;
    inset: 0;
    z-index: 20;
    pointer-events: none;
    overflow: hidden;
    border-radius: inherit;
  }
  /* Solid (the last background layer is opaque): nothing behind a door
     ever shows through it. */
  .door {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 50.5%;
    overflow: hidden;
    background:
      /* raised horizontal bands */
      linear-gradient(
        180deg,
        transparent 0 18%,
        rgb(255 255 255 / 0.05) 18% 18.4%,
        rgb(0 0 0 / 0.28) 18.4% 19.2%,
        transparent 19.2% 80.8%,
        rgb(255 255 255 / 0.05) 80.8% 81.2%,
        rgb(0 0 0 / 0.28) 81.2% 82%,
        transparent 82%
      ),
      /* faint hex emboss */ ${door} 0 0 / ${farW} ${farH} repeat,
      /* brushed metal */
      repeating-linear-gradient(
        90deg,
        rgb(255 255 255 / 0.018) 0 1px,
        transparent 1px 3px
      ),
      linear-gradient(180deg, #2b3649, #172031 46%, #1f293b 54%, #141b28);
    box-shadow:
      inset 0 0 0 1px rgb(255 255 255 / 0.05),
      inset 0 0 80px rgb(0 0 0 / 0.55);
    will-change: transform;
  }
  .door.l {
    left: 0;
    border-right: 1px solid rgb(120 190 255 / 0.5);
    animation: door-l ${s(VAULT_TIMING.openAt - VAULT_TIMING.partAt)}
      cubic-bezier(0.72, 0, 0.22, 1) ${s(VAULT_TIMING.partAt)} forwards;
  }
  .door.r {
    right: 0;
    border-left: 1px solid rgb(120 190 255 / 0.5);
    animation: door-r ${s(VAULT_TIMING.openAt - VAULT_TIMING.partAt)}
      cubic-bezier(0.72, 0, 0.22, 1) ${s(VAULT_TIMING.partAt)} forwards;
  }
  /* A light sweep across the metal while the lock turns. */
  .door::after {
    content: "";
    position: absolute;
    inset: -20% -60%;
    background: linear-gradient(
      100deg,
      transparent 40%,
      rgb(200 230 255 / 0.16) 48%,
      rgb(255 255 255 / 0.28) 50%,
      rgb(200 230 255 / 0.16) 52%,
      transparent 60%
    );
    transform: translateX(-60%);
    animation: door-sweep 0.5s cubic-bezier(0.4, 0, 0.2, 1) forwards;
  }
  .door.r::after {
    animation-delay: 0.06s;
  }
  /* Bolts down the inner edge of each door. */
  .door-bolts {
    position: absolute;
    top: 8%;
    bottom: 8%;
    width: 10px;
    background: radial-gradient(
        circle at 50% 50%,
        #8b98ad 0 2.2px,
        #3a4458 2.6px 3.4px,
        transparent 3.8px
      )
      0 0 / 10px 46px repeat-y;
    opacity: 0.8;
  }
  .door.l .door-bolts {
    right: 14px;
  }
  .door.r .door-bolts {
    left: 14px;
  }
  .seam {
    position: absolute;
    top: 0;
    bottom: 0;
    left: 50%;
    width: 2px;
    margin-left: -1px;
    background: linear-gradient(
      180deg,
      transparent,
      #9fd6ff 30%,
      #fff 50%,
      #9fd6ff 70%,
      transparent
    );
    box-shadow: 0 0 18px 4px rgb(63 169 245 / 0.6);
    opacity: 0.35;
    /* Bright while the lock turns, gone just after the doors part: it must
       never sit over the content showing through the gap. */
    animation: seam ${s(VAULT_TIMING.partAt + 140)} ease-out forwards;
  }
  .lock {
    position: absolute;
    left: 50%;
    top: 50%;
    width: 128px;
    height: 128px;
    margin: -64px 0 0 -64px;
    animation: lock-out 0.2s cubic-bezier(0.4, 0, 0.2, 1)
      ${s(VAULT_TIMING.partAt - 30)} forwards;
  }
  .lock-ring {
    position: absolute;
    inset: 0;
    border-radius: 50%;
    background:
      radial-gradient(
        circle,
        transparent 54%,
        #0e1522 55% 58%,
        transparent 59%
      ),
      repeating-conic-gradient(
        from 0deg,
        #c9d6ea 0 3deg,
        transparent 3deg 15deg
      ),
      radial-gradient(circle, #2e3a50 0 66%, #1a2232 67% 100%);
    -webkit-mask: radial-gradient(circle, transparent 40%, #000 41%);
    mask: radial-gradient(circle, transparent 40%, #000 41%);
    box-shadow:
      0 0 0 2px rgb(120 190 255 / 0.35),
      0 0 30px rgb(63 169 245 / 0.35);
    animation: lock-turn ${s(VAULT_TIMING.partAt + 40)}
      cubic-bezier(0.5, 0, 0.3, 1) forwards;
  }
  .lock-core {
    position: absolute;
    inset: 34%;
    border-radius: 50%;
    background: radial-gradient(
      circle at 40% 35%,
      #fff6cf,
      #facc15 45%,
      #a16207
    );
    box-shadow: 0 0 22px rgb(250 204 21 / 0.7);
  }
  .flash {
    position: absolute;
    top: -10%;
    bottom: -10%;
    left: 50%;
    width: 60%;
    margin-left: -30%;
    background: radial-gradient(
      ellipse 50% 50% at 50% 50%,
      rgb(255 255 255 / 0.85),
      rgb(150 210 255 / 0.35) 35%,
      transparent 70%
    );
    opacity: 0;
    transform: scaleX(0.15);
    animation: flash 0.26s ease-out ${s(VAULT_TIMING.partAt - 20)} forwards;
  }
  @keyframes door-l {
    to {
      transform: translate3d(-102%, 0, 0);
    }
  }
  @keyframes door-r {
    to {
      transform: translate3d(102%, 0, 0);
    }
  }
  @keyframes door-sweep {
    to {
      transform: translateX(60%);
    }
  }
  @keyframes seam {
    60% {
      opacity: 1;
    }
    100% {
      opacity: 0;
    }
  }
  @keyframes lock-turn {
    to {
      transform: rotate(120deg);
    }
  }
  @keyframes lock-out {
    to {
      opacity: 0;
      transform: scale(1.35);
    }
  }
  @keyframes flash {
    20% {
      opacity: 0.7;
    }
    100% {
      opacity: 0;
      transform: scaleX(1.6);
    }
  }
`;
