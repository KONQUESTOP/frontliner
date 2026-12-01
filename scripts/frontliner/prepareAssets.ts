// Builds the static site the Cloudflare Worker serves from its assets binding
// (docs/Frontliner-Cloudflare.md §9, WP7): static-edge/ next to the repo root,
// which edge/wrangler.toml's [assets] directory points at.
//
//   npx tsx scripts/frontliner/prepareAssets.ts               # build + prepare
//   npx tsx scripts/frontliner/prepareAssets.ts --skip-build  # reuse static/
//
// Steps:
//  1. `vite build` with FRONTLINER_API=1 (the client talks to /papi on its own
//     origin) into static/.
//  2. Copy static/ to static-edge/, leaving out the maps Workers can't serve
//     (world10000's map.bin is 50 MB; the per-file limit is 25 MiB) and their
//     asset-manifest entries.
//  3. Render index.html once, with the same EJS template and code the Node
//     server uses per request (RenderHtml.ts), so the Worker never runs EJS
//     and every page load is a plain asset hit that costs no Worker request.
//  4. Write static-edge/_headers: a Content-Security-Policy, the usual
//     security headers, and long caching for the content-hashed files.
//  5. Fail when any file is over 25 MiB or there are 19,000 files or more
//     (Workers Free allows 20,000 assets per version).
//
// Environment (all optional; defaults come from edge/wrangler.toml [vars]):
//   GAME_ENV            prod (default), staging or dev
//   DOMAIN              bare host, e.g. frontliner.konquest.workers.dev
//   PUBLIC_ORIGIN       https://<DOMAIN>
//   TURNSTILE_SITE_KEY  the public Turnstile site key (never the secret)
//   GOOGLE_CLIENT_ID    non-empty adds Google avatars to the CSP
//   GIT_COMMIT          defaults to `git rev-parse HEAD`
//   PREPARE_ASSETS_OUT  output folder instead of static-edge/
// Nothing secret is read or written here: the page only carries public values.

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { frameAncestorsDirective } from "./frameAncestors";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const STATIC = path.join(ROOT, "static");
// PREPARE_ASSETS_OUT writes elsewhere (e.g. to inspect _headers without
// replacing the static-edge/ a running `wrangler dev` serves).
const OUT = process.env.PREPARE_ASSETS_OUT
  ? path.resolve(process.env.PREPARE_ASSETS_OUT)
  : path.join(ROOT, "static-edge");
const WRANGLER_TOML = path.join(ROOT, "edge/wrangler.toml");

const MiB = 1024 * 1024;
/** Cloudflare's hard per-asset limit. */
const MAX_FILE_BYTES = 25 * MiB;
/** Workers Free: 20,000 files per version; keep headroom. */
const MAX_FILES = 19_000;

/**
 * Asset-manifest keys (paths under resources/) left out of the site. World
 * 10000 is the only map over the per-file limit; chunking it would need a
 * loader change (§8 "Big maps"), so v1 drops it (§10.6).
 */
const DROPPED_PREFIXES = ["maps/world10000/"];

/** Built files that must not be published as-is. */
const SKIP_FILES = new Set([
  // The EJS template; step 3 writes the rendered page in its place.
  "index.html",
]);

/** Inline <script> types the browser does not execute (no CSP hash needed). */
const DATA_SCRIPT_TYPES = new Set(["application/ld+json", "application/json"]);

// --- helpers ---------------------------------------------------------------

function fail(msg: string): never {
  console.error(`prepareAssets: ${msg}`);
  process.exit(1);
}

/** The [vars] table of edge/wrangler.toml, string values only. */
function wranglerVars(): Record<string, string> {
  const text = fs.readFileSync(WRANGLER_TOML, "utf8");
  const start = text.search(/^\[vars\]\s*$/m);
  if (start < 0) return {};
  const rest = text.slice(start).split("\n").slice(1);
  const out: Record<string, string> = {};
  for (const line of rest) {
    if (/^\s*\[/.test(line)) break;
    const m = /^\s*([A-Z0-9_]+)\s*=\s*"((?:[^"\\]|\\.)*)"/.exec(line);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

