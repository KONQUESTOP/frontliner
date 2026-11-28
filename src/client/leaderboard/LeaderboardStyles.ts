// Styles for the leaderboard podium and ranked rows. The leaderboard
// components render into light DOM (Tailwind), so the few effects Tailwind
// can't express (animated metal gradients, shine sweeps) live in one global
// stylesheet, added to <head> the first time a board renders.

const STYLE_ID = "lb-rework-styles";

const CSS = /* css */ `
.lbp-podium {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  align-items: end;
  gap: 0.75rem;
  padding: 1.75rem 1rem 0.25rem;
  max-width: 46rem;
  margin: 0 auto;
  overflow-x: clip;
}
@media (max-width: 480px) {
  .lbp-podium { gap: 0.4rem; padding: 1.5rem 0.5rem 0.25rem; }
}
.lbp-slot { display: flex; flex-direction: column; align-items: stretch; min-width: 0; }
.lbp-slot[data-place="1"] { order: 2; position: relative; }
.lbp-slot[data-place="1"]::before {
  content: ""; position: absolute; left: 50%; top: 45%; width: 160%; aspect-ratio: 1;
  transform: translate(-50%, -50%);
  background: radial-gradient(circle, rgba(255, 200, 70, 0.22), rgba(255, 170, 30, 0.08) 40%, transparent 68%);
  pointer-events: none; z-index: 0;
  animation: lbp-halo 3s ease-in-out infinite;
}
.lbp-slot[data-place="1"] > * { position: relative; z-index: 1; }
.lbp-slot[data-place="1"] .lbp-card { padding-top: 1.15rem; padding-bottom: 1rem; }
.lbp-slot[data-place="1"] .lbp-stat { font-size: 1.7rem; }
@media (max-width: 480px) { .lbp-slot[data-place="1"] .lbp-stat { font-size: 1.25rem; } }
.lbp-slot[data-place="2"] { order: 1; }
.lbp-slot[data-place="3"] { order: 3; }

.lbp-card {
  position: relative;
  isolation: isolate;
  overflow: hidden;
  border-radius: 14px;
  padding: 0.9rem 0.75rem 0.8rem;
  text-align: center;
  min-width: 0;
  border: 2px solid transparent;
  transition: transform 160ms ease;
}
.lbp-card[data-clickable="true"] { cursor: pointer; }
.lbp-card[data-clickable="true"]:hover { transform: translateY(-2px); }
@media (max-width: 480px) {
  .lbp-card { padding: 0.7rem 0.4rem 0.6rem; border-radius: 12px; }
}

.lbp-medal {
  width: 2.25rem; height: 2.25rem; margin: 0 auto 0.45rem;
  border-radius: 9999px;
  display: flex; align-items: center; justify-content: center;
  font-weight: 900; font-size: 1rem; font-family: ui-monospace, monospace;
}
.lbp-name {
  font-weight: 800; font-size: 0.95rem; line-height: 1.2;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.lbp-sub {
  font-size: 0.7rem; line-height: 1.2; margin-top: 0.15rem;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.lbp-stat { font-weight: 900; font-size: 1.35rem; line-height: 1.1; margin-top: 0.5rem; font-variant-numeric: tabular-nums; }
.lbp-stat-label { font-size: 0.6rem; font-weight: 800; letter-spacing: 0.12em; text-transform: uppercase; }
.lbp-meta { font-size: 0.68rem; margin-top: 0.45rem; font-variant-numeric: tabular-nums; white-space: nowrap; }
.lbp-meta-bar { height: 4px; border-radius: 9999px; margin-top: 0.35rem; overflow: hidden; }
.lbp-meta-bar > span { display: block; height: 100%; border-radius: inherit; }
@media (max-width: 480px) {
  .lbp-name { font-size: 0.8rem; }
  .lbp-stat { font-size: 1.05rem; }
  .lbp-medal { width: 1.9rem; height: 1.9rem; font-size: 0.85rem; }
  .lbp-meta { font-size: 0.6rem; white-space: normal; line-height: 1.25; }
  .lbp-stat-label { font-size: 0.52rem; letter-spacing: 0.06em; }
}

.lbp-base {
  margin-top: 0.4rem;
  border-radius: 8px 8px 3px 3px;
  display: flex; align-items: center; justify-content: center;
  font-weight: 900; font-family: ui-monospace, monospace; font-size: 1.4rem;
}
.lbp-slot[data-place="1"] .lbp-base { height: 3.25rem; }
.lbp-slot[data-place="2"] .lbp-base { height: 2.25rem; font-size: 1.1rem; }
.lbp-slot[data-place="3"] .lbp-base { height: 1.6rem; font-size: 0.95rem; }

/* 1st: glowing gold. Dark core, animated gold rim, breathing glow, shine. */
.lbp-gold {
  color: #fff7df;
  background:
    radial-gradient(120% 80% at 50% 0%, rgba(255, 205, 80, 0.28), transparent 60%) padding-box,
    linear-gradient(180deg, #2a1f08, #140f05) padding-box,
    linear-gradient(115deg, #7a5a12, #ffe58a, #b8860b, #fff6c4, #9a7214, #ffd54a, #7a5a12) border-box;
  background-size: 100% 100%, 100% 100%, 300% 300%;
  border-width: 2.5px;
  animation: lbp-rim 5s linear infinite, lbp-glow 3s ease-in-out infinite;
  box-shadow: 0 0 26px rgba(255, 196, 60, 0.45), 0 0 70px rgba(255, 170, 30, 0.18);
}
.lbp-gold::after {
  content: ""; position: absolute; inset: -40% auto -40% -60%; width: 45%;
  background: linear-gradient(90deg, transparent, rgba(255, 246, 200, 0.35), transparent);
  transform: skewX(-20deg);
  animation: lbp-shine 4.5s ease-in-out infinite;
  pointer-events: none; z-index: 1;
}
.lbp-gold .lbp-medal {
  color: #3b2a00;
  background: radial-gradient(circle at 35% 30%, #fff6c4, #ffd54a 45%, #b8860b);
  box-shadow: 0 0 14px rgba(255, 210, 80, 0.7), inset 0 -2px 3px rgba(120, 80, 0, 0.5);
}
.lbp-gold .lbp-stat, .lbp-gold-text {
  background: linear-gradient(90deg, #ffe58a, #fff8d6, #ffc83d, #ffe58a);
  background-size: 200% 100%;
  -webkit-background-clip: text; background-clip: text; color: transparent;
  animation: lbp-text 4s linear infinite;
  filter: drop-shadow(0 0 6px rgba(255, 200, 60, 0.45));
}
.lbp-gold .lbp-sub, .lbp-gold .lbp-meta { color: rgba(255, 236, 180, 0.7); }
.lbp-gold .lbp-stat-label { color: rgba(255, 220, 130, 0.8); }
.lbp-gold .lbp-meta-bar { background: rgba(255, 220, 130, 0.15); }
.lbp-gold .lbp-meta-bar > span { background: linear-gradient(90deg, #b8860b, #ffe58a); }
.lbp-slot[data-place="1"] .lbp-base {
  color: #3b2a00;
  background:
    linear-gradient(100deg, transparent 30%, rgba(255, 250, 220, 0.55) 45%, transparent 60%),
    linear-gradient(180deg, #fff0a8, #e0b33a 45%, #b8860b 75%, #8a6510);
  background-size: 300% 100%, 100% 100%;
  animation: lbp-base-shine 4.5s ease-in-out infinite;
  box-shadow: 0 0 24px rgba(255, 196, 60, 0.4), inset 0 1px 0 rgba(255, 250, 220, 0.8);
  text-shadow: 0 1px 0 rgba(255, 240, 190, 0.6);
}
.lbp-crown {
  display: block; width: 2.4rem; height: 1.6rem; margin: 0 auto -0.2rem;
  color: #ffd54a;
  filter: drop-shadow(0 0 8px rgba(255, 200, 60, 0.75));
  animation: lbp-float 3s ease-in-out infinite;
}
@media (max-width: 480px) { .lbp-crown { width: 1.9rem; height: 1.3rem; } }

/* 2nd: brushed silver. Fine horizontal grain over a cool metal gradient. */
.lbp-silver, .lbp-slot[data-place="2"] .lbp-base {
  color: #1d232b;
  background:
    repeating-linear-gradient(0deg, rgba(255, 255, 255, 0.07) 0 1px, rgba(0, 0, 0, 0.035) 1px 2px, transparent 2px 4px),
    linear-gradient(160deg, #f4f7fa 0%, #b7c0ca 30%, #e3e8ee 52%, #8e99a6 78%, #c9d0d8 100%);
}
.lbp-silver {
  border-color: rgba(255, 255, 255, 0.55);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35), inset 0 1px 0 rgba(255, 255, 255, 0.8), inset 0 -1px 0 rgba(0, 0, 0, 0.25);
}
.lbp-silver::after {
  content: ""; position: absolute; inset: 0;
  background: linear-gradient(105deg, transparent 35%, rgba(255, 255, 255, 0.45) 50%, transparent 65%);
  background-size: 250% 100%;
  animation: lbp-sheen 7s ease-in-out infinite;
  pointer-events: none; z-index: 1;
}
.lbp-silver .lbp-medal {
  color: #26303a;
  background: radial-gradient(circle at 35% 30%, #ffffff, #c4ccd5 50%, #7b8694);
  box-shadow: inset 0 -2px 3px rgba(0, 0, 0, 0.3), 0 1px 2px rgba(0, 0, 0, 0.3);
}
.lbp-silver .lbp-sub, .lbp-silver .lbp-meta { color: rgba(29, 35, 43, 0.72); }
.lbp-silver .lbp-stat-label { color: rgba(29, 35, 43, 0.6); }
.lbp-silver .lbp-meta-bar { background: rgba(29, 35, 43, 0.15); }
.lbp-silver .lbp-meta-bar > span { background: linear-gradient(90deg, #4b5663, #1d232b); }

/* 3rd: bronze. Warm copper metal with a softer sheen. */
.lbp-bronze, .lbp-slot[data-place="3"] .lbp-base {
  color: #2b1406;
  background:
    repeating-linear-gradient(0deg, rgba(255, 220, 190, 0.06) 0 1px, rgba(0, 0, 0, 0.04) 1px 2px, transparent 2px 4px),
    linear-gradient(160deg, #f1c49a 0%, #c27a45 32%, #e5a877 52%, #8f4f25 80%, #b9733f 100%);
}
.lbp-bronze {
  border-color: rgba(255, 210, 170, 0.45);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35), inset 0 1px 0 rgba(255, 225, 195, 0.7), inset 0 -1px 0 rgba(0, 0, 0, 0.3);
}
.lbp-bronze::after {
  content: ""; position: absolute; inset: 0;
  background: linear-gradient(105deg, transparent 38%, rgba(255, 228, 200, 0.35) 50%, transparent 62%);
  background-size: 250% 100%;
  animation: lbp-sheen 8s ease-in-out infinite 1.5s;
  pointer-events: none; z-index: 1;
}
.lbp-bronze .lbp-medal {
  color: #3a1c08;
  background: radial-gradient(circle at 35% 30%, #ffe0c2, #d08a52 50%, #7a3f18);
  box-shadow: inset 0 -2px 3px rgba(0, 0, 0, 0.3), 0 1px 2px rgba(0, 0, 0, 0.3);
}
.lbp-bronze .lbp-sub, .lbp-bronze .lbp-meta { color: rgba(43, 20, 6, 0.75); }
.lbp-bronze .lbp-stat-label { color: rgba(43, 20, 6, 0.62); }
.lbp-bronze .lbp-meta-bar { background: rgba(43, 20, 6, 0.18); }
.lbp-bronze .lbp-meta-bar > span { background: linear-gradient(90deg, #6b3412, #2b1406); }

.lbp-card > * { position: relative; z-index: 2; }

/* Ranked rows below the podium. */
.lbr-rank {
  min-width: 2.25rem; height: 2.25rem; padding: 0 0.35rem;
  display: inline-flex; align-items: center; justify-content: center;
  border-radius: 9px; font-weight: 800; font-family: ui-monospace, monospace;
  font-size: 0.9rem; color: rgba(255, 255, 255, 0.6);
  background: rgba(255, 255, 255, 0.05); border: 1px solid rgba(255, 255, 255, 0.07);
}
.lbr-bar { width: 4.5rem; height: 4px; border-radius: 9999px; background: rgba(255, 255, 255, 0.1); overflow: hidden; }
.lbr-bar > span { display: block; height: 100%; border-radius: inherit; }
@media (max-width: 480px) { .lbr-bar { width: 3rem; } }

.lb-pill {
  display: inline-flex; align-items: center; gap: 0.4rem;
  padding: 0.2rem 0.65rem; border-radius: 9999px;
  font-size: 0.65rem; font-weight: 800; letter-spacing: 0.08em; text-transform: uppercase;
  color: #fde68a; background: rgba(245, 158, 11, 0.12); border: 1px dashed rgba(245, 158, 11, 0.55);
}

@keyframes lbp-rim { from { background-position: 0 0, 0 0, 0% 50%; } to { background-position: 0 0, 0 0, 300% 50%; } }
@keyframes lbp-glow {
  0%, 100% { box-shadow: 0 0 22px rgba(255, 196, 60, 0.4), 0 0 60px rgba(255, 170, 30, 0.14); }
  50% { box-shadow: 0 0 36px rgba(255, 214, 90, 0.7), 0 0 100px rgba(255, 170, 30, 0.28); }
}
@keyframes lbp-halo {
  0%, 100% { opacity: 0.75; }
  50% { opacity: 1; }
}
@keyframes lbp-shine { 0%, 55% { left: -60%; } 85%, 100% { left: 130%; } }
@keyframes lbp-text { from { background-position: 0% 0; } to { background-position: 200% 0; } }
@keyframes lbp-base-shine { 0%, 50% { background-position: 150% 0, 0 0; } 100% { background-position: -50% 0, 0 0; } }
@keyframes lbp-float { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-3px); } }
@keyframes lbp-sheen { 0%, 60% { background-position: 150% 0; } 100% { background-position: -50% 0; } }

@media (prefers-reduced-motion: reduce) {
  .lbp-gold, .lbp-gold::after, .lbp-silver::after, .lbp-bronze::after,
  .lbp-gold .lbp-stat, .lbp-gold-text, .lbp-crown,
  .lbp-slot[data-place="1"]::before, .lbp-slot[data-place="1"] .lbp-base { animation: none !important; }
  .lbp-gold::after { display: none; }
  .lbp-card { transition: none; }
}
`;

/** Adds the leaderboard stylesheet to the document once. */
export function ensureLeaderboardStyles(): void {
  if (typeof document === "undefined") return;
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = CSS;
  document.head.appendChild(style);
}
