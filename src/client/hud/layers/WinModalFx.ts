// The end screen's look (WinModal): the VICTORY title with its light sweep,
// the gold rays, burst and confetti of a win, the HUD stat chips and the
// "+500 CAPS" reward chip that counts up. A loss gets the same frame in the
// calm sky accent, with no celebration.
//
// Light DOM CSS, installed once into <head>, every class prefixed `wmx-`.
// Pure paint and transforms: the heavy parts (confetti, the turning rays, the
// sheens) play only on the high effects tier; <html data-fx="low"> and
// prefers-reduced-motion keep a still, finished screen (every entrance
// animation runs `from` a start state to the resting one, so dropping it
// leaves the resting look).

import { html, LitElement, nothing, type TemplateResult } from "lit";
import { customElement, property } from "lit/decorators.js";
import { isLowEffects } from "../../EffectsQuality";

const CHAMFER = (c: string) => `polygon(
    ${c} 0, 100% 0, 100% calc(100% - ${c}), calc(100% - ${c}) 100%, 0 100%, 0 ${c}
  )`;

const CSS = `
.wmx-dialog {
  --wmx: 56 189 248;
  --wmx-deep: 14 30 54;
  position: relative;
  isolation: isolate;
  background:
    radial-gradient(120% 60% at 50% 0%, rgb(var(--wmx) / 0.22), transparent 62%),
    linear-gradient(rgb(var(--wmx) / 0.045) 1px, transparent 1px) 0 0 / 18px 18px,
    linear-gradient(90deg, rgb(var(--wmx) / 0.045) 1px, transparent 1px) 0 0 / 18px 18px,
    linear-gradient(180deg, rgb(12 24 44), rgb(5 12 24));
  box-shadow:
    inset 0 0 0 1px rgb(var(--wmx) / 0.35),
    inset 0 1px 0 rgb(255 255 255 / 0.08),
    0 0 40px rgb(var(--wmx) / 0.18),
    0 18px 48px rgb(0 0 0 / 0.55);
}
.wmx-dialog.wmx-win { --wmx: 251 191 36; }

/* The hero: rays, burst and title. */
.wmx-hero { position: relative; overflow: hidden; }
.wmx-rays {
  position: absolute;
  left: 50%;
  top: 46%;
  width: 720px;
  height: 720px;
  margin: -360px 0 0 -360px;
  pointer-events: none;
  z-index: -1;
  background: repeating-conic-gradient(
    from 0deg,
    rgb(var(--wmx) / 0.12) 0deg 6deg,
    transparent 6deg 18deg
  );
  -webkit-mask-image: radial-gradient(circle, #000 8%, transparent 58%);
  mask-image: radial-gradient(circle, #000 8%, transparent 58%);
  animation: wmx-fade-in 900ms ease-out both, wmx-spin 40s linear infinite;
}
.wmx-burst {
  position: absolute;
  left: 50%;
  top: 46%;
  width: 420px;
  height: 420px;
  margin: -210px 0 0 -210px;
  border-radius: 9999px;
  pointer-events: none;
  z-index: -1;
  background: radial-gradient(circle, rgb(255 244 200 / 0.75), rgb(var(--wmx) / 0.35) 30%, transparent 62%);
  opacity: 0;
  animation: wmx-burst 1100ms cubic-bezier(0.2, 0.8, 0.2, 1) 120ms both;
}
.wmx-kicker {
  display: inline-flex;
  align-items: center;
  gap: 0.6rem;
  font-size: 0.72rem;
  font-weight: 800;
  letter-spacing: 0.32em;
  text-transform: uppercase;
  color: rgb(var(--wmx) / 0.9);
  animation: wmx-rise 500ms cubic-bezier(0.22, 1, 0.36, 1) 80ms both;
}
.wmx-kicker::before,
.wmx-kicker::after {
  content: "";
  width: 7px;
  height: 7px;
  transform: rotate(45deg);
  background: rgb(var(--wmx));
  box-shadow: 0 0 10px rgb(var(--wmx) / 0.8);
}
.wmx-title {
  margin: 0;
  line-height: 0.95;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  font-size: clamp(2.75rem, 13vw, 5.25rem);
  color: transparent;
  -webkit-background-clip: text;
  background-clip: text;
  background-image:
    linear-gradient(100deg, transparent 40%, rgb(255 255 255 / 0.95) 50%, transparent 60%),
    linear-gradient(180deg, #fff8dc 0%, #ffe27a 38%, #fbbf24 62%, #d97706 100%);
  background-size: 260% 100%, 100% 100%;
  background-position: 160% 0, 0 0;
  background-repeat: no-repeat;
  filter: drop-shadow(0 0 18px rgb(251 191 36 / 0.45)) drop-shadow(0 3px 0 rgb(80 40 0 / 0.6));
  animation:
    wmx-slam 750ms cubic-bezier(0.18, 1.35, 0.35, 1) 60ms both,
    wmx-sheen 3.6s ease-in-out 900ms 3;
}
/* A title with a name in it, or a loss: smaller and calm. */
.wmx-title.wmx-plain {
  font-size: clamp(1.6rem, 6.5vw, 2.4rem);
  letter-spacing: 0.02em;
  text-transform: none;
  line-height: 1.1;
}
.wmx-title.wmx-loss {
  background-image:
    linear-gradient(100deg, transparent 40%, rgb(255 255 255 / 0.55) 50%, transparent 60%),
    linear-gradient(180deg, #ffffff 0%, #dbeafe 50%, #93c5fd 100%);
  filter: drop-shadow(0 0 14px rgb(56 189 248 / 0.3)) drop-shadow(0 2px 0 rgb(0 0 0 / 0.5));
  animation:
    wmx-drop 600ms cubic-bezier(0.22, 1, 0.36, 1) 60ms both,
    wmx-sheen 6s ease-in-out 1400ms 2;
}
.wmx-title.wmx-loss.wmx-display {
  font-size: clamp(2.25rem, 10vw, 3.75rem);
}
.wmx-sub {
  font-size: 0.95rem;
  font-weight: 700;
  color: rgb(255 255 255 / 0.82);
  animation: wmx-rise 500ms cubic-bezier(0.22, 1, 0.36, 1) 420ms both;
}
.wmx-rule {
  height: 2px;
  width: min(320px, 70%);
  margin: 0.75rem auto 0;
  background: linear-gradient(90deg, transparent, rgb(var(--wmx)) 30%, #fff 50%, rgb(var(--wmx)) 70%, transparent);
  box-shadow: 0 0 12px rgb(var(--wmx) / 0.7);
  transform-origin: center;
  animation: wmx-grow 700ms cubic-bezier(0.22, 1, 0.36, 1) 350ms both;
}

/* Confetti, over the whole dialog. */
.wmx-confetti {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
  z-index: 5;
}
.wmx-confetti > i {
  position: absolute;
  top: -16px;
  left: var(--x);
  width: var(--w);
  height: var(--h);
  background: var(--c);
  border-radius: 1px;
  opacity: 0;
  animation: wmx-fall var(--d) cubic-bezier(0.3, 0.1, 0.6, 1) var(--t) both;
}

/* The HUD chips: an accent edge (the element) round a navy plate (::before),
   both chamfered. */
.wmx-chip {
  --c: 10px;
  position: relative;
  clip-path: ${CHAMFER("var(--c)")};
  background: linear-gradient(135deg, rgb(var(--wmx) / 0.85), rgb(var(--wmx) / 0.22) 30%, rgb(255 255 255 / 0.08) 55%, rgb(var(--wmx) / 0.6));
}
.wmx-chip::before {
  content: "";
  position: absolute;
  inset: 1px;
  clip-path: ${CHAMFER("calc(var(--c) - 0.5px)")};
  background:
    radial-gradient(120% 90% at 50% 0%, rgb(var(--wmx) / 0.16), transparent 70%),
    linear-gradient(180deg, rgb(16 34 60 / 0.97), rgb(7 16 30 / 0.97));
}
.wmx-chip > * { position: relative; }
.wmx-stat {
  min-width: 6.5rem;
  padding: 0.5rem 0.9rem 0.55rem;
  animation: wmx-rise 520ms cubic-bezier(0.22, 1, 0.36, 1) calc(480ms + var(--i, 0) * 110ms) both;
}
.wmx-stat-label {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.35rem;
  font-size: 0.62rem;
  font-weight: 800;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: rgb(255 255 255 / 0.55);
}
.wmx-stat-value {
  display: block;
  margin-top: 0.15rem;
  font-size: 1.2rem;
  font-weight: 800;
  color: #fff;
  font-variant-numeric: tabular-nums;
  text-shadow: 0 0 12px rgb(var(--wmx) / 0.45);
}

/* The reward. */
.wmx-reward {
  --c: 14px;
  --wmx: 251 191 36;
  display: flex;
  align-items: center;
  gap: 0.85rem;
  margin: 0.9rem auto 0;
  padding: 0.6rem 1.25rem 0.6rem 0.85rem;
  width: fit-content;
  max-width: 100%;
  overflow: hidden;
  animation: wmx-pop 620ms cubic-bezier(0.18, 1.4, 0.4, 1) 820ms both;
}
.wmx-reward::after {
  content: "";
  position: absolute;
  inset: 0;
  background: linear-gradient(105deg, transparent 35%, rgb(255 255 255 / 0.28) 50%, transparent 65%);
  transform: translateX(-120%);
  animation: wmx-pass 2.8s ease-in-out 1500ms infinite;
  pointer-events: none;
}
.wmx-reward-icon {
  flex: none;
  filter: drop-shadow(0 0 10px rgb(251 191 36 / 0.7));
  animation: wmx-coin 900ms cubic-bezier(0.22, 1, 0.36, 1) 900ms both;
}
.wmx-reward-label {
  display: block;
  font-size: 0.64rem;
  font-weight: 800;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: rgb(253 230 138 / 0.85);
}
.wmx-reward-value {
  display: block;
  font-size: 1.75rem;
  line-height: 1.05;
  font-weight: 900;
  font-variant-numeric: tabular-nums;
  color: #ffe58a;
  text-shadow: 0 0 16px rgb(251 191 36 / 0.65), 0 2px 0 rgb(90 50 0 / 0.7);
}
.wmx-reward-unit { font-size: 0.95rem; margin-left: 0.3rem; letter-spacing: 0.08em; }
.wmx-hint {
  --c: 8px;
  --wmx: 251 191 36;
  display: flex;
  align-items: center;
  gap: 0.55rem;
  margin: 0.9rem auto 0;
  padding: 0.45rem 0.9rem 0.45rem 0.6rem;
  width: fit-content;
  max-width: 100%;
  font-size: 0.82rem;
  font-weight: 700;
  color: rgb(255 255 255 / 0.82);
  text-align: left;
  animation: wmx-rise 520ms cubic-bezier(0.22, 1, 0.36, 1) 820ms both;
}
.wmx-hint b { color: #ffe58a; }

@keyframes wmx-spin { to { transform: rotate(360deg); } }
@keyframes wmx-fade-in { from { opacity: 0; } }
@keyframes wmx-burst {
  0% { opacity: 0; transform: scale(0.2); }
  25% { opacity: 1; }
  100% { opacity: 0; transform: scale(1.5); }
}
@keyframes wmx-slam {
  from { opacity: 0; transform: scale(1.9); letter-spacing: 0.35em; }
}
@keyframes wmx-drop { from { opacity: 0; transform: translateY(-14px); } }
@keyframes wmx-rise { from { opacity: 0; transform: translateY(10px); } }
@keyframes wmx-grow { from { transform: scaleX(0); opacity: 0; } }
@keyframes wmx-pop { from { opacity: 0; transform: scale(0.6) translateY(8px); } }
@keyframes wmx-coin { from { transform: rotateY(720deg) scale(0.4); opacity: 0; } }
@keyframes wmx-sheen {
  0% { background-position: 160% 0, 0 0; }
  45%, 100% { background-position: -60% 0, 0 0; }
}
@keyframes wmx-pass {
  0% { transform: translateX(-120%); }
  45%, 100% { transform: translateX(120%); }
}
@keyframes wmx-fall {
  0% { opacity: 0; transform: translate3d(0, 0, 0) rotate(0deg); }
  8% { opacity: 1; }
  85% { opacity: 1; }
  100% { opacity: 0; transform: translate3d(var(--dx), 620px, 0) rotate(var(--r)); }
}

/* Low effects: the look stays, the heavy motion goes. */
html[data-fx="low"] .wmx-confetti,
html[data-fx="low"] .wmx-burst { display: none; }
html[data-fx="low"] .wmx-rays { animation: none; }
html[data-fx="low"] .wmx-title { animation-name: wmx-slam, none; }
html[data-fx="low"] .wmx-title.wmx-loss { animation-name: wmx-drop, none; }
html[data-fx="low"] .wmx-reward::after { display: none; }
html[data-fx="low"] .wmx-title { filter: none; }

@media (prefers-reduced-motion: reduce) {
  .wmx-dialog *,
  .wmx-dialog *::before,
  .wmx-dialog *::after { animation: none !important; }
  .wmx-confetti,
  .wmx-burst,
  .wmx-reward::after { display: none; }
}
`;