function walk(dir: string, rel = ""): string[] {
  const files: string[] = [];
  for (const e of fs.readdirSync(path.join(dir, rel), {
    withFileTypes: true,
  })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) files.push(...walk(dir, r));
    else if (e.isFile()) files.push(r);
  }
  return files;
}

function fmt(bytes: number): string {
  return bytes >= MiB
    ? `${(bytes / MiB).toFixed(1)} MiB`
    : `${(bytes / 1024).toFixed(1)} KiB`;
}

// --- 0. configuration --------------------------------------------------------

const args = new Set(process.argv.slice(2));
for (const a of args) {
  if (a !== "--skip-build") fail(`unknown argument ${a}`);
}

const vars = wranglerVars();
const env = (k: string, fallback = ""): string => {
  const v = process.env[k];
  return v !== undefined && v !== "" ? v : (vars[k] ?? fallback);
};

const gameEnv = env("GAME_ENV", "prod");
const domain = env("DOMAIN");
if (!domain || /ACCOUNT/.test(domain)) {
  fail(
    `DOMAIN is "${domain}". Set it in edge/wrangler.toml [vars] (or the DOMAIN env var) to your workers.dev host, e.g. frontliner.<acct>.workers.dev.`,
  );
}
// The configured origin, unless it names another host than DOMAIN (e.g. the
// wrangler.toml placeholder while DOMAIN comes from the environment).
const tomlOrigin = (vars.PUBLIC_ORIGIN ?? "").replace(/\/+$/, "");
const envOrigin = process.env.PUBLIC_ORIGIN ?? "";
const publicOrigin = (
  envOrigin !== ""
    ? envOrigin
    : tomlOrigin !== "" && new URL(tomlOrigin).hostname === domain
      ? tomlOrigin
      : `https://${domain}`
).replace(/\/+$/, "");
const httpsOnly = publicOrigin.startsWith("https://");
let turnstileSiteKey = env("TURNSTILE_SITE_KEY");
if (!turnstileSiteKey) {
  // Cloudflare's documented always-pass test key: fine for a local build,
  // useless in production (deploy.yml refuses to build without the real one).
  turnstileSiteKey = "1x00000000000000000000AA";
  console.warn(
    "prepareAssets: WARNING TURNSTILE_SITE_KEY is empty; using Cloudflare's public test key. Do not deploy this build.",
  );
}
const googleEnabled = env("GOOGLE_CLIENT_ID") !== "";
const gitCommit =
  process.env.GIT_COMMIT ??
  execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: ROOT,
    encoding: "utf8",
  }).trim();

// --- 1. vite build -----------------------------------------------------------

if (!args.has("--skip-build")) {
  console.log("prepareAssets: vite build (FRONTLINER_API=1)…");
  const r = spawnSync("npx", ["vite", "build"], {
    cwd: ROOT,
    stdio: "inherit",
    env: {
      ...process.env,
      FRONTLINER_API: "1",
      GAME_ENV: gameEnv,
      DOMAIN: domain,
      TURNSTILE_SITE_KEY: turnstileSiteKey,
      GIT_COMMIT: gitCommit,
      CDN_BASE: "",
    },
  });
  if (r.status !== 0) fail(`vite build failed (exit ${r.status})`);
}
if (!fs.existsSync(path.join(STATIC, "index.html"))) {
  fail("static/index.html is missing: run without --skip-build");
}

// --- 2. copy static/ -> static-edge/, minus dropped assets -------------------

