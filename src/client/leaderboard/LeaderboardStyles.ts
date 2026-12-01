// Styles for the leaderboard's top-three strip and ranked rows. The
// leaderboard components render into light DOM (Tailwind); the strip's grid
// placement lives in one global stylesheet, added to <head> the first time a
// board renders. It follows the page design system (styles/pages/pages.css).

const STYLE_ID = "lb-rework-styles";

const CSS = /* css */ `
/* Top three: three rounded glass cards (1st, 2nd, 3rd left to right), each
   with a struck metal medal and a soft glow in its medal's colour. */
.lbp-podium {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  margin: 18px 28px 6px;
  padding: 0;
}
.lbp-slot { display: flex; min-width: 0; --medal: #facc15; --m-hi: #fff4b8; --m-lo: #a86b05; }
.lbp-slot[data-place="2"] { --medal: #cbd5e1; --m-hi: #ffffff; --m-lo: #6b7686; }
.lbp-slot[data-place="3"] { --medal: #e0965a; --m-hi: #ffd2a8; --m-lo: #7a3d14; }
.lbp-card {
  position: relative;
  flex: 1;
  min-width: 0;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  column-gap: 14px;
  align-items: center;
  padding: 14px 18px;
  text-align: start;
  color: var(--pg-text, #e7edf5);
  border-radius: 16px;
  border: 1px solid color-mix(in srgb, var(--medal) 38%, transparent);
  background:
    radial-gradient(90% 120% at 0% 0%, color-mix(in srgb, var(--medal) 16%, transparent), transparent 60%),
    rgb(14 28 50 / 0.5);
  box-shadow:
    0 0 26px -10px color-mix(in srgb, var(--medal) 70%, transparent),
    inset 0 1px 0 rgb(255 255 255 / 0.07);
  transition: background-color 120ms, box-shadow 120ms;
}
.lbp-card[data-clickable="true"] { cursor: pointer; }
.lbp-card[data-clickable="true"]:hover {
  box-shadow:
    0 0 32px -8px color-mix(in srgb, var(--medal) 85%, transparent),
    inset 0 1px 0 rgb(255 255 255 / 0.1);
}
.lbp-card[data-clickable="true"]:focus-visible { outline: 2px solid var(--medal); outline-offset: 2px; }
/* The medal: a struck metal disc with a raised rim and an engraved number. */
.lbp-medal {
  grid-column: 1; grid-row: 1 / span 3;
  position: relative;
  display: grid; place-items: center;
  width: 46px; height: 46px;
  border-radius: 50%;
  font-weight: 900; font-size: 20px; line-height: 1;
  font-variant-numeric: tabular-nums;
  color: color-mix(in srgb, var(--m-lo) 85%, #000);
  text-shadow: 0 1px 0 color-mix(in srgb, var(--m-hi) 70%, transparent);
  background:
    radial-gradient(circle at 34% 28%, var(--m-hi) 0, transparent 42%),
    conic-gradient(from 210deg, var(--m-lo), var(--medal), var(--m-hi), var(--medal), var(--m-lo), var(--medal), var(--m-lo));
  box-shadow:
    inset 0 0 0 3px color-mix(in srgb, var(--m-hi) 55%, var(--medal)),
    inset 0 0 0 5px color-mix(in srgb, var(--m-lo) 70%, transparent),
    inset 0 -6px 10px color-mix(in srgb, var(--m-lo) 60%, transparent),
    0 0 0 1px rgb(0 0 0 / 0.35),
    0 4px 10px rgb(0 0 0 / 0.45),
    0 0 18px -2px color-mix(in srgb, var(--medal) 70%, transparent);
}
.lbp-name {
  grid-column: 2; grid-row: 1;
  font-weight: 700; font-size: 15px; line-height: 19px; color: #fff;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.lbp-sub {
  grid-column: 2; grid-row: 2;
  font-size: 12px; line-height: 16px; color: var(--pg-dim, rgb(231 237 245 / 0.58));
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.lbp-meta {
  grid-column: 2; grid-row: 3;
  font-size: 11px; line-height: 16px; color: var(--pg-faint, rgb(231 237 245 / 0.38));
  font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.lbp-stat {
  grid-column: 3; grid-row: 1 / span 2; align-self: end;
  font-weight: 800; font-size: 22px; line-height: 24px; text-align: end;
  font-variant-numeric: tabular-nums; color: #fff;
  text-shadow: 0 0 14px color-mix(in srgb, var(--medal) 45%, transparent);
}
.lbp-stat-label {
  grid-column: 3; grid-row: 3; text-align: end;
  font-size: 10px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase;
  color: color-mix(in srgb, var(--medal) 70%, #fff);
}
.lbp-meta-bar {
  grid-column: 2 / span 2; grid-row: 4; height: 3px; margin-top: 10px;
  border-radius: 999px; background: rgb(255 255 255 / 0.08); overflow: hidden;
}
.lbp-meta-bar > span {
  display: block; height: 100%; border-radius: 999px;
  background: linear-gradient(90deg, color-mix(in srgb, var(--medal) 60%, transparent), var(--medal));
}
.lbp-base, .lbp-crown { display: none; }
.lbp-gold-text { color: #facc15; }
@media (max-width: 639px) {
  .lbp-podium { grid-template-columns: 1fr; gap: 8px; margin: 12px 16px 4px; }
  .lbp-card { padding: 10px 12px; column-gap: 12px; }
  .lbp-medal { width: 36px; height: 36px; font-size: 16px; }
  .lbp-stat { font-size: 18px; }
  .lbp-meta-bar { display: none; }
}

/* Rank numbers in the rows: plain tabular figures. */
.lbr-rank {
  min-width: 2rem; display: inline-flex; align-items: center; justify-content: center;
  font-weight: 600; font-family: ui-monospace, "SF Mono", Menlo, monospace;
  font-size: 13px; color: rgb(255 255 255 / 0.55); font-variant-numeric: tabular-nums;
}
.lbr-bar { width: 4.5rem; height: 3px; border-radius: 999px; background: rgb(255 255 255 / 0.1); overflow: hidden; }
.lbr-bar > span { display: block; height: 100%; border-radius: 999px; }
@media (max-width: 480px) { .lbr-bar { width: 3rem; } }

.lb-pill {
  display: inline-flex; align-items: center; gap: 0.4rem;
  height: 22px; padding: 0 10px; border-radius: 999px;
  font-size: 11px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase;
  color: #fde68a; border: 1px dashed rgba(245, 158, 11, 0.55);
}

/* The ranking table: one rounded glass panel inset like the podium cards,
   not a full-bleed band. Separate borders so the corner cells can round. */
leaderboard-player-list table {
  border-collapse: separate;
  border-spacing: 0;
  width: calc(100% - 56px);
  margin: 6px 28px 20px;
}
leaderboard-player-list thead tr { background: transparent !important; }
leaderboard-player-list thead th {
  background: rgb(10 22 40 / 0.9);
  -webkit-backdrop-filter: blur(10px);
  backdrop-filter: blur(10px);
  border-top: 1px solid rgb(251 191 36 / 0.22);
  border-bottom: 1px solid rgb(255 255 255 / 0.1);
}
leaderboard-player-list tbody tr { background: transparent !important; }
leaderboard-player-list tbody td {
  background: rgb(14 28 50 / 0.38);
  border-bottom: 1px solid rgb(255 255 255 / 0.06);
  transition: background-color 100ms;
}
leaderboard-player-list tbody tr:hover > td { background: rgb(30 44 70 / 0.5); }
leaderboard-player-list tbody tr.pg-you > td {
  background: color-mix(in srgb, var(--pg-accent) 14%, rgb(14 28 50 / 0.5));
}
leaderboard-player-list tr > :first-child { border-left: 1px solid rgb(251 191 36 / 0.22); }
leaderboard-player-list tr > :last-child { border-right: 1px solid rgb(251 191 36 / 0.22); }
leaderboard-player-list thead th:first-child { border-top-left-radius: 16px; }
leaderboard-player-list thead th:last-child { border-top-right-radius: 16px; }
leaderboard-player-list tfoot tr:last-child > td,
leaderboard-player-list table:not(:has(tfoot)) tbody tr:last-child > td {
  border-bottom: 1px solid rgb(251 191 36 / 0.22);
}
leaderboard-player-list tfoot tr:last-child > td:first-child,
leaderboard-player-list table:not(:has(tfoot)) tbody tr:last-child > td:first-child {
  border-bottom-left-radius: 16px;
}
leaderboard-player-list tfoot tr:last-child > td:last-child,
leaderboard-player-list table:not(:has(tfoot)) tbody tr:last-child > td:last-child {
  border-bottom-right-radius: 16px;
}
/* The pinned "your ranking" row: its own glass, rounded at the panel's foot. */
leaderboard-player-list tfoot tr { background: transparent !important; }
leaderboard-player-list tfoot td {
  background: rgb(26 30 40 / 0.94);
  -webkit-backdrop-filter: blur(10px);
  backdrop-filter: blur(10px);
}
leaderboard-player-list tfoot tr.pg-pinned > td:first-child {
  box-shadow: inset 3px 0 0 var(--pg-accent);
}
@media (max-width: 639px) {
  leaderboard-player-list table { width: calc(100% - 24px); margin: 4px 12px 16px; }
}

@media (prefers-reduced-motion: reduce) {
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
