import { css, html, type TemplateResult, unsafeCSS } from "lit";
import { vaultDoorArt } from "./VaultArt";

// The Battle Pass's vault: the steel wall behind the panel with the great
// round door, amber rim lights and drifting dust, and the opening where that
// door unlocks and swings open onto the pass. The wall and the opening are
// CSS on composited transforms and opacity; the dust is one small canvas
// capped at 30 fps. The lab pauses all of it while the tab is hidden and
// drops it under prefers-reduced-motion and low effects.

/** The opening's timeline, in ms from the lab mounting. */
export const VAULT_TIMING = {
  /** The bolts are back and the leaf starts to swing (the door's cue). */
  partAt: 640,
  /** The leaf is open; the vault light floods out. */
  openAt: 1120,
  /** The wall has faded and the opening leaves the DOM. */
  doneAt: 1340,
} as const;

/** Whether the opening already played in this browser session. */
const INTRO_SEEN_KEY = "frontliner.battlePass.introSeen";

export function vaultIntroSeen(): boolean {
  try {
    return sessionStorage.getItem(INTRO_SEEN_KEY) === "1";
  } catch {
    return false;
  }
}

export function markVaultIntroSeen(): void {
  try {
    sessionStorage.setItem(INTRO_SEEN_KEY, "1");
  } catch {
    // Blocked storage: it plays again next time, no harm.
  }
}

/** The background, first child of the panel. */
export function vaultBackground(): TemplateResult {
  return html`<div class="vault-bg" aria-hidden="true">
    <div class="vb-wall"></div>
    <div class="vb-lights">
      <i class="vl l1"></i><i class="vl l2"></i><i class="vl r1"></i
      ><i class="vl r2"></i>
    </div>
    <div class="vb-door-glow"></div>
    <div class="vb-door">${vaultDoorArt()}</div>
    <canvas class="vb-dust"></canvas>
    <div class="vb-vignette"></div>
  </div>`;
}

/**
 * The opening, over the whole panel: the door unlocks (bolts retract, rings
 * turn, a light sweeps the steel), swings open on its hinge and the vault's
 * light floods out over the pass. A click anywhere skips it.
 */
export function vaultIntro(skipLabel: string, onSkip: () => void) {
  return html`<div class="vault-intro" @click=${onSkip} aria-hidden="true">
    <div class="vi-wall"></div>
    <div class="vi-stage">
      <div class="vi-light"></div>
      <div class="vi-frame">${vaultDoorArt("frame")}</div>
      <div class="vi-leaf">${vaultDoorArt("leaf")}</div>
    </div>
    <div class="vi-flash"></div>
    <div class="vi-skip">${skipLabel}</div>
  </div>`;
}

interface Mote {
  x: number;
  y: number;
  r: number;
  vx: number;
  vy: number;
  a: number;
  tw: number;
}

/**
 * Warm dust drifting up through the vault light, on `canvas` (sized to its
 * box). At most 30 frames a second; it stands still while the tab is hidden
 * (rAF stops) or when `paused()` says so. Returns the stop function.
 */
