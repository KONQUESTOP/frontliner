// Builds the itch.io / Newgrounds upload: a tiny page that fills the site's
// game frame with an iframe of the live game, zipped with index.html at the
// root, as both sites want for an HTML game.
//
//   npx tsx scripts/frontliner/buildPortalZip.ts
//   npx tsx scripts/frontliner/buildPortalZip.ts --origin http://localhost:9000
//
// Writes dist-portal/index.html and frontliner-web.zip (repo root), both
// gitignored. The game itself stays on its own origin, so updates need no new
// upload; that origin's CSP frame-ancestors (frameAncestors.ts) must list the
// site's upload hosts, or the frame stays blank.
//
// The iframe loads <origin>/?ref=itch, or ?ref=newgrounds when the page is
// served from a Newgrounds host: the client (src/client/OpenWebFrame.ts) reads
// it to know it is on an upload site, not CrazyGames.
//
// Node built-ins only; the zip comes from the system `zip` command.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const OUT_DIR = path.join(ROOT, "dist-portal");
const ZIP = path.join(ROOT, "frontliner-web.zip");

function fail(msg: string): never {
  console.error(`buildPortalZip: ${msg}`);
  process.exit(1);
}

let origin = "https://playfrontliner.com";
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--origin" && args[i + 1] !== undefined) {
    origin = args[++i];
  } else {
    fail(`unknown argument ${args[i]}`);
  }
}
let parsed: URL;
try {
  parsed = new URL(origin);
} catch {
  fail(`--origin is not a URL: ${origin}`);
}
if (parsed.pathname !== "/" || parsed.search !== "" || parsed.hash !== "") {
  fail(`--origin must be a bare origin: ${origin}`);
}
origin = parsed.origin;

const gameUrl = (ref: string) => `${origin}/?ref=${ref}`;

const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta
      name="viewport"
      content="width=device-width, initial-scale=1, viewport-fit=cover"
    />
    <title>Frontliner</title>
    <style>
      html,
      body {
        margin: 0;
        width: 100%;
        height: 100%;
        overflow: hidden;
        background: #000;
      }
      #loading {
        position: fixed;
        inset: 0;
        display: flex;
        align-items: center;
        justify-content: center;
        color: #9ca3af;
        font: 14px system-ui, -apple-system, "Segoe UI", sans-serif;
      }
      #game {
        position: fixed;
        inset: 0;
        width: 100%;
        height: 100%;
        border: 0;
        display: block;
        background: transparent;
      }
    </style>
  </head>
  <body>
    <div id="loading">Loading Frontliner...</div>
    <iframe
      id="game"
      title="Frontliner"
      src="${gameUrl("itch")}"
      allow="fullscreen; autoplay; clipboard-write"
      allowfullscreen
      scrolling="no"
    ></iframe>
    <script>
      // Same upload on Newgrounds: tell the game where it is.
      if (
        /(^|\\.)(newgrounds\\.com|ngfiles\\.com|ungrounded\\.net)$/.test(
          location.hostname,
        )
      ) {
        document.getElementById("game").src = ${JSON.stringify(gameUrl("newgrounds"))};
      }
    </script>
  </body>
</html>
`;

fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, "index.html"), html);

fs.rmSync(ZIP, { force: true });
try {
  // -j: no folder in the archive, so index.html sits at its root.
  // -X: no extra file attributes (macOS metadata).
  execFileSync("zip", [
    "-j",
    "-X",
    "-q",
    ZIP,
    path.join(OUT_DIR, "index.html"),
  ]);
} catch (error) {
  fail(`zip failed (is the zip command installed?): ${String(error)}`);
}

const listing = execFileSync("unzip", ["-l", ZIP], { encoding: "utf8" });
if (!/\sindex\.html\n/.test(listing)) fail("index.html is not at the zip root");

console.log(`buildPortalZip: ready
  game       ${gameUrl("itch")} (or ?ref=newgrounds on Newgrounds)
  page       ${path.relative(ROOT, path.join(OUT_DIR, "index.html"))}
  zip        ${path.relative(ROOT, ZIP)} (${fs.statSync(ZIP).size} bytes)`);
