// Builds an upload site's zip: a tiny page (portalWrapper.ts) that fills the
// site's game frame with an iframe of the live game, with index.html at the
// zip root, as these sites want for an HTML game.
//
//   npx tsx scripts/frontliner/buildPortalZip.ts                  # itch.io / Newgrounds
//   npx tsx scripts/frontliner/buildPortalZip.ts --origin http://localhost:9000
//   npx tsx scripts/frontliner/buildPortalZip.ts --site gamemonetize --gamemonetize-id <hash>
//
// itch.io / Newgrounds: writes dist-portal/index.html and frontliner-web.zip.
// GameMonetize: writes dist-portal-gamemonetize/index.html and
// frontliner-gamemonetize.zip; the page also loads GameMonetize's ad SDK
// with the game id from their dashboard. All of these are gitignored.
//
// The game itself stays on its own origin, so updates need no new upload.
// That origin must let the site frame it: frameAncestors.ts lists itch.io's
// and Newgrounds' upload hosts; GameMonetize's partner sites are unknown, so
// the Worker opens framing for ?ref=gamemonetize (edge/src/embedFraming.ts).
//
// The iframe loads <origin>/?ref=itch (or ?ref=newgrounds when the page is
// served from a Newgrounds host, or ?ref=gamemonetize): the client
// (src/client/OpenWebFrame.ts) reads it to know it is on an upload site, not
// CrazyGames.
//
// Node built-ins only; the zip comes from the system `zip` command.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  gameUrl,
  isGameMonetizeId,
  type WrapperSite,
  wrapperHtml,
} from "./portalWrapper";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

function fail(msg: string): never {
  console.error(`buildPortalZip: ${msg}`);
  process.exit(1);
}

let origin = "https://playfrontliner.com";
let site: WrapperSite = "itch";
let gameMonetizeId: string | undefined;
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--origin" && args[i + 1] !== undefined) {
    origin = args[++i];
  } else if (args[i] === "--site" && args[i + 1] !== undefined) {
    const value = args[++i];
    if (value !== "itch" && value !== "gamemonetize") {
      fail(`--site must be itch or gamemonetize: ${value}`);
    }
    site = value;
  } else if (args[i] === "--gamemonetize-id" && args[i + 1] !== undefined) {
    gameMonetizeId = args[++i];
  } else {
    fail(`unknown argument ${args[i]}`);
  }
}
if (site === "gamemonetize") {
  if (gameMonetizeId === undefined) {
    fail(
      "--site gamemonetize needs --gamemonetize-id <hash from the dashboard>",
    );
  }
  if (!isGameMonetizeId(gameMonetizeId)) {
    fail(`--gamemonetize-id is not a GameMonetize game id: ${gameMonetizeId}`);
  }
} else if (gameMonetizeId !== undefined) {
  fail("--gamemonetize-id needs --site gamemonetize");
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

const OUT_DIR = path.join(
  ROOT,
  site === "gamemonetize" ? "dist-portal-gamemonetize" : "dist-portal",
);
const ZIP = path.join(
  ROOT,
  site === "gamemonetize"
    ? "frontliner-gamemonetize.zip"
    : "frontliner-web.zip",
);
const html = wrapperHtml({ site, origin, gameMonetizeId });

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

const gameLine =
  site === "gamemonetize"
    ? `${gameUrl(origin, "gamemonetize")} (GameMonetize game id ${gameMonetizeId})`
    : `${gameUrl(origin, "itch")} (or ?ref=newgrounds on Newgrounds)`;
console.log(`buildPortalZip: ready (${site})
  game       ${gameLine}
  page       ${path.relative(ROOT, path.join(OUT_DIR, "index.html"))}
  zip        ${path.relative(ROOT, ZIP)} (${fs.statSync(ZIP).size} bytes)`);