const manifestPath = path.join(STATIC, "asset-manifest.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Record<
  string,
  string
>;
const droppedFiles = new Set<string>();
for (const [key, url] of Object.entries(manifest)) {
  if (DROPPED_PREFIXES.some((p) => key.startsWith(p))) {
    droppedFiles.add(url.replace(/^\/+/, ""));
    delete manifest[key];
  }
}
// The pruned manifest goes back into static/ as well: RenderHtml reads it
// from there and embeds it in the page, and the Node server's map reader
// then falls back to resources/ for the dropped maps.
fs.writeFileSync(manifestPath, JSON.stringify(manifest));

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
let copied = 0;
let dropped = 0;
for (const rel of walk(STATIC)) {
  if (SKIP_FILES.has(rel)) continue;
  // By path too, so a --skip-build rerun (whose manifest is already pruned)
  // still leaves them out: hashed copies live under _assets/<key>.
  const key = rel.replace(/^_assets\//, "");
  if (
    droppedFiles.has(rel) ||
    DROPPED_PREFIXES.some((p) => key.startsWith(p))
  ) {
    dropped++;
    continue;
  }
  // Never publish dotfiles (.DS_Store and friends).
  if (rel.split("/").some((s) => s.startsWith("."))) continue;
  const to = path.join(OUT, rel);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(path.join(STATIC, rel), to);
  copied++;
}
console.log(
  `prepareAssets: copied ${copied} files, dropped ${dropped} (${DROPPED_PREFIXES.join(", ")})`,
);

// --- 3. prerender index.html -------------------------------------------------

// ServerEnv reads process.env when its module loads, so set it first and
// import RenderHtml afterwards.
Object.assign(process.env, {
  GAME_ENV: gameEnv,
  DOMAIN: domain,
  TURNSTILE_SITE_KEY: turnstileSiteKey,
  GIT_COMMIT: gitCommit,
  NUM_WORKERS: "1",
  INSTANCE_LETTER: "a",
  CDN_BASE: "",
});
delete process.env.STRIPE_PUBLISHABLE_KEY;
delete process.env.FARO_COLLECTOR_URL;
delete process.env.PUBLIC_HOST;
delete process.env.SITE_HOST;
const { renderHtmlContent } = await import("../../src/server/RenderHtml");
const html = await renderHtmlContent(path.join(STATIC, "index.html"));
if (html.includes("<%")) fail("rendered index.html still contains EJS tags");
if (!html.includes("window.BOOTSTRAP_CONFIG")) {
  fail("rendered index.html has no BOOTSTRAP_CONFIG");
}
fs.writeFileSync(path.join(OUT, "index.html"), html);

// --- 4. _headers (CSP + security headers + caching) --------------------------

const scriptHashes: string[] = [];
for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
  const attrs = m[1];
  if (/\bsrc\s*=/i.test(attrs)) continue;
  const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attrs)?.[1]?.toLowerCase();
  if (type && DATA_SCRIPT_TYPES.has(type)) continue;
  const digest = createHash("sha256").update(m[2], "utf8").digest("base64");
  scriptHashes.push(`'sha256-${digest}'`);
}

const TURNSTILE = "https://challenges.cloudflare.com";
// CrazyGames frames the game. Its SDK script comes from one host (script-src
// stays exact: the hash-pinned scripts plus that file's host, never all of
// crazygames.com, whose subdomains also serve other developers' uploads). The
// SDK's API calls, avatars and overlay frames use other CrazyGames hosts.
// frame-ancestors (frameAncestors.ts) lists every site that embeds the game.
const CRAZYGAMES_SDK = "https://sdk.crazygames.com";
const CRAZYGAMES = "https://*.crazygames.com";
const wsOrigin = [publicOrigin, ...(vars.EXTRA_ORIGINS ?? "").split(",")]
  .map((o) => o.trim())
  .filter((o) => o !== "")
  .map((o) => o.replace(/\/+$/, "").replace(/^http/, "ws"))
  .join(" ");
