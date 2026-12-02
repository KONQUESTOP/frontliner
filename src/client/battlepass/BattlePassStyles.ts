import { css, unsafeCSS } from "lit";
import { rarityHostVars } from "./Rarity";
import { skinSwatchStyles } from "./SkinSwatch";
import { CHAMFER_PAD, CHAMFER_SLICE, chamferUrl, hexUrl } from "./VaultArt";
import { vaultStyles } from "./VaultFx";

// The Battle Pass's look: a steel vault. Chamfered sci-fi panels with lit
// edges (9-slice SVG frames from VaultArt), gold for progress, purple neon
// for the Frontliner Pass, green for Plutonium, blue and purple for the
// common and rare crates.

const u = (s: string) => unsafeCSS(s);
const FRAMES = {
  steel: chamferUrl({
    edge: "rgba(150,165,190,0.3)",
    fill: "rgba(17,21,29,0.93)",
    fill2: "rgba(8,10,14,0.95)",
    cut: 16,
  }),
  amber: chamferUrl({
    edge: "rgba(255,180,70,0.6)",
    glow: "#ff9f1c",
    glowAlpha: 0.45,
    fill: "rgba(18,21,27,0.93)",
    fill2: "rgba(8,10,14,0.95)",
    cut: 18,
  }),
  gold: chamferUrl({
    edge: "#ffbd45",
    glow: "#ff9f1c",
    glowAlpha: 0.85,
    fill: "rgba(24,22,19,0.94)",
    fill2: "rgba(9,10,13,0.96)",
    cut: 20,
    edgeWidth: 2,
  }),
  sub: chamferUrl({
    edge: "rgba(150,165,190,0.32)",
    fill: "rgba(8,10,14,0.85)",
    fill2: "rgba(14,17,23,0.9)",
    cut: 10,
  }),
  purple: chamferUrl({
    edge: "#b874ff",
    glow: "#9b4dff",
    glowAlpha: 0.9,
    fill: "rgba(70,26,135,0.62)",
    fill2: "rgba(34,12,70,0.82)",
    cut: 10,
    edgeWidth: 2,
  }),
  tile: chamferUrl({
    edge: "rgba(150,165,190,0.3)",
    fill: "#1a1f29",
    fill2: "#0c0f15",
    cut: 9,
  }),
  tilePurple: chamferUrl({
    edge: "#a865ff",
    glow: "#8b3dff",
    glowAlpha: 0.75,
    fill: "#2f1557",
    fill2: "#170a2e",
    cut: 9,
    edgeWidth: 1.8,
  }),
  tileGreen: chamferUrl({
    edge: "#3ee07a",
    glow: "#22c55e",
    glowAlpha: 0.8,
    fill: "#0f3a24",
    fill2: "#071a10",
    cut: 9,
    edgeWidth: 1.8,
  }),
  tileGold: chamferUrl({
    edge: "#ffc14a",
    glow: "#ff9f1c",
    glowAlpha: 1,
    fill: "#33250d",
    fill2: "#161008",
    cut: 9,
    edgeWidth: 2.2,
  }),
  tileClaimed: chamferUrl({
    edge: "rgba(74,222,128,0.45)",
    fill: "#121a17",
    fill2: "#0b0f0e",
    cut: 9,
  }),
};
const HEX = {
  idle: hexUrl("rgba(170,182,200,0.55)", "#12161d"),
  passed: hexUrl("#ffb52e", "#231a0b"),
  current: hexUrl("#ffe2a0", "#ffb52e", 2.5),
};
const PAD = u(`${CHAMFER_PAD}px`);
const SLICE = u(`${CHAMFER_SLICE}`);
const SLICE_PX = u(`${CHAMFER_SLICE}px`);