export function startVaultDust(
  canvas: HTMLCanvasElement,
  paused: () => boolean,
): () => void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return () => undefined;
  let w = 0;
  let h = 0;
  let motes: Mote[] = [];
  const spawn = (anyY: boolean): Mote => ({
    x: Math.random() * w,
    y: anyY ? Math.random() * h : h + 8,
    r: 0.6 + Math.random() * 1.8,
    vx: (Math.random() - 0.5) * 6,
    vy: -(5 + Math.random() * 14),
    a: 0.15 + Math.random() * 0.5,
    tw: Math.random() * Math.PI * 2,
  });
  const resize = () => {
    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    w = canvas.clientWidth;
    h = canvas.clientHeight;
    canvas.width = Math.max(1, Math.round(w * dpr));
    canvas.height = Math.max(1, Math.round(h * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const count = Math.round(Math.min(46, (w * h) / 26000));
    motes = Array.from({ length: count }, () => spawn(true));
  };
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);
  resize();
  let raf = 0;
  let last = 0;
  const frame = (now: number) => {
    raf = requestAnimationFrame(frame);
    if (now - last < 1000 / 30 || paused()) return;
    const dt = Math.min(0.1, (now - last) / 1000 || 0.033);
    last = now;
    ctx.clearRect(0, 0, w, h);
    ctx.globalCompositeOperation = "lighter";
    for (const m of motes) {
      m.x += m.vx * dt;
      m.y += m.vy * dt;
      m.tw += dt * 1.6;
      if (m.y < -10 || m.x < -10 || m.x > w + 10)
        Object.assign(m, spawn(false));
      const a = m.a * (0.55 + 0.45 * Math.sin(m.tw));
      ctx.fillStyle = `rgba(255,${170 + Math.round(m.r * 20)},90,${a.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2);
      ctx.fill();
    }
  };
  raf = requestAnimationFrame(frame);
  return () => {
    cancelAnimationFrame(raf);
    ro.disconnect();
  };
}

const s = (ms: number) => unsafeCSS(`${ms / 1000}s`);
const T = VAULT_TIMING;

export const vaultStyles = css`
  /* --- The vault wall behind the panel ----------------------------------- */
  .vault-bg {
    position: absolute;
    inset: 0;
    z-index: 0;
    overflow: hidden;
    pointer-events: none;
    contain: strict;
  }
  .vb-wall {
    position: absolute;
    inset: 0;
    background:
      /* panel seams */
      repeating-linear-gradient(
        90deg,
        transparent 0 219px,
        rgb(0 0 0 / 0.55) 219px 221px,
        rgb(255 255 255 / 0.03) 221px 222px
      ),
      repeating-linear-gradient(
        180deg,
        transparent 0 159px,
        rgb(0 0 0 / 0.45) 159px 161px,
        rgb(255 255 255 / 0.025) 161px 162px
      ),
      /* brushed steel */
      repeating-linear-gradient(
        90deg,
        rgb(255 255 255 / 0.012) 0 1px,
        transparent 1px 4px
      ),
      radial-gradient(
        70% 55% at 50% 0%,
        rgb(255 160 40 / 0.16),
        transparent 70%
      ),
      linear-gradient(180deg, #151a22 0%, #0c1016 45%, #07090d 100%);
  }
  /* Amber light strips on the walls left and right. */
  .vl {
    position: absolute;
    width: 4px;
    border-radius: 2px;
    background: linear-gradient(180deg, #ffd27a, #ff9f1c);
    box-shadow:
      0 0 10px 2px rgb(255 159 28 / 0.75),
      0 0 40px 8px rgb(255 140 20 / 0.28);
    opacity: 0.85;
  }
  .vl.l1 {
    left: 10px;
    top: 8%;
    height: 22%;
  }
  .vl.l2 {
    left: 10px;
    top: 58%;
    height: 14%;
  }
  .vl.r1 {
    right: 10px;
    top: 14%;
    height: 18%;
  }
  .vl.r2 {
    right: 10px;
    top: 62%;
    height: 22%;
  }
  .vb-door {
    position: absolute;
    left: var(--door-x, 45%);
    top: 0;
    width: var(--door-size, clamp(280px, 33vw, 460px));
    aspect-ratio: 1;
    transform: translate(-50%, -30%);
    opacity: 0.92;
  }
  .vb-door svg,
  .vi-frame svg,
  .vi-leaf svg {
    display: block;
    width: 100%;
    height: 100%;
    overflow: visible;
  }
  .vb-door-glow {
    position: absolute;
    left: var(--door-x, 45%);
    top: 0;
    width: calc(var(--door-size, clamp(280px, 33vw, 460px)) * 1.9);
    aspect-ratio: 1.6;
    transform: translate(-50%, -42%);
    background: radial-gradient(
      closest-side,
      rgb(255 150 30 / 0.22),
      rgb(255 150 30 / 0.07) 55%,
      transparent
    );
  }
  .vb-dust {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }
  .vb-vignette {
    position: absolute;
    inset: 0;
    background:
      radial-gradient(120% 90% at 50% 20%, transparent 55%, rgb(0 0 0 / 0.55)),
      linear-gradient(180deg, transparent 60%, rgb(4 6 9 / 0.5));
  }
  /* Idle: the crown breathes, the outer ring turns very slowly, a light
     glints across the steel now and then. */
  .vault-door-svg .vd-emblem,
  .vault-door-svg .vd-hub-glow {
    animation: vd-breathe 3.6s ease-in-out infinite;
  }
  .vb-door .vd-ring-b {
    transform-origin: 200px 200px;
    animation: vd-turn 90s linear infinite;
  }
  .vb-door .vd-sweep {
    animation: vd-glint 7s ease-in-out 1.6s infinite;
  }
  .vault-door-svg .vd-rim {
    animation: vd-rim 5s ease-in-out infinite;
  }
  @keyframes vd-breathe {
    50% {
      opacity: 0.55;
    }
  }
  @keyframes vd-turn {
    to {
      transform: rotate(360deg);
    }
  }
  @keyframes vd-glint {
    0%,
    100% {
      transform: translateX(0);
    }
    22% {
      transform: translateX(520px);
    }
    22.01%,
    99.99% {
      transform: translateX(520px);
      opacity: 0;
    }
  }
  @keyframes vd-rim {
    50% {
      opacity: 0.65;
    }
  }
  :host([bg-paused]) .vault-bg *,
  :host([bg-paused]) .vault-bg {
    animation-play-state: paused !important;
  }

  /* --- The opening ---------------------------------------------------------- */
  .vault-intro {
    position: absolute;
    inset: 0;
    z-index: 20;
    overflow: hidden;
    border-radius: inherit;
    cursor: pointer;
    animation: vi-out ${s(T.doneAt - T.openAt + 80)} ease-in ${s(T.openAt - 80)}
      forwards;
  }
  .vi-wall {
    position: absolute;
    inset: 0;
    background:
      repeating-linear-gradient(
        90deg,
        transparent 0 219px,
        rgb(0 0 0 / 0.55) 219px 221px,
        rgb(255 255 255 / 0.03) 221px 222px
      ),
      radial-gradient(
        circle at 50% 50%,
        rgb(255 150 30 / 0.2),
        transparent 45%
      ),
      linear-gradient(180deg, #141920, #07090d);
  }
  .vi-stage {
    position: absolute;
    left: 50%;
    top: 50%;
    width: min(560px, 74vw, 68vh);
    aspect-ratio: 1;
    transform: translate(-50%, -50%);
    perspective: 1400px;
  }
  .vi-frame,
  .vi-leaf,
  .vi-light {
    position: absolute;
    inset: 0;
  }
  .vi-frame {
    animation: vi-push ${s(T.doneAt - T.partAt)} cubic-bezier(0.5, 0, 0.7, 0.4)
      ${s(T.partAt)} forwards;
  }
  /* The leaf hinges on its left edge. */
  .vi-leaf {
    transform-origin: 7% 50%;
    will-change: transform;
    animation: vi-swing ${s(T.openAt - T.partAt)}
      cubic-bezier(0.55, 0, 0.75, 0.5) ${s(T.partAt)} forwards;
  }
  .vi-leaf .vd-bolt {
    transform-box: fill-box;
    animation: vd-bolt 0.3s cubic-bezier(0.6, 0, 0.3, 1)
      calc(0.07s + var(--i) * 0.035s) forwards;
  }
  .vi-leaf .vd-ring-a {
    transform-origin: 200px 200px;
    animation: vd-ring-a 0.6s cubic-bezier(0.5, 0, 0.2, 1) 0.1s forwards;
  }
  .vi-leaf .vd-ring-b {
    transform-origin: 200px 200px;
    animation: vd-ring-b 0.6s cubic-bezier(0.5, 0, 0.2, 1) 0.12s forwards;
  }
  .vi-leaf .vd-wheel {
    transform-origin: 200px 200px;
    animation: vd-wheel 0.55s cubic-bezier(0.6, 0, 0.25, 1) 0.05s forwards;
  }
  .vi-leaf .vd-sweep {
    animation: vd-sweep 0.5s ease-in-out 0.28s forwards;
  }
  .vi-leaf .vd-emblem {
    animation: vd-emblem-flash 0.5s ease-out 0.38s both;
  }
  .vi-light {
    border-radius: 50%;
    background: radial-gradient(
      circle,
      #fff7e0 0%,
      rgb(255 200 110 / 0.9) 22%,
      rgb(255 150 30 / 0.45) 45%,
      transparent 70%
    );
    opacity: 0;
    transform: scale(0.6);
    animation: vi-light ${s(T.doneAt - T.partAt)} ease-out ${s(T.partAt)}
      forwards;
  }
  .vi-flash {
    position: absolute;
    inset: 0;
    background: radial-gradient(
      circle at 50% 50%,
      rgb(255 240 210 / 0.75),
      transparent 50%
    );
    opacity: 0;
    animation: vi-flash 0.36s ease-out ${s(T.partAt - 40)} forwards;
  }
  .vi-skip {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 18px;
    text-align: center;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.16em;
    text-transform: uppercase;
    color: rgb(255 214 150 / 0.5);
    animation: fade 0.3s ease-out 0.25s both;
  }
  @keyframes vd-bolt {
    to {
      transform: translateY(26px);
    }
  }
  @keyframes vd-ring-a {
    to {
      transform: rotate(-80deg);
    }
  }
  @keyframes vd-ring-b {
    to {
      transform: rotate(55deg);
    }
  }
  @keyframes vd-wheel {
    to {
      transform: rotate(200deg);
    }
  }
  @keyframes vd-sweep {
    to {
      transform: translateX(520px);
    }
  }
  @keyframes vd-emblem-flash {
    40% {
      filter: brightness(2.2);
    }
  }
  @keyframes vi-swing {
    to {
      transform: rotateY(-104deg);
      opacity: 0.2;
    }
  }
  @keyframes vi-push {
    to {
      transform: scale(1.5);
      opacity: 0;
    }
  }
  @keyframes vi-light {
    45% {
      opacity: 1;
    }
    to {
      opacity: 0.85;
      transform: scale(2.6);
    }
  }
  @keyframes vi-flash {
    30% {
      opacity: 1;
    }
    to {
      opacity: 0;
    }
  }
  @keyframes vi-out {
    to {
      opacity: 0;
      visibility: hidden;
    }
  }
`;