let installed = false;
/** Adds the end screen's CSS to <head>, once. */
export function installWinModalFx(): void {
  if (installed || typeof document === "undefined") return;
  installed = true;
  const style = document.createElement("style");
  style.dataset.winModalFx = "";
  style.textContent = CSS;
  document.head.appendChild(style);
}

function reducedMotion(): boolean {
  try {
    return matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

/** Whether the celebration's particles play: high effects, motion allowed. */
export function celebrationOn(): boolean {
  return !isLowEffects() && !reducedMotion();
}

const CONFETTI_COLORS = [
  "#fbbf24",
  "#fde68a",
  "#f59e0b",
  "#38bdf8",
  "#7dd3fc",
  "#ffffff",
  "#22d3ee",
];

// A fixed scatter (no Math.random in render: the same screen each time).
function confettiPieces(n: number): TemplateResult[] {
  const out: TemplateResult[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i * 37) % 100;
    const b = (i * 53 + 17) % 100;
    const x = (a + (i % 3) * 7) % 100;
    const style = [
      `--x:${x}%`,
      `--w:${5 + (b % 4)}px`,
      `--h:${8 + (a % 6)}px`,
      `--c:${CONFETTI_COLORS[i % CONFETTI_COLORS.length]}`,
      `--d:${2200 + ((b * 23) % 1600)}ms`,
      `--t:${150 + ((a * 19) % 900)}ms`,
      `--dx:${(b % 2 === 0 ? 1 : -1) * (20 + (a % 60))}px`,
      `--r:${(b % 2 === 0 ? 1 : -1) * (360 + a * 6)}deg`,
    ].join(";");
    out.push(html`<i style=${style}></i>`);
  }
  return out;
}

/** The win's confetti layer; nothing on low effects or reduced motion. */
export function renderConfetti(): TemplateResult | typeof nothing {
  if (!celebrationOn()) return nothing;
  return html`<div class="wmx-confetti" aria-hidden="true">
    ${confettiPieces(42)}
  </div>`;
}

/**
 * A number that counts up from 0 to `to` after `delay` ms, easing out. Shows
 * `to` at once on low effects or with reduced motion.
 */
@customElement("win-count-up")
export class WinCountUp extends LitElement {
  @property({ type: Number }) to = 0;
  @property({ type: Number }) delay = 0;
  @property({ type: Number }) duration = 1100;

  private shown = 0;
  private frame = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  createRenderRoot() {
    return this;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.start();
  }

  disconnectedCallback(): void {
    this.stop();
    super.disconnectedCallback();
  }

  private stop(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    cancelAnimationFrame(this.frame);
  }

  private start(): void {
    this.stop();
    if (!celebrationOn()) {
      this.shown = this.to;
      this.requestUpdate();
      return;
    }
    this.shown = 0;
    this.requestUpdate();
    this.timer = setTimeout(() => {
      const from = performance.now();
      const step = (now: number) => {
        const t = Math.min(1, (now - from) / this.duration);
        const eased = 1 - (1 - t) * (1 - t) * (1 - t);
        this.shown = Math.round(this.to * eased);
        this.requestUpdate();
        if (t < 1) this.frame = requestAnimationFrame(step);
      };
      this.frame = requestAnimationFrame(step);
    }, this.delay);
  }

  render() {
    return html`${this.shown.toLocaleString()}`;
  }
}