export const battlePassStyles = css`
  ${vaultStyles}
  ${rarityHostVars}
  ${skinSwatchStyles}
  :host {
    --gold: #ffb52e;
    --gold-hi: #ffd77a;
    --amber: #ff9f1c;
    --purple: #b874ff;
    --purple-hi: #dcbcff;
    --green: #3ee07a;
    --blue: #38a8ff;
    --aqua: #6cc4ff;
    --line: rgb(150 165 190 / 0.2);
    --muted: rgb(214 222 235 / 0.62);
    --ease: cubic-bezier(0.2, 0.8, 0.2, 1);
    --f-steel: ${u(FRAMES.steel)};
    --f-amber: ${u(FRAMES.amber)};
    --f-gold: ${u(FRAMES.gold)};
    --f-sub: ${u(FRAMES.sub)};
    --f-purple: ${u(FRAMES.purple)};
    --f-tile: ${u(FRAMES.tile)};
    --f-tile-purple: ${u(FRAMES.tilePurple)};
    --f-tile-green: ${u(FRAMES.tileGreen)};
    --f-tile-gold: ${u(FRAMES.tileGold)};
    --f-tile-claimed: ${u(FRAMES.tileClaimed)};
    position: fixed;
    inset: 0;
    z-index: 100000;
    display: grid;
    place-items: center;
    font-family: Inter, Arial, sans-serif;
    color: #fff;
  }
  button {
    font: inherit;
  }
  .ic {
    width: 18px;
    height: 18px;
    flex-shrink: 0;
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
  }

  /* --- Chamfered panels ---------------------------------------------------- */
  .vp {
    position: relative;
    isolation: isolate;
    --frame: var(--f-steel);
  }
  .vp::before {
    content: "";
    position: absolute;
    inset: calc(-1 * ${PAD});
    z-index: -1;
    border: ${SLICE_PX} solid transparent;
    border-image: var(--frame) ${SLICE} fill / ${SLICE_PX} stretch;
    pointer-events: none;
  }
  .vp.amber {
    --frame: var(--f-amber);
  }
  .vp.gold {
    --frame: var(--f-gold);
  }
  .vp.sub {
    --frame: var(--f-sub);
  }
  .vp.purple {
    --frame: var(--f-purple);
  }
  /* A light that runs along a panel's top edge now and then. */
  .sweep {
    position: absolute;
    inset: 0;
    overflow: hidden;
    pointer-events: none;
    z-index: 0;
    clip-path: inset(0 round 4px);
  }
  .sweep::after {
    content: "";
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    width: 30%;
    background: linear-gradient(
      100deg,
      transparent,
      rgb(255 214 140 / 0.07) 45%,
      rgb(255 230 180 / 0.13) 50%,
      rgb(255 214 140 / 0.07) 55%,
      transparent
    );
    transform: translateX(-120%);
    animation: panel-sweep 8s ease-in-out 2s infinite;
  }
  @keyframes panel-sweep {
    0% {
      transform: translateX(-120%);
    }
    30%,
    100% {
      transform: translateX(420%);
    }
  }

  /* --- Frame ----------------------------------------------------------------- */
  .backdrop {
    position: absolute;
    inset: 0;
    background: rgb(2 3 6 / 0.86);
    -webkit-backdrop-filter: blur(16px);
    backdrop-filter: blur(16px);
    animation: fade 0.3s var(--ease);
  }
  .panel {
    position: relative;
    display: flex;
    flex-direction: column;
    width: min(1320px, calc(100vw - 48px));
    height: calc(100dvh - 48px);
    background: #07090d;
    border: 1px solid rgb(255 170 60 / 0.3);
    border-radius: 8px;
    box-shadow:
      0 0 0 1px #000,
      0 0 70px -12px rgb(255 150 30 / 0.35),
      0 40px 90px -30px #000;
    overflow: hidden;
    isolation: isolate;
    animation: panel-in 0.28s var(--ease);
  }
  .content {
    position: relative;
    z-index: 1;
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .panel.intro-doors {
    animation: none;
  }
  .content.intro-doors {
    animation: content-in 0.7s var(--ease) 0.95s both;
  }
  .content.intro-fade {
    animation: fade 0.2s linear both;
  }
  @keyframes content-in {
    from {
      transform: scale(0.965);
      filter: brightness(1.6);
    }
  }

  /* --- Hero: title, wallet, tabs ---------------------------------------------- */
  header {
    display: flex;
    align-items: flex-start;
    gap: 12px 16px;
    padding: 22px 28px 4px;
  }
  header .title {
    margin-right: auto;
    min-width: 0;
  }
  h1 {
    margin: 0;
    font-size: 42px;
    line-height: 1;
    font-weight: 900;
    font-style: italic;
    letter-spacing: 0.01em;
    text-transform: uppercase;
    background: linear-gradient(180deg, #ffffff 30%, #c9d2e0);
    -webkit-background-clip: text;
    background-clip: text;
    color: transparent;
    filter: drop-shadow(0 2px 0 rgb(0 0 0 / 0.6))
      drop-shadow(0 0 18px rgb(255 170 60 / 0.18));
    padding-right: 6px;
  }
  .subtitle {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px 10px;
    margin-top: 8px;
    font-size: 19px;
    font-weight: 800;
    font-style: italic;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: #9aa5b6;
  }
  .season-name {
    color: var(--gold);
    text-shadow: 0 0 14px rgb(255 159 28 / 0.55);
  }
  .dash {
    color: #5d6878;
    font-style: normal;
  }
  .test-pill {
    padding: 2px 9px;
    border-radius: 999px;
    border: 1px solid rgb(255 181 46 / 0.4);
    background: rgb(255 181 46 / 0.08);
    color: var(--gold-hi);
    font-size: 10px;
    font-style: normal;
    letter-spacing: 0.04em;
    text-transform: none;
  }
  .hud {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 7px;
  }
  .wallet,
  .head-actions {
    display: flex;
    align-items: center;
    gap: 7px;
  }
  .chip {
    position: relative;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    height: 44px;
    box-sizing: border-box;
    padding: 0 14px 0 9px;
    border-radius: 999px;
    background: linear-gradient(
      180deg,
      rgb(26 31 40 / 0.92),
      rgb(9 11 15 / 0.92)
    );
    border: 1px solid rgb(150 165 190 / 0.26);
    box-shadow:
      inset 0 1px 0 rgb(255 255 255 / 0.06),
      0 6px 18px -8px #000;
    font-weight: 800;
    font-size: 15px;
    font-variant-numeric: tabular-nums;
  }
  .chip img {
    width: 24px;
    height: 24px;
  }
  .caps-chip {
    border-color: rgb(255 170 60 / 0.4);
  }
  .caps-chip img {
    filter: drop-shadow(0 0 6px rgb(255 150 30 / 0.7));
  }
  .chip-text {
    display: flex;
    flex-direction: column;
    line-height: 1.05;
  }
  .chip-label {
    font-size: 9px;
    font-weight: 800;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--muted);
  }
  .pu-chip {
    border-color: rgb(62 224 122 / 0.36);
  }
  .pu-chip .num {
    color: #8ff5b4;
  }
  .rare-chip .chip-label {
    color: var(--aqua);
  }
  .chip.pulse {
    animation: chip-pulse 0.7s var(--ease);
  }
  @keyframes chip-pulse {
    40% {
      box-shadow:
        0 0 0 2px rgb(255 190 80 / 0.8),
        0 0 26px 4px rgb(255 159 28 / 0.65);
      transform: scale(1.06);
    }
  }
  .pu-chip.pulse {
    animation-name: chip-pulse-pu;
  }
  @keyframes chip-pulse-pu {
    40% {
      box-shadow:
        0 0 0 2px rgb(62 224 122 / 0.8),
        0 0 26px 4px rgb(34 197 94 / 0.6);
      transform: scale(1.06);
    }
  }
  .floater {
    position: absolute;
    right: 4px;
    top: calc(100% + 6px);
    z-index: 3;
    color: var(--gold-hi);
    font-weight: 900;
    font-size: 15px;
    white-space: nowrap;
    pointer-events: none;
    text-shadow: 0 0 12px rgb(255 159 28 / 0.8);
    animation: float 1.8s var(--ease) forwards;
  }
  .floater.pu {
    color: #8ff5b4;
    text-shadow: 0 0 10px rgb(34 197 94 / 0.7);
  }
  .icon-btn,
  .ghost {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    height: 44px;
    min-width: 44px;
    box-sizing: border-box;
    padding: 0 15px;
    border-radius: 999px;
    border: 1px solid rgb(150 165 190 / 0.3);
    background: linear-gradient(
      180deg,
      rgb(26 31 40 / 0.92),
      rgb(9 11 15 / 0.92)
    );
    color: #e6ebf2;
    font-size: 14px;
    font-weight: 700;
    white-space: nowrap;
    cursor: pointer;
    transition:
      border-color 0.2s var(--ease),
      box-shadow 0.2s var(--ease),
      color 0.2s var(--ease);
  }
  .icon-btn:hover,
  .ghost:hover {
    border-color: rgb(255 190 90 / 0.7);
    box-shadow: 0 0 16px -2px rgb(255 159 28 / 0.55);
    color: #fff;
  }
  .host-btn {
    color: var(--gold-hi);
    border-color: rgb(255 181 46 / 0.75);
    box-shadow:
      0 0 14px -4px rgb(255 159 28 / 0.6),
      inset 0 0 12px -6px rgb(255 159 28 / 0.6);
  }
  .host-btn.on {
    background: linear-gradient(
      180deg,
      rgb(255 181 46 / 0.28),
      rgb(255 181 46 / 0.1)
    );
  }
  .close-btn {
    width: 44px;
    padding: 0;
  }
  .tabs {
    display: flex;
    gap: 12px;
    padding: 14px 28px 16px;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .tabs button {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    flex-shrink: 0;
    min-width: 150px;
    height: 46px;
    padding: 0 22px;
    border-radius: 999px;
    border: 1px solid rgb(150 165 190 / 0.22);
    background: linear-gradient(
      180deg,
      rgb(24 29 37 / 0.9),
      rgb(8 10 14 / 0.9)
    );
    color: rgb(226 232 240 / 0.78);
    font-size: 16px;
    font-weight: 700;
    white-space: nowrap;
    cursor: pointer;
    transition:
      color 0.2s,
      border-color 0.2s,
      box-shadow 0.2s;
  }
  .tabs button .ic {
    width: 20px;
    height: 20px;
  }
  .tabs button:hover {
    color: #fff;
    border-color: rgb(255 190 90 / 0.5);
  }
  .tabs button.active {
    color: #fff;
    border: 1.5px solid var(--gold);
    background: linear-gradient(
      180deg,
      rgb(255 170 50 / 0.3),
      rgb(120 70 10 / 0.25)
    );
    box-shadow:
      0 0 20px -3px rgb(255 159 28 / 0.75),
      inset 0 0 14px -4px rgb(255 190 80 / 0.7);
  }
  .tabs button.active .ic {
    color: var(--gold-hi);
  }
  .badge {
    min-width: 20px;
    height: 20px;
    padding: 0 6px;
    box-sizing: border-box;
    border-radius: 10px;
    background: var(--gold);
    color: #1a1000;
    font-size: 11px;
    font-weight: 900;
    line-height: 20px;
    box-shadow: 0 0 10px rgb(255 159 28 / 0.8);
  }

  .ad-reward-row {
    display: flex;
    justify-content: flex-end;
    margin-bottom: 10px;
  }
  .body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 14px 30px 34px;
    scrollbar-width: thin;
    scrollbar-color: rgb(255 170 60 / 0.35) transparent;
    /* Cards scroll away under the hero softly, not cut on a hard line. */
    -webkit-mask-image: linear-gradient(180deg, transparent, #000 16px);
    mask-image: linear-gradient(180deg, transparent, #000 16px);
  }
  .pane {
    display: flex;
    flex-direction: column;
    gap: 26px;
    animation: pane-in 0.4s var(--ease);
  }
  .pane-intro {
    margin: 0;
    color: var(--muted);
    font-size: 14px;
  }
  .vault-locked {
    margin: clamp(40px, 12vh, 120px) auto 0;
    max-width: 440px;
    padding: 34px 30px 30px;
    text-align: center;
    border-radius: 18px;
    background: linear-gradient(
      180deg,
      rgb(28 22 14 / 0.88),
      rgb(10 9 8 / 0.92)
    );
    border: 1px solid rgb(245 176 66 / 0.45);
    box-shadow:
      0 0 0 1px rgb(0 0 0 / 0.6) inset,
      0 0 40px rgb(245 158 11 / 0.18),
      0 24px 60px rgb(0 0 0 / 0.55);
    animation: pane-in 0.4s var(--ease);
  }
  .vault-locked-emblem {
    display: grid;
    place-items: center;
    width: 92px;
    height: 92px;
    margin: 0 auto 16px;
    color: #f5b042;
    border-radius: 50%;
    background: radial-gradient(
      circle,
      rgb(245 176 66 / 0.22),
      transparent 70%
    );
    filter: drop-shadow(0 0 14px rgb(245 158 11 / 0.55));
  }
  .vault-locked-title {
    margin: 0 0 8px;
    font-size: 24px;
    font-weight: 900;
    font-style: italic;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: #fff;
  }
  .vault-locked-text {
    margin: 0 0 22px;
    color: var(--muted);
    font-size: 14px;
    line-height: 1.5;
  }
  .vault-locked-btn {
    padding: 12px 34px;
    border: 0;
    border-radius: 999px;
    font-weight: 900;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: #1a1204;
    background: linear-gradient(180deg, #ffd36b, #f59e0b);
    box-shadow: 0 0 24px rgb(245 158 11 / 0.45);
    cursor: pointer;
    transition:
      transform 0.12s,
      filter 0.15s;
  }
  /* Under the vault door, which sits off-centre (--door-x) on wide panels. */
  @media (min-width: 761px) {
    .vault-locked {
      position: relative;
      left: calc(var(--door-x, 45%) - 50%);
    }
  }
  .vault-locked-btn:hover {
    filter: brightness(1.08);
    transform: translateY(-1px);
  }
  .card-title {
    position: relative;
    font-size: 14px;
    font-weight: 800;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: #dfe5ee;
  }
  .accent {
    margin-left: 10px;
    color: var(--gold);
    font-style: italic;
    font-weight: 900;
    letter-spacing: -0.02em;
    text-shadow: 0 0 10px rgb(255 159 28 / 0.8);
  }
  .muted {
    margin: 0;
    color: var(--muted);
    font-size: 13px;
  }
  .small {
    font-size: 12px;
  }
  .primary {
    position: relative;
    padding: 11px 20px;
    border: 0;
    border-radius: 999px;
    background: linear-gradient(180deg, #ffd77a, #ffa51f 60%, #e07b06);
    color: #1d1000;
    font-size: 14px;
    font-weight: 800;
    letter-spacing: 0.02em;
    cursor: pointer;
    box-shadow:
      0 0 18px -4px rgb(255 159 28 / 0.8),
      inset 0 1px 0 rgb(255 255 255 / 0.5);
    transition:
      filter 0.2s var(--ease),
      transform 0.2s var(--ease),
      box-shadow 0.2s var(--ease);
  }
  .primary:hover:not(:disabled) {
    filter: brightness(1.1);
    transform: translateY(-1px);
  }
  .primary:disabled {
    background: rgb(255 255 255 / 0.06);
    color: rgb(255 255 255 / 0.42);
    box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.1);
    cursor: default;
  }
  /* Neon outline buttons: the crates'. */
  .neon-btn {
    width: 100%;
    height: 46px;
    border-radius: 999px;
    border: 2px solid var(--k);
    background: linear-gradient(
      180deg,
      color-mix(in srgb, var(--k) 26%, #0c1018),
      color-mix(in srgb, var(--k) 8%, #07090d)
    );
    color: #fff;
    font-size: 16px;
    font-weight: 700;
    cursor: pointer;
    box-shadow:
      0 0 18px -3px var(--k),
      inset 0 0 16px -6px var(--k);
    transition:
      box-shadow 0.2s var(--ease),
      transform 0.2s var(--ease);
  }
  .neon-btn:hover:not(:disabled) {
    transform: translateY(-1px);
    box-shadow:
      0 0 28px 0 var(--k),
      inset 0 0 20px -4px var(--k);
  }
  .neon-btn:disabled {
    cursor: default;
    opacity: 0.55;
    box-shadow: inset 0 0 14px -8px var(--k);
  }

  /* --- Level and next reward ------------------------------------------------ */
  .summary {
    display: grid;
    grid-template-columns: minmax(0, 1.55fr) minmax(0, 1fr);
    gap: 26px;
    margin-top: 6px;
  }
  .level-card {
    display: flex;
    align-items: center;
    gap: 26px;
    padding: 20px 30px 20px 26px;
    min-height: 118px;
    box-sizing: border-box;
  }
  .level-badge {
    position: relative;
    flex-shrink: 0;
    display: grid;
    place-items: center;
    width: 92px;
    height: 104px;
  }
  .level-badge svg {
    position: absolute;
    inset: -14px;
    width: calc(100% + 28px);
    height: calc(100% + 28px);
    overflow: visible;
  }
  .level-badge .hb-glow {
    animation: vd-breathe 3.2s ease-in-out infinite;
  }
  .level-badge span {
    position: relative;
    font-size: 44px;
    font-weight: 900;
    line-height: 1;
    background: linear-gradient(180deg, #fff3cf, #ffb52e 70%);
    -webkit-background-clip: text;
    background-clip: text;
    color: transparent;
    filter: drop-shadow(0 0 8px rgb(255 159 28 / 0.6));
  }
  .lvl-burst {
    position: absolute;
    inset: -30px;
    border-radius: 50%;
    border: 3px solid var(--gold-hi);
    box-shadow:
      0 0 30px 6px rgb(255 159 28 / 0.8),
      inset 0 0 30px rgb(255 159 28 / 0.6);
    opacity: 0;
    pointer-events: none;
    animation: lvl-burst 0.9s var(--ease);
  }
  @keyframes lvl-burst {
    0% {
      opacity: 1;
      transform: scale(0.4);
    }
    100% {
      opacity: 0;
      transform: scale(1.6);
    }
  }
  .progress-main {
    flex: 1;
    min-width: 0;
  }
  .progress-top {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 8px;
  }
  .level-text {
    font-size: 30px;
    font-weight: 900;
    font-style: italic;
    text-transform: uppercase;
    letter-spacing: 0.03em;
    line-height: 1.1;
  }
  .xp-text {
    font-size: 17px;
    font-weight: 800;
    color: #eef2f7;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .xp-bar {
    position: relative;
    margin-top: 12px;
    height: 12px;
    border-radius: 999px;
    background: linear-gradient(180deg, #07090d, #161b23);
    box-shadow:
      inset 0 0 0 1px rgb(150 165 190 / 0.25),
      inset 0 2px 4px rgb(0 0 0 / 0.6);
  }
  .xp-fill {
    position: relative;
    height: 100%;
    min-width: 12px;
    border-radius: 999px;
    background: linear-gradient(90deg, #ff8a00, #ffb52e 70%, #ffe29c);
    box-shadow:
      0 0 12px rgb(255 159 28 / 0.9),
      0 0 3px rgb(255 220 150 / 0.9);
    transition: width 0.8s var(--ease);
    overflow: hidden;
  }
  .xp-fill::after {
    content: "";
    position: absolute;
    inset: 0;
    background: linear-gradient(
      90deg,
      transparent,
      rgb(255 255 255 / 0.65),
      transparent
    );
    transform: translateX(-100%);
    animation: bar-sheen 3.4s ease-in-out infinite;
  }
  @keyframes bar-sheen {
    60%,
    100% {
      transform: translateX(100%);
    }
  }
  .progress-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px 14px;
    margin-top: 10px;
    font-size: 14px;
    color: #c8d0dc;
    padding-right: 48px;
  }
  .claim-all {
    padding: 8px 16px;
    font-size: 13px;
  }
  .claim-all:disabled {
    display: none;
  }
  .slashes {
    position: absolute;
    right: 26px;
    bottom: 14px;
    color: var(--gold);
    font-size: 20px;
    font-weight: 900;
    font-style: italic;
    letter-spacing: -0.02em;
    text-shadow: 0 0 10px rgb(255 159 28 / 0.9);
    pointer-events: none;
  }
  .next-card {
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 18px 22px 20px;
    box-sizing: border-box;
  }
  .next-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 16px;
    flex: 1;
  }
  .next-item {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 12px 16px;
    min-height: 64px;
    min-width: 0;
  }
  .next-icon {
    flex-shrink: 0;
    display: grid;
    place-items: center;
    width: 50px;
    height: 44px;
  }
  .next-text {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }
  .next-track {
    font-size: 12px;
    font-weight: 800;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: #aeb8c7;
    white-space: nowrap;
  }
  .next-item.premium .next-track {
    color: #ffb24a;
    text-shadow: 0 0 10px rgb(255 159 28 / 0.6);
  }
  .next-name {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: 17px;
    font-weight: 900;
    text-transform: uppercase;
  }
  .next-name .ic.lock {
    width: 15px;
    height: 15px;
    color: #fff;
  }
  /* The padlock says it; the words are for screen readers. */
  .next-lock {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
  }

  /* Plutonium badges */
  .next-pu,
  .tile-pu {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    align-self: flex-start;
    border-radius: 999px;
    background: rgb(10 60 32 / 0.75);
    box-shadow: inset 0 0 0 1px rgb(62 224 122 / 0.55);
    color: #bff8d2;
    font-weight: 800;
    white-space: nowrap;
  }
  .next-pu {
    padding: 2px 8px 2px 5px;
    font-size: 12px;
  }
  .next-pu img {
    width: 14px;
    height: 14px;
  }
  .tile-pu {
    align-self: center;
    padding: 1px 7px 1px 3px;
    font-size: 11px;
  }
  .tile-pu img {
    width: 14px;
    height: 14px;
  }
  .tile-pu img,
  .next-pu img,
  .pu-chip img,
  .offer-caps img.pu,
  .ri-pu {
    filter: brightness(1.7) drop-shadow(0 0 4px rgb(62 224 122 / 0.9));
  }

  /* Flags, crowns and bomb effects a pass level unlocks. */
  .xr-common {
    --xc: var(--r-common);
  }
  .xr-rare {
    --xc: var(--r-rare);
  }
  .xr-epic {
    --xc: var(--r-epic);
  }
  .xr-legendary {
    --xc: var(--r-legendary);
  }
  .ri-extra {
    display: block;
    width: 40px;
    height: 40px;
    border-radius: 6px;
    box-shadow:
      0 0 0 2px var(--xc),
      0 0 14px -2px var(--xc);
  }
  .tile.has-extra .tile-label {
    color: #fff;
  }
  .tile-caps {
    position: absolute;
    top: 5px;
    left: 7px;
    display: inline-flex;
    align-items: center;
    gap: 2px;
    font-size: 10px;
    font-weight: 800;
    color: var(--gold-hi);
  }
  .tile-caps img {
    width: 12px;
    height: 12px;
  }
  .tile-extras {
    position: absolute;
    top: 5px;
    left: 6px;
    display: flex;
    gap: 2px;
  }
  .tile-extras .tx {
    width: 18px;
    height: 18px;
    border-radius: 4px;
    box-shadow: 0 0 0 1.5px var(--xc);
  }
  .next-extra {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-top: 2px;
    font-size: 12px;
    font-weight: 800;
    color: color-mix(in srgb, var(--xc) 45%, #fff);
  }
  .next-extra .nx {
    width: 18px;
    height: 18px;
    border-radius: 4px;
    box-shadow: 0 0 0 1.5px var(--xc);
  }

  /* Reward icons */
  .ri-caps {
    width: 38px;
    height: 38px;
    filter: drop-shadow(0 0 7px rgb(255 140 20 / 0.85));
  }
  .ri-skin {
    display: block;
    width: 42px;
    height: 42px;
    border-radius: 6px;
    overflow: hidden;
    border: 2px solid var(--accent);
  }
  .ticket {
    display: inline-block;
    flex-shrink: 0;
    width: 34px;
    height: 22px;
    border-radius: 3px;
    -webkit-mask:
      radial-gradient(circle at 0 50%, transparent 5px, #000 5.5px) left / 51%
        100% no-repeat,
      radial-gradient(circle at 100% 50%, transparent 5px, #000 5.5px) right /
        51% 100% no-repeat;
    mask:
      radial-gradient(circle at 0 50%, transparent 5px, #000 5.5px) left / 51%
        100% no-repeat,
      radial-gradient(circle at 100% 50%, transparent 5px, #000 5.5px) right /
        51% 100% no-repeat;
  }
  .ticket.common {
    background:
      linear-gradient(
        90deg,
        transparent 62%,
        rgb(0 0 0 / 0.25) 62% 65%,
        transparent 65%
      ),
      linear-gradient(160deg, #ffffff, #c4ccd8 55%, #8a95a6);
  }
  .ticket.rare {
    background:
      linear-gradient(
        90deg,
        transparent 62%,
        rgb(0 0 0 / 0.25) 62% 65%,
        transparent 65%
      ),
      linear-gradient(160deg, #d6ecff, #3b9cff 55%, #1d5fb8);
  }
  .tile .ticket,
  .next-icon .ticket {
    width: 40px;
    height: 26px;
    filter: drop-shadow(0 0 6px rgb(200 225 255 / 0.55));
  }
  .tile .ticket.rare,
  .next-icon .ticket.rare {
    filter: drop-shadow(0 0 7px rgb(59 156 255 / 0.85));
  }
  .chip .ticket {
    width: 28px;
    height: 18px;
  }

  /* --- Reward track ------------------------------------------------------------ */
  .track-card {
    padding: 18px 24px 16px;
  }
  .track-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    margin-bottom: 8px;
  }
  .track-head .card-title {
    font-size: 19px;
    font-weight: 900;
  }
  .track-nav {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .track-nav .icon-btn {
    width: 40px;
    min-width: 40px;
    height: 40px;
    padding: 0;
  }
  .track-nav .ghost {
    height: 40px;
    padding: 0 22px;
  }
  .track {
    display: flex;
    gap: 6px;
  }
  .track-labels {
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    width: 150px;
  }
  .lbl {
    height: 94px;
    display: flex;
    align-items: center;
    gap: 12px;
    font-size: 15px;
    font-weight: 800;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: #eef2f7;
    line-height: 1.25;
  }
  .lbl .ticket {
    width: 30px;
    height: 20px;
  }
  .lbl.premium {
    color: #c48bff;
    text-shadow: 0 0 12px rgb(155 77 255 / 0.6);
  }
  .lbl .ic.lock {
    width: 26px;
    height: 26px;
    color: #b874ff;
    filter: drop-shadow(0 0 6px rgb(155 77 255 / 0.9));
  }
  .lbl-gap {
    height: 46px;
  }
  .track-scroller {
    flex: 1;
    min-width: 0;
    overflow-x: auto;
    scrollbar-width: thin;
    scrollbar-color: rgb(255 170 60 / 0.35) transparent;
    -webkit-mask-image: linear-gradient(
      90deg,
      transparent,
      #000 22px,
      #000 calc(100% - 22px),
      transparent
    );
    mask-image: linear-gradient(
      90deg,
      transparent,
      #000 22px,
      #000 calc(100% - 22px),
      transparent
    );
  }
  .track-row {
    position: relative;
    display: flex;
    width: max-content;
    padding: 4px 22px 14px;
  }
  .track-line {
    position: absolute;
    top: calc(4px + 94px + 23px - 2px);
    left: calc(22px + 58px);
    right: calc(22px + 58px);
    height: 4px;
    border-radius: 999px;
    background: linear-gradient(180deg, #0a0d12, #262d38);
    box-shadow: inset 0 0 0 1px rgb(150 165 190 / 0.22);
  }
  .track-line-fill {
    height: 100%;
    width: calc(var(--fill) * 100%);
    border-radius: 999px;
    background: linear-gradient(90deg, #ff8a00, #ffd77a);
    box-shadow:
      0 0 10px rgb(255 159 28 / 0.95),
      0 0 24px rgb(255 159 28 / 0.5);
    transition: width 0.8s var(--ease);
  }
  .node {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    width: 116px;
    flex: 0 0 116px;
  }
  .dot {
    position: relative;
    z-index: 1;
    display: grid;
    place-items: center;
    height: 46px;
  }
  .dot span {
    display: grid;
    place-items: center;
    width: 32px;
    height: 36px;
    background: ${u(HEX.idle)} center / 100% 100% no-repeat;
    color: #e6ebf2;
    font-size: 14px;
    font-weight: 800;
  }
  .node.passed .dot span {
    background-image: ${u(HEX.passed)};
    color: var(--gold-hi);
  }
  .node.current .dot span {
    width: 42px;
    height: 47px;
    background-image: ${u(HEX.current)};
    color: #1d1000;
    font-size: 17px;
    font-weight: 900;
    filter: drop-shadow(0 0 8px rgb(255 159 28 / 0.95))
      drop-shadow(0 0 18px rgb(255 159 28 / 0.55));
  }
  .tile {
    position: relative;
    isolation: isolate;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    width: 102px;
    height: 82px;
    margin: 6px 0;
    padding: 8px 6px;
    box-sizing: border-box;
    border: 0;
    background: none;
    color: #fff;
    cursor: default;
    --frame: var(--f-tile);
    transition:
      transform 0.25s var(--ease),
      filter 0.25s var(--ease),
      opacity 0.25s var(--ease);
  }
  .tile::before {
    content: "";
    position: absolute;
    inset: calc(-1 * ${PAD});
    z-index: -1;
    border: ${SLICE_PX} solid transparent;
    border-image: var(--frame) ${SLICE} fill / ${SLICE_PX} stretch;
    pointer-events: none;
  }
  /* The glow behind a tile on hover and while claimable. */
  .tile::after {
    content: "";
    position: absolute;
    inset: -6px;
    z-index: -2;
    border-radius: 12px;
    background: radial-gradient(
      closest-side,
      var(--tile-glow, rgb(255 159 28 / 0.45)),
      transparent
    );
    opacity: 0;
    transition: opacity 0.25s var(--ease);
    pointer-events: none;
  }
  .tile:hover {
    transform: translateY(-4px);
  }
  .tile:hover::after {
    opacity: 1;
  }
  .tile.premium {
    --frame: var(--f-tile-purple);
    --tile-glow: rgb(155 77 255 / 0.5);
  }
  .tile.has-pu {
    --frame: var(--f-tile-green);
    --tile-glow: rgb(34 197 94 / 0.5);
    gap: 3px;
  }
  .tile.is-skin.is-rare,
  .tile.has-extra.extra-epic,
  .tile.has-extra.extra-legendary {
    filter: drop-shadow(
      0 0 6px color-mix(in srgb, var(--r-legendary) 55%, transparent)
    );
  }
  .tile.ready {
    --frame: var(--f-tile-gold);
    cursor: pointer;
  }
  .tile.ready::after {
    animation: ready-glow 1.8s ease-in-out infinite;
  }
  @keyframes ready-glow {
    50% {
      opacity: 1;
    }
  }
  .tile.claimed {
    --frame: var(--f-tile-claimed);
    opacity: 0.55;
  }
  .tile.locked {
    opacity: 0.88;
  }
  .tile-icon {
    display: grid;
    place-items: center;
    height: 38px;
  }
  .tile.has-pu .tile-icon {
    height: 30px;
  }
  .tile.has-pu .ri-caps {
    width: 30px;
    height: 30px;
  }
  .tile-label {
    max-width: 100%;
    overflow: hidden;
    font-size: 12px;
    font-weight: 800;
    line-height: 1.15;
    text-align: center;
    text-transform: uppercase;
    color: #fff;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
  }
  /* Ticket labels take two lines ("1x common / ticket"): a smaller icon so
     both lines fit inside the tile. */
  .tile.is-ticket {
    gap: 3px;
  }
  .tile.is-ticket .tile-icon {
    height: 28px;
  }
  .tile.is-ticket .tile-icon > * {
    max-height: 28px;
  }
  .tile.is-ticket .tile-label {
    font-size: 11px;
    line-height: 1.1;
  }
  /* With Host Tools in the header there is no room for the button words
     below 1440 px: icon-only buttons keep the pills off the door's hub. */
  @media (max-width: 1440px) and (min-width: 761px) {
    .head-actions:has(.host-btn) .help-label,
    .head-actions:has(.host-btn) .host-label {
      display: none;
    }
    .head-actions:has(.host-btn) .icon-btn {
      width: 46px;
      padding: 0;
    }
  }
  .tile .ticket + * {
    margin: 0;
  }
  .tile-check {
    position: absolute;
    top: 5px;
    right: 6px;
    display: grid;
    place-items: center;
    width: 17px;
    height: 17px;
    border-radius: 50%;
    background: #16a34a;
    color: #fff;
    box-shadow: 0 0 8px rgb(74 222 128 / 0.8);
  }
  .tile-check .ic {
    width: 11px;
    height: 11px;
  }
  .tile-lock {
    position: absolute;
    top: 5px;
    right: 7px;
    color: #e4cdff;
    line-height: 0;
  }
  .tile-lock .ic {
    width: 15px;
    height: 15px;
    filter: drop-shadow(0 0 4px rgb(155 77 255 / 0.9));
  }
  .tile.has-pu .tile-lock {
    color: #c9f7d9;
  }
  .tile-claim {
    position: absolute;
    bottom: -10px;
    padding: 2px 10px;
    border-radius: 999px;
    background: linear-gradient(180deg, #ffe29c, #ffa51f);
    color: #1d1000;
    font-size: 10px;
    font-weight: 900;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    box-shadow: 0 0 10px rgb(255 159 28 / 0.9);
  }

  /* --- Crates ------------------------------------------------------------------ */
  .crates {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 26px;
  }
  .crate-card {
    position: relative;
    display: grid;
    grid-template-columns: minmax(0, 1.08fr) minmax(0, 1fr);
    align-items: center;
    gap: 10px 22px;
    padding: 10px 20px 18px 6px;
    --k: var(--blue);
  }
  .crate-card.rare {
    --k: var(--purple);
  }
  .crate-stage {
    position: relative;
    height: 250px;
  }
  .crate-beam {
    position: absolute;
    left: 50%;
    bottom: 40px;
    width: 70%;
    height: 80%;
    transform: translateX(-50%);
    background: radial-gradient(
      50% 60% at 50% 100%,
      color-mix(in srgb, var(--k) 45%, transparent),
      transparent 70%
    );
    animation: beam 3.2s ease-in-out infinite;
    pointer-events: none;
  }
  @keyframes beam {
    50% {
      opacity: 0.6;
    }
  }
  .pedestal {
    position: absolute;
    left: 50%;
    bottom: 0;
    width: 100%;
    max-width: 330px;
    transform: translateX(-50%);
  }
  .pedestal svg,
  .crate-art svg {
    display: block;
    width: 100%;
    height: auto;
    overflow: visible;
  }
  .pedestal .pd-ring {
    animation: vd-breathe 2.6s ease-in-out infinite;
  }
  .crate-art {
    position: absolute;
    left: 50%;
    bottom: 34px;
    width: 82%;
    max-width: 290px;
    transform: translateX(-50%);
    filter: drop-shadow(0 0 18px color-mix(in srgb, var(--k) 40%, transparent));
    animation: crate-hover 4.2s ease-in-out infinite;
  }
  .crate-art .crate-glow {
    opacity: 0;
  }
  @keyframes crate-hover {
    50% {
      transform: translate(-50%, -7px);
    }
  }
  .crate-info {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
    text-align: left;
    min-width: 0;
  }
  .crate-info h3 {
    margin: 0;
    font-size: 26px;
    font-weight: 900;
    letter-spacing: 0.03em;
    text-transform: uppercase;
  }
  .crate-odds {
    margin: 0;
    color: #c3cbd8;
    font-size: 14px;
    line-height: 1.4;
  }
  /* Break the odds only between chances ("1% legendary" stays whole), and
     keep two lines' room so both crates' titles line up. */
  .odds-part {
    white-space: nowrap;
  }
  @media (min-width: 761px) {
    .crate-odds {
      min-height: 2.8em;
    }
  }
  .crate-tickets {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 15px;
    font-weight: 700;
    color: #eef2f7;
  }
  .crate-hint {
    margin: 0;
    text-align: center;
    font-size: 14px;
    font-weight: 700;
    color: #e6ebf2;
  }
  .crate-hint.ready {
    color: var(--gold-hi);
  }
  .link-btn {
    align-self: center;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 2px 6px;
    border: 0;
    background: none;
    color: color-mix(in srgb, var(--k, var(--aqua)) 70%, #fff);
    font-size: 14px;
    font-weight: 800;
    cursor: pointer;
  }
  .link-btn .ic {
    width: 15px;
    height: 15px;
  }
  .link-btn:hover {
    text-decoration: underline;
  }
  .link-btn.inline {
    padding: 0 2px;
  }
  .crates.big .crate-card {
    padding: 16px 26px 22px 10px;
  }
  .crates.big .crate-stage {
    height: 300px;
  }
  .crates.big .crate-art {
    max-width: 300px;
  }
  .schedule {
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 18px 22px 20px;
  }
  .schedule-head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: 4px 16px;
  }
  .schedule-list {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(124px, 1fr));
    gap: 12px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .sched {
    position: relative;
    isolation: isolate;
    display: grid;
    grid-template-columns: auto 1fr;
    grid-template-areas:
      "icon level"
      "icon name";
    align-items: center;
    column-gap: 10px;
    padding: 10px 12px;
    --frame: var(--f-tile);
  }
  .sched::before {
    content: "";
    position: absolute;
    inset: calc(-1 * ${PAD});
    z-index: -1;
    border: ${SLICE_PX} solid transparent;
    border-image: var(--frame) ${SLICE} fill / ${SLICE_PX} stretch;
  }
  .sched .ticket {
    grid-area: icon;
    width: 28px;
    height: 18px;
  }
  .sched.claimed {
    opacity: 0.5;
  }
  .sched.ready {
    --frame: var(--f-tile-gold);
  }
  .sched-level {
    grid-area: level;
    font-size: 13px;
    font-weight: 800;
  }
  .sched-name {
    grid-area: name;
    font-size: 11px;
    font-weight: 700;
    color: var(--muted);
  }
  .sched-state {
    position: absolute;
    top: 7px;
    right: 9px;
    font-size: 10px;
    font-weight: 900;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--gold-hi);
  }
  .sched.claimed .sched-state {
    color: #4ade80;
  }

  /* --- Collection ------------------------------------------------------------ */
  .offer-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 18px;
    flex-wrap: wrap;
    padding: 20px 24px;
  }
  .offer-head-main {
    flex: 1 1 260px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .offer-count {
    font-size: 24px;
    font-weight: 900;
    font-style: italic;
    text-transform: uppercase;
  }
  .offer-bar {
    margin-top: 4px;
    max-width: 460px;
  }
  .offer-note {
    flex: 1 1 260px;
    max-width: 420px;
    line-height: 1.45;
  }
  .offer-group {
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 20px 22px 22px;
  }
  .offer-group.premium {
    --frame: var(--f-purple);
  }
  .offer-title {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
  }
  .offer-title h3 {
    margin: 0;
    font-size: 19px;
    font-weight: 900;
    font-style: italic;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }
  .offer-group.premium h3 {
    color: var(--purple-hi);
    text-shadow: 0 0 12px rgb(155 77 255 / 0.7);
  }
  .offer-sub {
    padding: 3px 10px;
    border-radius: 999px;
    background: rgb(255 255 255 / 0.06);
    color: var(--muted);
    font-size: 11px;
    font-weight: 700;
  }
  .offer-sub.ok {
    background: rgb(62 224 122 / 0.12);
    color: #8ff5b4;
  }
  .src-badge {
    width: 13px;
    height: 13px;
    background: #94a3b8;
    transform: rotate(45deg);
  }
  .src-badge.premium {
    background: linear-gradient(135deg, #e9d5ff, #7c3aed);
    box-shadow: 0 0 10px rgb(168 85 247 / 0.8);
  }
  .mini-crate {
    width: 46px;
  }
  .mini-crate svg {
    display: block;
    width: 100%;
    height: auto;
  }
  .milestones,
  .extras {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
    gap: 12px;
  }
  .extras {
    grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  }
  .milestone,
  .xcard {
    position: relative;
    isolation: isolate;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 12px;
    --frame: var(--f-tile);
  }
  .milestone::before,
  .xcard::before {
    content: "";
    position: absolute;
    inset: calc(-1 * ${PAD});
    z-index: -1;
    border: ${SLICE_PX} solid transparent;
    border-image: var(--frame) ${SLICE} fill / ${SLICE_PX} stretch;
  }
  .milestone.claimed {
    opacity: 0.55;
  }
  .xcard.epic,
  .xcard.legendary {
    filter: drop-shadow(0 0 6px color-mix(in srgb, var(--xc) 60%, transparent));
  }
  .ms-text {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .ms-level {
    font-size: 10px;
    font-weight: 800;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: var(--muted);
  }
  .ms-name {
    font-size: 12px;
    font-weight: 700;
  }
  .ms-check {
    position: absolute;
    top: 5px;
    right: 8px;
    color: #4ade80;
    font-size: 12px;
    font-weight: 900;
  }
  .offer-caps {
    display: flex;
    align-items: center;
    gap: 7px;
  }
  .offer-caps img {
    width: 17px;
    height: 17px;
  }
  .sub-title {
    margin-top: 2px;
    font-size: 12px;
    font-weight: 800;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: rgb(255 255 255 / 0.62);
  }
  .sub-title.legendary {
    color: var(--r-legendary-light);
  }
  .sub-title.epic {
    color: var(--r-epic-light);
  }
  .odds-bar {
    display: flex;
    gap: 2px;
    height: 10px;
    border-radius: 999px;
    overflow: hidden;
    box-shadow: inset 0 0 0 1px rgb(150 165 190 / 0.2);
  }
  .odds-bar.small {
    height: 6px;
    margin-top: 8px;
  }
  .odds-seg {
    min-width: 6px;
  }
  .odds-seg.nothing,
  .dot-k.nothing {
    background: rgb(255 255 255 / 0.16);
  }
  .odds-seg.common,
  .dot-k.common {
    background: linear-gradient(90deg, var(--r-common-deep), var(--r-common));
  }
  .odds-seg.rare,
  .dot-k.rare {
    background: linear-gradient(90deg, var(--r-rare-deep), var(--r-rare));
  }
  .odds-seg.epic,
  .dot-k.epic {
    background: linear-gradient(90deg, var(--r-epic-deep), var(--r-epic));
    box-shadow: 0 0 8px var(--r-epic);
  }
  .odds-seg.legendary,
  .dot-k.legendary {
    background: linear-gradient(
      90deg,
      var(--r-legendary-deep),
      var(--r-legendary)
    );
    box-shadow: 0 0 8px var(--r-legendary);
  }
  .odds-legend {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 16px;
    font-size: 12px;
    font-weight: 700;
    color: rgb(255 255 255 / 0.78);
  }
  .odds-legend span {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .dot-k {
    display: inline-block;
    width: 10px;
    height: 10px;
    transform: rotate(45deg) scale(0.85);
  }
  .xcard-art {
    flex-shrink: 0;
    width: 44px;
    height: 44px;
    border-radius: 6px;
    box-shadow:
      0 0 0 2px var(--xc),
      0 0 12px -3px var(--xc);
  }
  .xcard.locked.common .xcard-art,
  .xcard.locked.rare .xcard-art {
    filter: saturate(0.55) brightness(0.62);
  }
  .xcard.locked.epic .xcard-art,
  .xcard.locked.legendary .xcard-art {
    filter: brightness(0.9);
  }
  .xcard-text {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 3px;
    min-width: 0;
  }
  .xcard-name {
    font-size: 13px;
    font-weight: 800;
  }
  .xcard-tags {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 6px;
  }
  .xcard-kind {
    font-size: 11px;
    font-weight: 600;
    color: var(--muted);
  }
  .xcard.locked .xcard-name {
    color: rgb(255 255 255 / 0.7);
  }
  .skins {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(156px, 1fr));
    gap: 16px;
  }
  /* A skin card: a chamfered frame in its rarity's colour. */
  .skin {
    position: relative;
    display: flex;
    flex-direction: column;
    padding: 2px;
    border: 0;
    background: var(--rc, #4a5568);
    color: #fff;
    cursor: pointer;
    text-align: left;
    clip-path: polygon(
      12px 0,
      100% 0,
      100% calc(100% - 12px),
      calc(100% - 12px) 100%,
      0 100%,
      0 12px
    );
    --rc: linear-gradient(160deg, #6b7686, #2b323d);
    transition:
      transform 0.25s var(--ease),
      filter 0.25s var(--ease);
  }
  .skin.rare {
    --rc: linear-gradient(
      160deg,
      var(--r-rare-light),
      var(--r-rare) 40%,
      var(--r-rare-deep)
    );
  }
  .skin.epic {
    --rc: linear-gradient(
      160deg,
      var(--r-epic-light),
      var(--r-epic) 40%,
      var(--r-epic-deep)
    );
  }
  .skin.legendary {
    --rc: linear-gradient(
      160deg,
      var(--r-legendary-light),
      var(--r-legendary) 40%,
      var(--r-legendary-deep)
    );
  }
  .skin-inner {
    display: flex;
    flex-direction: column;
    flex: 1;
    background: linear-gradient(180deg, #161b23, #0a0d12);
    clip-path: polygon(
      11px 0,
      100% 0,
      100% calc(100% - 11px),
      calc(100% - 11px) 100%,
      0 100%,
      0 11px
    );
  }
  .skin-wrap {
    position: relative;
    filter: drop-shadow(0 0 0 transparent);
    transition: filter 0.25s var(--ease);
  }
  .skin-wrap.epic {
    filter: drop-shadow(
      0 0 8px color-mix(in srgb, var(--r-epic) 60%, transparent)
    );
  }
  .skin-wrap.legendary {
    filter: drop-shadow(
      0 0 10px color-mix(in srgb, var(--r-legendary) 70%, transparent)
    );
    animation: legendary-glow 1.8s ease-in-out infinite;
  }
  .skin:hover {
    transform: translateY(-4px);
    filter: brightness(1.12);
  }
  .skin-art {
    display: block;
    width: 100%;
    aspect-ratio: 1;
  }
  .skin-meta {
    display: flex;
    flex-direction: column;
    gap: 5px;
    padding: 9px 11px 12px;
  }
  .skin-name {
    font-size: 13px;
    font-weight: 800;
    text-transform: uppercase;
  }
  .skin.locked .skin-name {
    color: rgb(255 255 255 / 0.7);
  }
  .skin-source {
    font-size: 11px;
    font-weight: 600;
    color: var(--muted);
  }
  .rarity-tag {
    align-self: flex-start;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 10px;
    font-weight: 800;
    letter-spacing: 0.12em;
    text-transform: uppercase;
  }
  .rarity-tag.common {
    background: color-mix(in srgb, var(--r-common) 20%, transparent);
    color: var(--r-common-light);
  }
  .rarity-tag.rare {
    background: color-mix(in srgb, var(--r-rare) 24%, transparent);
    color: var(--r-rare-light);
  }
  .rarity-tag.epic {
    background: linear-gradient(90deg, var(--r-epic-deep), var(--r-epic));
    color: #fff;
  }
  .rarity-tag.legendary {
    background: linear-gradient(
      90deg,
      var(--r-legendary-deep),
      var(--r-legendary),
      var(--r-legendary-deep)
    );
    color: #fff;
    text-shadow: 0 1px 2px rgb(0 0 0 / 0.45);
  }
  .preview-art.epic,
  .ri-skin.epic {
    border: 2px solid var(--r-epic);
    box-shadow: 0 0 12px color-mix(in srgb, var(--r-epic) 60%, transparent);
  }
  .preview-art.legendary,
  .ri-skin.legendary {
    border: 2px solid var(--r-legendary);
    box-shadow: 0 0 14px color-mix(in srgb, var(--r-legendary) 65%, transparent);
    animation: legendary-glow-b 1.8s ease-in-out infinite;
  }
  .preview-art.legendary {
    border-width: 3px;
  }
  @keyframes legendary-glow {
    50% {
      filter: drop-shadow(0 0 18px var(--r-legendary));
    }
  }
  @keyframes legendary-glow-b {
    50% {
      border-color: var(--r-legendary-light);
      box-shadow: 0 0 28px var(--r-legendary);
    }
  }
  .own-tag {
    position: absolute;
    left: 8px;
    top: 8px;
    padding: 2px 8px;
    border-radius: 999px;
    background: rgb(22 101 52 / 0.92);
    color: #bbf7d0;
    box-shadow: 0 0 0 1px rgb(74 222 128 / 0.5);
    font-size: 10px;
    font-weight: 900;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }
  .count {
    position: absolute;
    top: 8px;
    right: 8px;
    padding: 2px 7px;
    border-radius: 6px;
    background: rgb(0 0 0 / 0.65);
    font-size: 12px;
    font-weight: 800;
  }
  .test-tag {
    position: absolute;
    top: 32px;
    left: 8px;
    padding: 2px 6px;
    border-radius: 4px;
    background: var(--gold);
    color: #1d1000;
    font-size: 10px;
    font-weight: 900;
    letter-spacing: 0.08em;
  }

  /* --- Overlays: explainer, preview, host tools, toast --------------------------- */
  .overlay {
    position: absolute;
    inset: 0;
    z-index: 6;
    display: grid;
    place-items: center;
    padding: 16px;
    background: rgb(2 3 6 / 0.75);
    animation: fade 0.25s var(--ease);
  }
  .help-overlay {
    z-index: 12;
    overflow-y: auto;
  }
  .help,
  .preview {
    position: relative;
    isolation: isolate;
    --frame: var(--f-gold);
    animation: pop-in 0.35s var(--ease);
  }
  .help::before,
  .preview::before {
    content: "";
    position: absolute;
    inset: calc(-1 * ${PAD});
    z-index: -1;
    border: ${SLICE_PX} solid transparent;
    border-image: var(--frame) ${SLICE} fill / ${SLICE_PX} stretch;
  }
  .help {
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    gap: 14px;
    width: min(100%, 580px);
    max-height: 100%;
    overflow-y: auto;
    padding: 24px 26px 22px;
  }
  .help-head h2 {
    margin: 0 0 4px;
    font-size: 24px;
    font-weight: 900;
    font-style: italic;
    text-transform: uppercase;
  }
  .help-steps {
    display: flex;
    flex-direction: column;
    gap: 12px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .help-steps li {
    display: flex;
    align-items: flex-start;
    gap: 14px;
  }
  .help-steps h4 {
    margin: 2px 0 3px;
    font-size: 14px;
    font-weight: 800;
  }
  .help-steps p {
    margin: 0;
    font-size: 13px;
    line-height: 1.45;
    color: rgb(255 255 255 / 0.74);
  }
  .help-ico {
    flex-shrink: 0;
    display: grid;
    place-items: center;
    width: 40px;
    height: 44px;
    background: ${u(HEX.idle)} center / 100% 100% no-repeat;
    font-size: 13px;
    font-weight: 900;
  }
  .help-ico.xp,
  .help-ico.claim {
    background-image: ${u(HEX.current)};
    color: #1d1000;
  }
  .help-ico.claim {
    font-size: 18px;
  }
  .help-ico.rows {
    gap: 4px;
    align-content: center;
  }
  .help-ico.rows i {
    display: block;
    width: 22px;
    height: 6px;
    border-radius: 2px;
    background: #94a3b8;
  }
  .help-ico.rows i.premium {
    background: linear-gradient(90deg, #7c3aed, #c084fc);
  }
  .help-ico.tickets {
    gap: 3px;
    align-content: center;
  }
  .help-ico.tickets .ticket {
    width: 22px;
    height: 12px;
  }
  .help-ico.odds {
    background-image: ${u(HEX.passed)};
    color: var(--gold-hi);
    font-size: 16px;
  }
  .help-ok {
    align-self: flex-end;
    min-width: 150px;
  }
  .preview {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    width: min(92%, 360px);
    padding: 24px;
    text-align: center;
  }
  .preview-art {
    width: 240px;
    max-width: 100%;
    aspect-ratio: 1;
    border-radius: 6px;
    overflow: hidden;
    border: 2px solid var(--accent);
  }
  .preview-art.rare {
    box-shadow: 0 0 28px color-mix(in srgb, var(--accent) 55%, transparent);
  }
  .preview .rarity-tag {
    align-self: center;
  }
  .preview h3 {
    margin: 2px 0 0;
    font-size: 22px;
    font-weight: 900;
    font-style: italic;
    text-transform: uppercase;
  }
  .preview .ghost {
    height: 40px;
  }
  .equip-in-game {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
  }
  .equip-in-game p {
    margin: 0;
  }
  .placeholder {
    margin: 0;
    font-size: 11px;
    color: rgb(255 214 140 / 0.85);
  }
  .host {
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    z-index: 5;
    display: flex;
    flex-direction: column;
    width: min(330px, 100%);
    background: linear-gradient(180deg, #12161d, #090b0f);
    border-left: 1px solid rgb(255 181 46 / 0.45);
    box-shadow:
      -20px 0 40px rgb(0 0 0 / 0.5),
      -1px 0 18px -4px rgb(255 159 28 / 0.5);
    transform: translateX(105%);
    visibility: hidden;
    transition:
      transform 0.35s var(--ease),
      visibility 0s linear 0.35s;
  }
  .host.open {
    transform: translateX(0);
    visibility: visible;
    transition:
      transform 0.35s var(--ease),
      visibility 0s;
  }
  .host-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 14px 16px;
    border-bottom: 1px solid var(--line);
    color: var(--gold-hi);
    font-weight: 900;
    font-size: 13px;
    letter-spacing: 0.1em;
    text-transform: uppercase;
  }
  .host-head .icon-btn {
    height: 36px;
    min-width: 36px;
    width: 36px;
    padding: 0;
  }
  .host-body {
    flex: 1;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 14px 16px 20px;
  }
  .h-group {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .h-group label {
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: rgb(255 255 255 / 0.45);
  }
  .row {
    display: flex;
    gap: 6px;
  }
  .row > * {
    flex: 1;
    min-width: 0;
  }
  .host input,
  .host select {
    height: 34px;
    padding: 0 8px;
    border-radius: 4px;
    border: 1px solid var(--line);
    background: rgb(0 0 0 / 0.35);
    color: #fff;
    font: inherit;
    font-size: 13px;
  }
  .host-body button {
    height: 34px;
    padding: 0 8px;
    border-radius: 4px;
    border: 1px solid var(--line);
    background: rgb(255 255 255 / 0.06);
    color: #fff;
    font-size: 12px;
    font-weight: 700;
    cursor: pointer;
    transition: background 0.2s var(--ease);
  }
  .host-body button:hover {
    background: rgb(255 255 255 / 0.12);
  }
  .host-body button.rare {
    border-color: color-mix(in srgb, var(--r-rare) 40%, transparent);
    background: color-mix(in srgb, var(--r-rare) 16%, transparent);
  }
  .host-body button.on {
    border-color: rgb(74 222 128 / 0.5);
    background: rgb(74 222 128 / 0.12);
  }
  .host-body button.wide {
    width: 100%;
  }
  .host-body button.danger {
    border-color: rgb(248 113 113 / 0.4);
    background: rgb(220 38 38 / 0.12);
  }
  .toast {
    position: absolute;
    left: 50%;
    bottom: 22px;
    z-index: 7;
    max-width: calc(100% - 32px);
    padding: 11px 18px;
    border-radius: 999px;
    background: linear-gradient(180deg, #1a1f28, #0b0e13);
    border: 1px solid rgb(150 165 190 / 0.35);
    box-shadow: 0 10px 30px rgb(0 0 0 / 0.5);
    font-size: 14px;
    font-weight: 700;
    transform: translateX(-50%);
    animation: toast-in 0.35s var(--ease);
  }
  .toast.level {
    border-color: var(--gold);
    color: var(--gold-hi);
    box-shadow:
      0 0 26px rgb(255 159 28 / 0.45),
      0 10px 30px rgb(0 0 0 / 0.5);
  }

  /* --- Claim effects: flying caps, sparks, a ring ------------------------------ */
  .flying {
    position: fixed;
    inset: 0;
    pointer-events: none;
    z-index: 8;
  }
  .fly-cap {
    position: fixed;
    left: 0;
    top: 0;
    width: 26px;
    height: 26px;
    filter: drop-shadow(0 0 7px rgb(255 159 28 / 0.9));
    animation: fly 1.05s var(--delay) cubic-bezier(0.55, 0, 0.45, 1) both;
  }
  .fly-cap.pu {
    filter: brightness(1.7) drop-shadow(0 0 7px rgb(62 224 122 / 0.95));
  }
  .spark {
    position: fixed;
    left: 0;
    top: 0;
    width: var(--s);
    height: var(--s);
    margin: calc(var(--s) / -2) 0 0 calc(var(--s) / -2);
    border-radius: 50%;
    background: var(--c);
    box-shadow: 0 0 8px 1px var(--c);
    animation: spark 0.75s var(--d) cubic-bezier(0.1, 0.7, 0.3, 1) both;
  }
  .claim-ring {
    position: fixed;
    left: 0;
    top: 0;
    width: 120px;
    height: 120px;
    margin: -60px 0 0 -60px;
    border-radius: 50%;
    border: 2px solid var(--gold-hi);
    box-shadow:
      0 0 24px rgb(255 159 28 / 0.9),
      inset 0 0 24px rgb(255 159 28 / 0.6);
    animation: claim-ring 0.6s var(--ease) both;
  }
  @keyframes fly {
    0% {
      transform: translate(var(--x), var(--y)) scale(0);
      opacity: 0;
    }
    25% {
      transform: translate(var(--x), calc(var(--y) - 30px)) scale(1.2);
      opacity: 1;
    }
    100% {
      transform: translate(var(--tx), var(--ty)) scale(0.6);
      opacity: 0.2;
    }
  }
  @keyframes spark {
    from {
      transform: translate(var(--x), var(--y)) scale(1);
      opacity: 1;
    }
    to {
      transform: translate(
          calc(var(--x) + var(--dx)),
          calc(var(--y) + var(--dy))
        )
        scale(0.2);
      opacity: 0;
    }
  }
  @keyframes claim-ring {
    from {
      transform: translate(var(--x), var(--y)) scale(0.3);
      opacity: 1;
    }
    to {
      transform: translate(var(--x), var(--y)) scale(1.5);
      opacity: 0;
    }
  }
  @keyframes float {
    0% {
      opacity: 0;
      transform: translateY(6px);
    }
    20% {
      opacity: 1;
      transform: translateY(0);
    }
    100% {
      opacity: 0;
      transform: translateY(20px);
    }
  }
  @keyframes fade {
    from {
      opacity: 0;
    }
  }
  @keyframes panel-in {
    from {
      opacity: 0;
      transform: translateY(12px) scale(0.985);
    }
  }
  @keyframes pane-in {
    from {
      opacity: 0;
      transform: translateY(8px);
    }
  }
  @keyframes pop-in {
    from {
      opacity: 0;
      transform: scale(0.94);
    }
  }
  @keyframes toast-in {
    from {
      opacity: 0;
      transform: translate(-50%, 8px);
    }
  }

  /* --- Sizes ------------------------------------------------------------------- */
  /* Desktop: under the nav bar, as the inline pages. */
  @media (min-width: 1024px) and (min-height: 801px) {
    :host {
      place-items: start center;
    }
    .panel {
      margin-top: 83px;
      height: calc(100dvh - 83px - 28px);
    }
  }
  /* Short desktop windows: a tighter hero. */
  @media (min-width: 761px) and (max-height: 800px) {
    header {
      padding: 16px 24px 2px;
    }
    h1 {
      font-size: 34px;
    }
    .subtitle {
      font-size: 16px;
      margin-top: 6px;
    }
    .chip,
    .icon-btn,
    .ghost {
      height: 42px;
    }
    .close-btn {
      width: 42px;
      min-width: 42px;
    }
    .tabs {
      padding: 10px 24px 12px;
    }
    .tabs button {
      height: 40px;
      min-width: 130px;
      font-size: 15px;
    }
    .body {
      padding: 10px 26px 28px;
    }
    .pane {
      gap: 22px;
    }
    .level-card {
      min-height: 104px;
      padding: 16px 26px 16px 22px;
    }
  }
  @media (max-width: 1260px) and (min-width: 761px) {
    .chip {
      padding: 0 12px 0 8px;
      gap: 7px;
    }
    .help-label {
      display: none;
    }
    .help-btn {
      width: 46px;
      padding: 0;
    }
    .crate-card {
      grid-template-columns: minmax(0, 0.9fr) minmax(0, 1fr);
    }
    .crate-info h3 {
      font-size: 22px;
    }
  }
  /* Keep the door's glowing hub clear of the balance pills on mid widths. */
  @media (max-width: 1360px) and (min-width: 761px) {
    .panel {
      --door-x: 40%;
      --door-size: clamp(270px, 27vw, 380px);
    }
  }
  /* Narrower next-reward cards: the icon over the words. */
  @media (max-width: 1360px) and (min-width: 1101px) {
    .next-item {
      flex-direction: column;
      align-items: flex-start;
      gap: 4px;
      padding: 10px 14px;
    }
    .next-icon {
      width: 40px;
      height: 30px;
    }
    .next-icon .ri-caps {
      width: 30px;
      height: 30px;
    }
    .next-name {
      font-size: 15px;
    }
  }
  @media (max-width: 1100px) and (min-width: 761px) {
    .summary {
      grid-template-columns: 1fr;
    }
    .crates {
      grid-template-columns: 1fr;
    }
    .crate-card {
      grid-template-columns: minmax(0, 300px) minmax(0, 1fr);
    }
  }
  @media (max-width: 760px) {
    .panel {
      width: 100vw;
      height: 100dvh;
      border: 0;
      border-radius: 0;
      box-shadow: none;
      --door-size: 230px;
    }
    .vb-door {
      left: auto;
      right: -70px;
      transform: translate(0, -28%);
      opacity: 0.55;
    }
    .vb-door-glow {
      left: auto;
      right: -200px;
      transform: translate(0, -40%);
    }
    header {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      grid-template-areas:
        "title actions"
        "wallet wallet";
      align-items: start;
      gap: 12px 8px;
      padding: 14px 14px 4px;
    }
    header .title {
      grid-area: title;
    }
    .hud {
      display: contents;
    }
    .head-actions {
      grid-area: actions;
      gap: 6px;
    }
    .wallet {
      grid-area: wallet;
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 5px;
    }
    h1 {
      font-size: 28px;
    }
    .subtitle {
      font-size: 13px;
      margin-top: 5px;
      gap: 2px 7px;
    }
    .chip {
      min-width: 0;
      height: 40px;
      gap: 5px;
      padding: 0 6px 0 6px;
      font-size: 13px;
    }
    .chip-text {
      min-width: 0;
    }
    .chip-label {
      font-size: 7.5px;
      letter-spacing: 0.02em;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .chip img {
      width: 19px;
      height: 19px;
    }
    .chip .ticket {
      width: 20px;
      height: 13px;
    }
    .icon-btn,
    .ghost {
      height: 38px;
      min-width: 38px;
      padding: 0 10px;
      font-size: 12px;
    }
    .close-btn,
    .help-btn {
      width: 38px;
      padding: 0;
    }
    .help-label,
    .host-label {
      display: none;
    }
    .tabs {
      gap: 8px;
      padding: 10px 14px 10px;
    }
    .tabs {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
    .tabs button {
      min-width: 0;
      height: 40px;
      padding: 0 8px;
      font-size: 13.5px;
      gap: 6px;
    }
    .tabs .badge {
      min-width: 18px;
      height: 18px;
      line-height: 18px;
      padding: 0 4px;
    }
    .tabs button .ic {
      width: 17px;
      height: 17px;
    }
    .body {
      padding: 10px 14px 24px;
    }
    .pane {
      gap: 22px;
    }
    .summary {
      grid-template-columns: 1fr;
      gap: 22px;
    }
    .level-card {
      gap: 16px;
      padding: 16px 16px 16px 14px;
      min-height: 0;
    }
    .level-badge {
      width: 64px;
      height: 72px;
    }
    .level-badge svg {
      inset: -10px;
      width: calc(100% + 20px);
      height: calc(100% + 20px);
    }
    .level-badge span {
      font-size: 30px;
    }
    .level-text {
      font-size: 22px;
    }
    .xp-text {
      font-size: 13px;
    }
    .progress-foot {
      font-size: 12px;
      padding-right: 30px;
    }
    .slashes {
      right: 14px;
      bottom: 10px;
      font-size: 16px;
    }
    .next-card {
      padding: 14px 14px 16px;
    }
    .next-grid {
      gap: 12px;
    }
    .next-item {
      flex-direction: column;
      align-items: flex-start;
      gap: 6px;
      padding: 10px 12px;
    }
    .next-icon {
      width: 36px;
      height: 32px;
    }
    .next-icon .ri-caps {
      width: 30px;
      height: 30px;
    }
    .next-track {
      font-size: 10px;
      letter-spacing: 0.05em;
      white-space: nowrap;
    }
    .next-name {
      font-size: 14px;
    }
    .next-lock {
      display: none;
    }
    .track-card {
      padding: 14px 12px 12px;
    }
    .track-head .card-title {
      font-size: 15px;
    }
    .track-nav {
      gap: 5px;
    }
    .track-nav .icon-btn {
      width: 34px;
      min-width: 34px;
      height: 34px;
    }
    .track-nav .ghost {
      height: 34px;
      padding: 0 12px;
    }
    .track {
      gap: 2px;
    }
    .track-labels {
      width: 24px;
    }
    .lbl {
      justify-content: center;
      gap: 6px;
      font-size: 9.5px;
      line-height: 1.15;
      letter-spacing: 0.08em;
      text-align: center;
      writing-mode: vertical-rl;
      transform: rotate(180deg);
    }
    .lbl .ticket,
    .lbl .ic.lock {
      display: none;
    }
    .track-row {
      padding: 4px 14px 14px;
    }
    .track-line {
      left: calc(14px + 46px);
      right: calc(14px + 46px);
    }
    .node {
      width: 92px;
      flex: 0 0 92px;
    }
    .tile {
      width: 84px;
    }
    .tile-label {
      font-size: 11px;
    }
    .crates {
      grid-template-columns: 1fr;
      gap: 22px;
    }
    .crate-card {
      grid-template-columns: 1fr;
      padding: 6px 16px 18px;
    }
    .crate-stage,
    .crates.big .crate-stage {
      height: 210px;
    }
    .crate-art {
      width: 62%;
    }
    .pedestal {
      width: 86%;
    }
    .crate-info {
      text-align: center;
    }
    .crate-info h3 {
      font-size: 22px;
    }
    .crate-tickets {
      justify-content: center;
    }
    .offer-group {
      padding: 16px 14px;
    }
    .skins {
      grid-template-columns: repeat(auto-fill, minmax(130px, 1fr));
      gap: 12px;
    }
    .milestones {
      grid-template-columns: repeat(auto-fill, minmax(136px, 1fr));
    }
    .extras {
      grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
    }
    .schedule-list {
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 8px;
    }
    .sched {
      column-gap: 6px;
      padding: 8px;
    }
    .sched .ticket {
      width: 20px;
      height: 13px;
    }
    .help {
      padding: 18px 16px 16px;
    }
    .help-ok {
      align-self: stretch;
    }
  }

  /* Low effects: the same look, standing still. */
  :host([fx-low]) .backdrop {
    backdrop-filter: none;
    -webkit-backdrop-filter: none;
  }
  :host([fx-low]) .vault-bg *,
  :host([fx-low]) .sweep::after,
  :host([fx-low]) .xp-fill::after,
  :host([fx-low]) .tile.ready::after,
  :host([fx-low]) .crate-art,
  :host([fx-low]) .crate-beam,
  :host([fx-low]) .pedestal .pd-ring,
  :host([fx-low]) .level-badge .hb-glow,
  :host([fx-low]) .skin-wrap.legendary,
  :host([fx-low]) .preview-art.legendary,
  :host([fx-low]) .ri-skin.legendary {
    animation: none !important;
  }
  :host([fx-low]) .tile.ready::after {
    opacity: 1;
  }
  :host([fx-low]) .vb-dust {
    display: none;
  }
  /* Hidden tab: every loop stands still. */
  :host([bg-paused]) *,
  :host([bg-paused]) *::before,
  :host([bg-paused]) *::after {
    animation-play-state: paused !important;
  }
  @media (prefers-reduced-motion: reduce) {
    *,
    *::before,
    *::after {
      animation-duration: 0.01s !important;
      animation-iteration-count: 1 !important;
      transition-duration: 0.01s !important;
    }
    .vault-bg *,
    .sweep::after,
    .xp-fill::after {
      animation: none !important;
    }
    .vb-dust {
      display: none;
    }
  }
`;
