// Render Frontliner sound definitions to .m4a.
//
//   node scripts/frontliner/sfx/run.mjs                 # render every sound
//   node scripts/frontliner/sfx/run.mjs --only atom-hit,sam-launch
//   node scripts/frontliner/sfx/run.mjs --list
//   node scripts/frontliner/sfx/run.mjs --out /some/dir --wav-dir /some/wavs --verify
//
// A sound definition is a module in ./sounds/*.mjs whose default export is
// one definition or an array of them:
//
//   export default {
//     name: "atom-hit",               // unique id (also the PRNG seed)
//     out: "effects/atom-hit.m4a",    // path under --out (default resources/sounds)
//     target: -16,                    // loudness target (LUFS), UI ~ -22
//     mode: "integrated",             // or "momentary" for very short hits
//     ceiling: -2,                    // pre-encode true-peak ceiling dBTP (AAC overshoots ~1 dB)
//     bitrate: 160000,                // AAC bits/s (default 128k mono, 160k stereo)
//     render: ({ sr, r, name }) => sound,  // Float32Array or [L, R]
//   };
//
// Pipeline per sound: render -> DC block -> edge fades -> loudness normalize
// with true-peak limiting -> 24-bit WAV (temp) -> AAC .m4a via afconvert.

import { readdirSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as dsp from "./dsp.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../..");
const args = process.argv.slice(2);
const opt = (k, d) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : d;
};
const only = opt("--only")
  ?.split(",")
  .map((s) => s.trim());
const outDir = resolve(opt("--out", join(repo, "resources/sounds")));
const keepWav = opt("--wav-dir");
const wavDir = keepWav
  ? resolve(keepWav)
  : mkdtempSync(join(tmpdir(), "frontliner-sfx-"));
const verify = args.includes("--verify");

const soundsDir = join(here, "sounds");
const defs = [];
if (existsSync(soundsDir)) {
  for (const f of readdirSync(soundsDir)
    .filter((f) => f.endsWith(".mjs"))
    .sort()) {
    const mod = await import(pathToFileURL(join(soundsDir, f)).href);
    const d = mod.default;
    for (const def of Array.isArray(d) ? d : [d])
      defs.push({ file: f, ...def });
  }
}
const names = new Set();
for (const d of defs) {
  if (names.has(d.name)) throw new Error(`duplicate sound name ${d.name}`);
  names.add(d.name);
}

if (args.includes("--list")) {
  for (const d of defs)
    console.log(`${d.name.padEnd(28)} -> ${d.out}  (${d.file})`);
  process.exit(0);
}

const todo = defs.filter((d) => !only || only.includes(d.name));
if (!todo.length)
  console.log(
    "no sound definitions to render (add modules to scripts/frontliner/sfx/sounds/)",
  );

const t0 = performance.now();
for (const d of todo) {
  const t = performance.now();
  const sr = dsp.SR;
  let s = d.render({ sr, r: dsp.rng(d.seed ?? d.name), name: d.name, dsp });
  let c = dsp.chans(s).map((ch) => dsp.dcBlock(ch.slice(), 12, sr));
  dsp.fade(c, 0.001, 0.015, sr);
  const { sound, report } = dsp.normalize(c, {
    target: d.target ?? -16,
    ceilingDb: d.ceiling ?? -2, // AAC adds up to ~1 dB of overshoot
    mode: d.mode ?? "integrated",
    sr,
  });
  const wav = join(wavDir, `${d.name}.wav`);
  dsp.writeWav(wav, sound, { sr, bits: 24 });
  const m4a = join(outDir, d.out);
  dsp.encode(wav, m4a, {
    bitrate: d.bitrate ?? (sound.length > 1 ? 160000 : 128000),
  });
  const ms = (performance.now() - t).toFixed(0);
  dsp.describe(d.name, sound, { sr });
  if (verify) {
    const back = dsp.decode(m4a, join(wavDir, `${d.name}.decoded.wav`));
    dsp.describe(`  decoded`, back.sound, { sr: back.sr });
  }
  console.log(`  -> ${m4a} (${ms} ms)`);
  void report;
}
if (!keepWav) rmSync(wavDir, { recursive: true, force: true });
console.log(
  `rendered ${todo.length} sound(s) in ${((performance.now() - t0) / 1000).toFixed(1)} s`,
);