const csp = [
  "default-src 'self'",
  // Bundles come from this origin; the inline bootstrap scripts are pinned by
  // hash. No 'unsafe-inline', no 'unsafe-eval'.
  `script-src 'self' ${[...new Set(scriptHashes)].join(" ")} ${TURNSTILE} ${CRAZYGAMES_SDK}`,
  // Lit/Tailwind set inline styles.
  "style-src 'self' 'unsafe-inline'",
  // Discord avatars (and Google's, once Google sign-in is configured).
  `img-src 'self' data: blob: https://cdn.discordapp.com ${CRAZYGAMES}${googleEnabled ? " https://lh3.googleusercontent.com" : ""}`,
  "font-src 'self' data:",
  "media-src 'self' data: blob:",
  // The game socket (/w0) and /papi are same-origin.
  `connect-src 'self' ${wsOrigin} ${TURNSTILE} ${CRAZYGAMES}`,
  // The game engine runs in a Blob worker (Vite ?worker&inline).
  "worker-src 'self' blob:",
  `child-src 'self' blob: ${TURNSTILE} ${CRAZYGAMES}`,
  // Turnstile's widget.
  `frame-src ${TURNSTILE} ${CRAZYGAMES}`,
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  // OAuth starts with a same-origin GET that redirects to the provider.
  "form-action 'self' https://discord.com https://accounts.google.com",
  frameAncestorsDirective(),
  ...(httpsOnly ? ["upgrade-insecure-requests"] : []),
].join("; ");

const securityHeaders = [
  `Content-Security-Policy: ${csp}`,
  "X-Content-Type-Options: nosniff",
  "Referrer-Policy: strict-origin-when-cross-origin",
  // No X-Frame-Options: it cannot allow other sites; frame-ancestors above
  // limits framing to this site and the portals in frameAncestors.ts.
  "Cross-Origin-Opener-Policy: same-origin-allow-popups",
  "Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
  ...(httpsOnly ? ["Strict-Transport-Security: max-age=31536000"] : []),
];
const IMMUTABLE = "Cache-Control: public, max-age=31536000, immutable";
const headersFile = [
  "# Generated by scripts/frontliner/prepareAssets.ts. Applies to static",
  "# assets only; the Worker's own routes (/papi, /w0, /lobbies) set theirs.",
  "/*",
  ...securityHeaders.map((h) => `  ${h}`),
  "",
  "/assets/*",
  `  ${IMMUTABLE}`,
  "",
  "/_assets/*",
  `  ${IMMUTABLE}`,
  "",
].join("\n");
for (const line of headersFile.split("\n")) {
  // Cloudflare's _headers line limit.
  if (line.length > 2000) fail(`_headers line is ${line.length} chars (>2000)`);
}
fs.writeFileSync(path.join(OUT, "_headers"), headersFile);

// --- 5. limits ------------------------------------------------------------------

const files = walk(OUT).filter((f) => f !== "_headers");
let total = 0;
const sizes: { rel: string; bytes: number }[] = [];
for (const rel of files) {
  const bytes = fs.statSync(path.join(OUT, rel)).size;
  total += bytes;
  sizes.push({ rel, bytes });
}
sizes.sort((a, b) => b.bytes - a.bytes);
const tooBig = sizes.filter((s) => s.bytes > MAX_FILE_BYTES);

console.log(`prepareAssets: static-edge/ ready
  commit       ${gitCommit}
  GAME_ENV     ${gameEnv}
  origin       ${publicOrigin}
  files        ${files.length} (limit < ${MAX_FILES})
  total size   ${fmt(total)}
  index.html   ${fmt(Buffer.byteLength(html))}, ${scriptHashes.length} inline scripts hashed into the CSP
  largest      ${sizes
    .slice(0, 5)
    .map((s) => `${s.rel} (${fmt(s.bytes)})`)
    .join("\n               ")}`);

if (tooBig.length > 0) {
  fail(
    `files over 25 MiB (Cloudflare refuses them):\n${tooBig
      .map((s) => `  ${s.rel} ${fmt(s.bytes)}`)
      .join("\n")}`,
  );
}
if (files.length >= MAX_FILES) {
  fail(`${files.length} files; must stay under ${MAX_FILES}`);
}
