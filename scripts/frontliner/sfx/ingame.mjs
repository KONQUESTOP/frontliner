// Frontliner in-game (battle) music: an original ~10:03 seamless loop of
// cinematic, mid-tempo melodic electronic ("tactical synthwave" with
// hybrid-orchestral touches), written to sit UNDER the game's sound effects.
//
// Everything is synthesized here (dsp.mjs + the instruments below): PolyBLEP
// saw/square voices, detuned-saw pads and string ensembles, a mellow brass-ish
// lead with delayed vibrato, FM electric piano and bell, warm saw bass, soft
// synthetic drums, toms and taiko, and a synthetic convolution reverb. No
// samples, no recorded audio, no borrowed melodies: chords, themes and every
// pattern are written in this file. Some instrument code is adapted from
// music.mjs (the lobby track), which is left untouched.
//
//   export PATH=$HOME/.local/node/bin:$PATH
//   node scripts/frontliner/sfx/ingame.mjs              # render + encode + report
//   node scripts/frontliner/sfx/ingame.mjs --dry        # render + report, no .m4a
//   node scripts/frontliner/sfx/ingame.mjs --out x.m4a --wav x.wav
//
// Music facts: D minor (with F-major "IV-V-vi" lifts and a Bb-lydian calm
// section), 105 BPM, 264 bars of 4/4 (bar = 100800 samples exactly,
// loop = 26,611,200 samples = 10:03.43). Half-time drum feel.
//
// Mixing for a game with SFX on top (explosions, sirens, cannons, clicks):
//   - master high-pass at 45 Hz (24 dB/oct), soft round kick that eases in,
//     modest sub, gentle low-mid dips (380/750 Hz) under detonation bodies,
//     the nuke alarm and the bomb whistle
//   - wide gentle dip around 1.4 kHz, lead kept low (A3-F5), lowpassed and in
//     short phrases, pads/strings filtered; no sustained loud 0.6-2.5 kHz tones
//   - no drops, risers, crashes, impacts or snare rolls; only soft swells
//   - sections levelled to within ~2 LU, integrated -20 LUFS, TP <= -2 dBTP
//   - moderate stereo width (side scaled 0.8) so centred SFX stay clear
//
// Loop: the ending strips back to exactly the opening texture (pads + muted
// pulse arp), every tail rendered past the loop end is folded back into the
// start, all automation is periodic, and the master chain runs on the loop
// padded circularly on both sides, so the last sample flows into the first.

import { statSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as d from "./dsp.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../..");
const args = process.argv.slice(2);
const opt = (k, def) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : def;
};
const OUT = resolve(
  opt("--out", join(repo, "resources/sounds/music/frontliner-battle.m4a")),
);
const WAV = resolve(opt("--wav", join(tmpdir(), "frontliner-battle.wav")));
const DRY = args.includes("--dry");
const TARGET = Number(opt("--target", -20));
const CEIL = Number(opt("--ceiling", -3)); // pre-encode; AAC overshoots ~1 dB

const SR = d.SR;
const TAU = Math.PI * 2;
const BPM = 105;
const BAR = Math.round((SR * 240) / BPM); // 100800
const BEAT = BAR / 4; // 25200
const S16 = BAR / 16; // 6300
const NBARS = 264;
const LOOP = NBARS * BAR;
const TAIL = 8 * SR;
const N = LOOP + TAIL;
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
const T0 = performance.now();
const lap = (what) =>
  console.log(
    `  [${((performance.now() - T0) / 1000).toFixed(1).padStart(6)} s] ${what}`,
  );

// ---------------------------------------------------------------- form

const SECTIONS = [
  { key: "O", name: "Opening", start: 0, len: 16 },
  { key: "A", name: "Theme A", start: 16, len: 32 },
  { key: "B", name: "Groove B", start: 48, len: 32 },
  { key: "C", name: "Tension C", start: 80, len: 32 },
  { key: "D", name: "Heroic D", start: 112, len: 40 },
  { key: "E", name: "Calm E", start: 152, len: 32 },
  { key: "A2", name: "Theme A'", start: 184, len: 32 },
  { key: "F", name: "Finale", start: 216, len: 32 },
  { key: "R", name: "Return", start: 248, len: 16 },
];
const wrapBar = (b) => ((b % NBARS) + NBARS) % NBARS;
function secOf(b) {
  b = wrapBar(b);
  for (const s of SECTIONS)
    if (b >= s.start && b < s.start + s.len) return { ...s, k: b - s.start };
  throw new Error("bar " + b);
}

// ---------------------------------------------------------------- harmony

const CH = {
  Dm: { bass: 38, v: [57, 60, 62, 65] }, // A C D F      (Dm7)
  Bb: { bass: 34, v: [58, 62, 65, 69] }, // Bb D F A     (Bbmaj7)
  F: { bass: 41, v: [55, 57, 60, 65] }, //  G A C F      (F add9)
  C: { bass: 36, v: [55, 60, 62, 67] }, //  G C D G      (Csus2)
  Gm: { bass: 43, v: [58, 62, 65, 67] }, // Bb D F G     (Gm7)
  A: { bass: 33, v: [57, 61, 64, 69] }, //  A C# E A     (A major, V of Dm)
  BbL: { bass: 34, v: [58, 62, 64, 69] }, // Bb D E A    (Bbmaj7#11, lydian)
  FA: { bass: 45, v: [57, 60, 65, 69] }, // A C F A      (F/A)
  Csus: { bass: 36, v: [55, 60, 65, 67] }, // G C F G    (Csus4)
};
const PROG = {
  O: ["Dm", "Bb", "F", "C"], // i - VI - III - VII
  A: ["Dm", "Bb", "F", "C"],
  B1: ["Gm", "Bb", "Dm", "C"], // iv - VI - i - VII
  B2: ["Bb", "C", "Dm", "Dm"], // IV - V - vi (in F)
  C: ["Dm", "Gm", "Bb", "A"], // i - iv - VI - V
  D: ["Bb", "C", "Dm", "Dm", "Bb", "C", "F", "A"],
  E: ["BbL", "FA", "Gm", "Csus", "BbL", "FA", "Gm", "C"],
};
function chordAt(b) {
  const s = secOf(b);
  b = wrapBar(b);
  switch (s.key) {
    case "B":
      return (s.k < 16 ? PROG.B1 : PROG.B2)[b % 4];
    case "C":
      return PROG.C[b % 4];
    case "D":
    case "F":
      return PROG.D[s.k % 8];
    case "E":
      return PROG.E[s.k % 8];
    default:
      return PROG.O[b % 4];
  }
}

// ---------------------------------------------------------------- themes
// [16th step, midi, length in 16ths]

// Motif (Theme A): rising D-F-A call over Dm Bb F C, answered higher.
const MOTIF = [
  [
    [0, 62, 3],
    [3, 65, 3],
    [6, 69, 6],
  ],
  [
    [0, 70, 3],
    [3, 69, 3],
    [6, 65, 6],
  ],
  [
    [0, 69, 3],
    [3, 72, 3],
    [6, 74, 4],
    [10, 72, 2],
    [12, 69, 4],
  ],
  [
    [0, 67, 6],
    [8, 64, 4],
  ],
  null,
  [
    [0, 70, 3],
    [3, 74, 3],
    [6, 72, 6],
  ],
  [
    [0, 72, 3],
    [3, 69, 3],
    [6, 65, 4],
    [10, 67, 2],
    [12, 69, 4],
  ],
  [
    [0, 67, 4],
    [4, 64, 4],
    [8, 62, 8],
  ],
];
MOTIF[4] = MOTIF[0];

// Variation (Theme A'): the call displaced onto the off-beats, new answer.
const MOTIF2 = [
  [
    [2, 62, 2],
    [4, 65, 2],
    [6, 69, 4],
    [10, 74, 6],
  ],
  [
    [0, 72, 2],
    [2, 70, 2],
    [4, 69, 4],
    [10, 65, 2],
    [12, 67, 4],
  ],
  [
    [2, 69, 2],
    [4, 72, 4],
    [8, 74, 4],
    [12, 72, 4],
  ],
  [
    [0, 67, 4],
    [4, 72, 4],
    [8, 67, 8],
  ],
  [
    [2, 62, 2],
    [4, 65, 2],
    [6, 69, 4],
    [10, 72, 2],
    [12, 74, 4],
  ],
  MOTIF[5],
  MOTIF[6],
  [
    [0, 64, 4],
    [4, 67, 4],
    [8, 62, 8],
  ],
];

// Main heroic theme (Heroic D, Finale) over Bb C Dm Dm Bb C F A.
const THEME = [
  [
    [0, 62, 2],
    [2, 65, 2],
    [4, 70, 8],
    [12, 69, 2],
    [14, 70, 2],
  ],
  [
    [0, 72, 6],
    [6, 70, 2],
    [8, 69, 4],
    [12, 67, 4],
  ],
  [
    [0, 69, 10],
    [10, 65, 2],
    [12, 67, 2],
    [14, 69, 2],
  ],
  [
    [0, 74, 8],
    [8, 72, 4],
    [12, 69, 4],
  ],
  [
    [0, 70, 4],
    [4, 69, 2],
    [6, 70, 2],
    [8, 74, 6],
    [14, 72, 2],
  ],
  [
    [0, 72, 4],
    [4, 76, 4],
    [8, 74, 8],
  ],
  [
    [0, 77, 6],
    [6, 76, 2],
    [8, 74, 4],
    [12, 72, 4],
  ],
  [
    [0, 73, 8],
    [8, 69, 4],
    [12, 64, 4],
  ],
];

// Tension C: low, minor, a question rather than a threat (Dm Gm Bb A).
const TENSE = [
  [
    [0, 62, 6],
    [6, 65, 2],
    [8, 64, 8],
  ],
  [
    [0, 62, 4],
    [4, 67, 4],
    [8, 65, 8],
  ],
  [
    [0, 65, 4],
    [4, 70, 4],
    [8, 69, 6],
    [14, 67, 2],
  ],
  [
    [0, 69, 8],
    [8, 64, 4],
    [12, 61, 4],
  ],
];

// Groove B: a short plucked call over Bb C, tag on the 4th bar.
const RIFF = [
  [
    [0, 65, 2],
    [3, 69, 2],
    [6, 70, 3],
    [10, 69, 2],
    [12, 65, 2],
  ],
  [
    [0, 67, 2],
    [3, 72, 2],
    [6, 69, 3],
    [10, 67, 4],
  ],
  null,
  [
    [8, 62, 2],
    [10, 65, 2],
    [12, 69, 4],
  ],
];

// Calm E: bell line over Bbmaj7#11 F/A Gm7 Csus4 (the E is the lydian #11).
const CALM = [
  [
    [0, 69, 4],
    [4, 74, 4],
    [8, 76, 6],
  ],
  [
    [0, 72, 4],
    [4, 69, 4],
    [8, 65, 8],
  ],
  [
    [0, 70, 4],
    [4, 74, 4],
    [8, 72, 4],
    [12, 70, 4],
  ],
  [
    [0, 67, 6],
    [6, 65, 2],
    [8, 67, 8],
  ],
];

/** Which melody (if any) the lead plays in bar b: [notes, instrument]. */
function leadAt(b) {
  const s = secOf(b);
  switch (s.key) {
    case "A":
      return s.k >= 8 && s.k < 16
        ? [MOTIF[s.k - 8], "brass"]
        : s.k >= 24
          ? [MOTIF[s.k - 24], "brass"]
          : null;
    case "B":
      return s.k >= 16 ? [RIFF[s.k % 4], "pluck"] : null;
    case "C":
      return s.k >= 16 && s.k % 8 < 4 ? [TENSE[s.k % 4], "brass"] : null;
    case "D":
      return (s.k >= 8 && s.k < 16) || (s.k >= 24 && s.k < 32)
        ? [THEME[s.k % 8], "brass"]
        : null;
    case "A2":
      return s.k >= 8 && s.k < 16
        ? [MOTIF2[s.k - 8], "brass"]
        : s.k >= 24
          ? [MOTIF2[s.k - 24], "brass"]
          : null;
    case "F":
      return s.k >= 8 && s.k < 16
        ? [THEME[s.k % 8], "brass"]
        : s.k >= 24
          ? [THEME[s.k % 8], "brass"]
          : null;
    default:
      return null;
  }
}

// ---------------------------------------------------------------- helpers

const stereoBus = () => [new Float32Array(N), new Float32Array(N)];
function put(bus, src, pos, g = 1, p = 0) {
  const st = Array.isArray(src);
  const a = ((Math.max(-1, Math.min(1, p)) + 1) * Math.PI) / 4;
  const gl = g * Math.cos(a) * Math.SQRT2,
    gr = g * Math.sin(a) * Math.SQRT2;
  const L = st ? src[0] : src,
    R = st ? src[1] : src;
  const [BL, BR] = bus;
  const m = Math.min(L.length, N - pos);
  for (let i = Math.max(0, -pos); i < m; i++) {
    BL[pos + i] += L[i] * gl;
    BR[pos + i] += R[i] * gr;
  }
}
/** Automation from [[bar, value, shape?], ...] to a per-sample array (N). */
const auto = (pts) =>
  d.curve(
    pts.map(([b, v, s]) => [(b * BAR) / SR, v, s]),
    N,
  );
/** Per-bar stepwise value with short (1/4 bar) linear glides. */
function perBar(fn) {
  const out = new Float32Array(N);
  const G = BEAT;
  for (let b = 0; b < N / BAR + 1; b++) {
    const v0 = fn(wrapBar(b - 1)),
      v1 = fn(wrapBar(b));
    const s = b * BAR;
    for (let i = 0; i < BAR && s + i < N; i++)
      out[s + i] = i < G ? v0 + ((v1 - v0) * i) / G : v1;
  }
  return out;
}
const filtBus = (bus, type, f, o = {}) =>
  bus.map((c) => d.filter(c, type, f, { step: 32, ...o }));
function scaleBus(bus, g) {
  const G = typeof g === "number" ? null : g;
  for (const c of bus) for (let i = 0; i < c.length; i++) c[i] *= G ? G[i] : g;
  return bus;
}
function addBus(dst, src, g = 1) {
  for (let c = 0; c < 2; c++) {
    const D = dst[c],
      S = src[c];
    for (let i = 0; i < N; i++) D[i] += S[i] * g;
  }
}
function busRmsDb(bus, a = 0, b = LOOP) {
  let e = 0;
  for (const c of bus) for (let i = a; i < b; i += 4) e += c[i] * c[i];
  return d.ampToDb(Math.sqrt(e / ((b - a) / 2)));
}
const blep = (t, dt) => {
  if (t < dt) {
    const u = t / dt;
    return u + u - u * u - 1;
  }
  if (t > 1 - dt) {
    const u = (t - 1) / dt;
    return u * u + u + u + 1;
  }
  return 0;
};
function sawAdd(out, f, n, phase, amp) {
  const dt = f / SR;
  let t = phase;
  for (let i = 0; i < n; i++) {
    out[i] += (2 * t - 1 - blep(t, dt)) * amp;
    t += dt;
    if (t >= 1) t -= 1;
  }
}
function sqAdd(out, f, n, phase, amp) {
  const dt = f / SR;
  let t = phase;
  for (let i = 0; i < n; i++) {
    out[i] +=
      ((t < 0.5 ? 1 : -1) + blep(t, dt) - blep((t + 0.5) % 1, dt)) * amp;
    t += dt;
    if (t >= 1) t -= 1;
  }
}
function gateEnv(len, att, rel, n) {
  const e = new Float32Array(n);
  const A = Math.max(1, Math.round(att * SR)),
    R = Math.max(1, Math.round(rel * SR));
  for (let i = 0; i < n; i++) {
    let g = i < A ? Math.sin((i / A) * Math.PI * 0.5) : 1;
    if (i >= len) {
      const u = (i - len) / R;
      g *= u >= 1 ? 0 : Math.pow(1 - u, 2);
    }
    e[i] = g;
  }
  return e;
}
const memo = (fn) => {
  const m = new Map();
  return (...a) => {
    const k = a.join("|");
    if (!m.has(k)) m.set(k, fn(...a));
    return m.get(k);
  };
};

// ---------------------------------------------------------------- drums

const R0 = d.rng("frontliner-battle");

/** Soft, round kick: little click, short body, fundamental ~50-60 Hz. */
function makeKick() {
  const dur = 0.5,
    n = d.samples(dur),
    o = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const f = 52 + 60 * Math.exp(-t / 0.035) + 80 * Math.exp(-t / 0.006);
    ph += f / SR;
    const a =
      Math.min(1, t / 0.0012) * (t < 0.035 ? 1 : Math.exp(-(t - 0.035) / 0.1));
    o[i] = Math.sin(TAU * ph) * a;
  }
  const click = d.applyEnv(
    d.lowpass(d.white(dur, R0.fork(1)), 1800),
    d.expDecay(0.01, { attack: 0.0004, dur }),
  );
  for (let i = 0; i < n; i++) o[i] += 0.12 * click[i];
  const y = d.softClip(o, 1.2);
  d.fade(y, 0, 0.03);
  return y;
}
/** Roomy, soft snare (most of the "room" comes from the reverb send). */
function makeSnare(r) {
  const dur = 0.45,
    n = d.samples(dur);
  const tone = d.osc(
    "sine",
    [
      [0, 240],
      [0.04, 185, "exp"],
    ],
    dur,
  );
  d.applyEnv(tone, d.expDecay(0.16, { dur }));
  let nz = d.highpass(d.bandpass(d.white(dur, r), 1700, { q: 0.55 }), 380);
  nz = d.lowpass(nz, 6500);
  d.applyEnv(nz, d.expDecay(0.3, { attack: 0.0015, dur }));
  const o = new Float32Array(n);
  for (let i = 0; i < n; i++) o[i] = 0.7 * tone[i] + 1.3 * nz[i];
  const y = d.softClip(o, 1.2);
  d.fade(y, 0, 0.05);
  return y;
}
function makeRim(r) {
  const dur = 0.08;
  const tone = d.osc("sine", 520, dur);
  d.applyEnv(tone, d.expDecay(0.035, { attack: 0.0003, dur }));
  const nz = d.applyEnv(
    d.bandpass(d.white(dur, r), 2100, { q: 2 }),
    d.expDecay(0.025, { attack: 0.0003, dur }),
  );
  const o = new Float32Array(tone.length);
  for (let i = 0; i < o.length; i++) o[i] = 0.6 * tone[i] + 0.9 * nz[i];
  d.fade(o, 0, 0.01);
  return o;
}
const METAL = [317, 471, 548, 689, 823, 1057];
function metal(dur, scale = 1) {
  const o = new Float32Array(d.samples(dur));
  for (const f of METAL) sqAdd(o, f * scale, o.length, R0(), 1 / 6);
  return o;
}
function makeHat(r, t60, dur) {
  const m = d.highpass(d.bandpass(metal(dur), 9500, { q: 0.8 }), 7000, {
    stages: 2,
  });
  const nz = d.highpass(d.white(dur, r), 8000, { stages: 2 });
  const o = new Float32Array(m.length);
  for (let i = 0; i < o.length; i++) o[i] = 1.0 * m[i] + 1.1 * nz[i];
  d.applyEnv(o, d.expDecay(t60, { attack: 0.0008, dur }));
  d.fade(o, 0, 0.005);
  return o;
}
function makeShaker(r) {
  const dur = 0.12,
    o = d.highpass(d.bandpass(d.white(dur, r), 6500, { q: 1.1 }), 3500);
  const e = d.curve(
    [
      [0, 0],
      [0.014, 1, -3],
      [0.12, 0, 3],
    ],
    o.length,
  );
  return d.applyEnv(o, e);
}
function makeRide(r) {
  const dur = 1.4;
  const m = d.bandpass(metal(dur, 1.9), 6500, { q: 0.9 });
  const ping = d.modal(
    null,
    [
      [3150, 1.1, 0.5],
      [4630, 0.8, 0.35],
      [5420, 0.6, 0.25],
      [7980, 0.4, 0.2],
    ],
    { dur },
  );
  const nz = d.highpass(d.white(dur, r), 7000);
  const o = new Float32Array(m.length);
  for (let i = 0; i < o.length; i++)
    o[i] = 0.6 * m[i] + 0.35 * ping[i] + 0.25 * nz[i];
  d.applyEnv(o, d.expDecay(0.8, { attack: 0.0005, dur }));
  return d.highpass(o, 2500);
}
/** Melodic tom (no sub: fundamental >= 90 Hz). */
function makeTom(r, f) {
  const dur = 0.6;
  const tone = d.osc(
    "sine",
    [
      [0, f * 1.45],
      [0.07, f, "exp"],
    ],
    dur,
  );
  d.applyEnv(tone, d.expDecay(0.38, { attack: 0.001, dur }));
  const skin = d.applyEnv(
    d.bandpass(d.white(dur, r), f * 3.2, { q: 1.2 }),
    d.expDecay(0.06, { attack: 0.0005, dur }),
  );
  const o = new Float32Array(tone.length);
  for (let i = 0; i < o.length; i++) o[i] = tone[i] + 0.35 * skin[i];
  d.fade(o, 0, 0.04);
  return d.softClip(o, 1.2);
}
/** Taiko-ish ensemble drum: soft, round, more body than boom. */
function makeTaiko(r) {
  const dur = 1.1;
  const tone = d.osc(
    "sine",
    [
      [0, 118],
      [0.18, 76, "exp"],
    ],
    dur,
  );
  d.applyEnv(tone, d.expDecay(0.6, { attack: 0.003, dur }));
  const body = d.applyEnv(
    d.bandpass(d.brown(dur, r.fork(2)), 210, { q: 0.9 }),
    d.expDecay(0.32, { attack: 0.002, dur }),
  );
  const slap = d.applyEnv(
    d.bandpass(d.white(dur, r.fork(3)), 850, { q: 1.1 }),
    d.expDecay(0.035, { attack: 0.0008, dur }),
  );
  const o = new Float32Array(tone.length);
  for (let i = 0; i < o.length; i++)
    o[i] = tone[i] + 2.2 * body[i] + 0.18 * slap[i];
  d.fade(o, 0, 0.1);
  return d.highpass(d.softClip(o, 1.2), 55);
}
/** Soft reverse-air swell into a section (no riser, no hit at the end). */
function makeSwell(r) {
  const sec = (1.5 * BAR) / SR;
  return [0, 1].map((c) => {
    let y = d.lowpass(
      d.white(sec, r.fork(60 + c)),
      [
        [0, 700],
        [sec, 5000, "exp"],
      ],
      { q: 0.7, step: 32 },
    );
    y = d.highpass(y, 400);
    return d.applyEnv(y, [
      [0, 0],
      [sec * 0.9, 1, -2.5],
      [sec, 0, 2],
    ]);
  });
}

// ---------------------------------------------------------------- synths

/** Detuned saw ensemble chord, stereo (pads and strings). */
const supersaw = memo(
  (key, notesStr, lenS, voices, detune, spread, att, rel, seed) => {
    const notes = notesStr.split(",").map(Number);
    const n = lenS + Math.round(rel * SR);
    const L = new Float32Array(n),
      R = new Float32Array(n);
    const r = d.rng(seed);
    const tmp = new Float32Array(n);
    for (const note of notes) {
      const f0 = mtof(note);
      for (let v = 0; v < voices; v++) {
        const x = voices > 1 ? (v / (voices - 1)) * 2 - 1 : 0;
        const cents = detune * 100 * Math.sign(x) * Math.pow(Math.abs(x), 1.3);
        tmp.fill(0);
        sawAdd(tmp, f0 * Math.pow(2, cents / 1200), n, r(), x === 0 ? 1 : 0.8);
        const a = ((x * spread + 1) * Math.PI) / 4;
        const gl = Math.cos(a) * Math.SQRT2,
          gr = Math.sin(a) * Math.SQRT2;
        for (let i = 0; i < n; i++) {
          L[i] += tmp[i] * gl;
          R[i] += tmp[i] * gr;
        }
      }
    }
    const e = gateEnv(lenS, att, rel, n);
    const k = 1 / Math.sqrt(notes.length * voices);
    for (let i = 0; i < n; i++) {
      L[i] *= e[i] * k;
      R[i] *= e[i] * k;
    }
    return [L, R];
  },
);

/** Mellow brass-ish lead: 2 detuned saws + sub square, slow filter swell,
 * delayed vibrato. Cutoff is capped low (<= 2.6 kHz). */
const leadNote = memo((midi, lenS, bright) => {
  const f0 = mtof(midi),
    rel = 0.22,
    n = lenS + Math.round(rel * SR);
  const o = new Float32Array(n);
  let p1 = 0.13,
    p2 = 0.61,
    p3 = 0.37;
  const bq = new d.Biquad("lp", 1000, 0.8);
  const A = Math.round(0.035 * SR),
    Rn = Math.round(rel * SR);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const vd = Math.min(1, Math.max(0, (t - 0.3) / 0.4));
    const f = f0 * (1 + 0.0055 * vd * Math.sin(TAU * 5.1 * t));
    const dt1 = (f * 0.9966) / SR,
      dt2 = (f * 1.0034) / SR,
      dt3 = f / 2 / SR;
    let v = (2 * p1 - 1 - blep(p1, dt1)) * 0.45;
    v += (2 * p2 - 1 - blep(p2, dt2)) * 0.45;
    v +=
      ((p3 < 0.5 ? 1 : -1) + blep(p3, dt3) - blep((p3 + 0.5) % 1, dt3)) * 0.22;
    p1 += dt1;
    if (p1 >= 1) p1 -= 1;
    p2 += dt2;
    if (p2 >= 1) p2 -= 1;
    p3 += dt3;
    if (p3 >= 1) p3 -= 1;
    if (i % 32 === 0) {
      const env =
        Math.min(1, t / 0.08) *
        (0.45 + 0.55 * Math.exp(-Math.max(0, t - 0.08) / 0.4));
      bq.set(Math.min(2600, 320 + f0 * 1.3 + bright * 1400 * env), 0.75);
    }
    let g = i < A ? Math.sin(((i / A) * Math.PI) / 2) : 1;
    if (i >= lenS) {
      const u = (i - lenS) / Rn;
      g *= u >= 1 ? 0 : (1 - u) * (1 - u);
    }
    g *= 0.82 + 0.18 * Math.exp(-t / 0.3);
    o[i] = bq.process(v) * g;
  }
  return o;
});

/** Soft plucked lead (Groove B call). */
const pluck = memo((midi, lenS) => {
  const f = mtof(midi);
  const rel = 0.12,
    n = lenS + Math.round(rel * SR);
  const o = new Float32Array(n);
  sawAdd(o, f * Math.pow(2, -7 / 1200), n, 0.1, 0.45);
  sqAdd(o, f * Math.pow(2, 7 / 1200), n, 0.6, 0.35);
  const bq = new d.Biquad("lp", 2000, 0.9);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (i % 32 === 0)
      bq.set(
        Math.min(6000, 500 + f * 1.2 + 1800 * Math.exp(-i / SR / 0.1)),
        0.9,
      );
    out[i] = bq.process(o[i]);
  }
  const e = gateEnv(lenS, 0.002, rel, n);
  for (let i = 0; i < n; i++)
    out[i] *= e[i] * (0.35 + 0.65 * Math.exp(-i / SR / 0.18));
  return out;
});

/** 16th pulse arp note: saw + square, quick filter blip. bright in 0..1. */
const arpNote = memo((midi, bright) => {
  const f = mtof(midi),
    dur = 0.3,
    n = d.samples(dur);
  const o = new Float32Array(n);
  sawAdd(o, f, n, 0, 0.5);
  sqAdd(o, f * 1.004, n, 0.25, 0.32);
  const y = d.lowpass(
    o,
    [
      [0, 500 + bright * 2400],
      [0.11, 300 + f * 0.9, "exp"],
    ],
    { q: 1.05 },
  );
  d.applyEnv(y, d.expDecay(0.26, { attack: 0.0015, dur }));
  d.fade(y, 0, 0.02);
  return y;
});

/** Warm saw bass with a modest sine sub. */
const bassNote = memo((midi, lenS, cut, sub) => {
  const f = mtof(midi);
  const rel = 0.05,
    n = lenS + Math.round(rel * SR);
  const o = new Float32Array(n);
  sawAdd(o, f, n, 0, 0.5);
  sawAdd(o, f * 1.004, n, 0.5, 0.4);
  const bq = new d.Biquad("lp", 500, 0.85);
  const out = new Float32Array(n);
  const w = (TAU * f) / SR;
  for (let i = 0; i < n; i++) {
    if (i % 16 === 0)
      bq.set(110 + f * 1.6 + cut * Math.exp(-i / SR / 0.12), 0.85);
    out[i] = bq.process(o[i]) + sub * Math.sin(w * i);
  }
  const e = gateEnv(lenS, 0.005, rel, n);
  for (let i = 0; i < n; i++) out[i] *= e[i];
  return d.softClip(out, 1.3);
});

/** FM electric piano (piano-ish role in the calm section). */
const epNote = memo((midi, lenS, vel) => {
  const f = mtof(midi);
  const rel = 0.35,
    n = lenS + Math.round(rel * SR);
  const o = new Float32Array(n);
  const wc = (TAU * f) / SR;
  const e = gateEnv(lenS, 0.002, rel, n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const idx =
      (0.2 + 1.4 * vel * Math.exp(-t / 0.2)) *
      (1 - Math.min(0.5, (f - 200) / 1600));
    const car = Math.sin(wc * i + idx * Math.sin(wc * i + 0.3));
    const tine = 0.04 * vel * Math.exp(-t / 0.04) * Math.sin(wc * 7.02 * i);
    const body = 0.2 * Math.sin(wc * 2 * i) * Math.exp(-t / 0.5);
    const amp = Math.exp(-t / 1.8) * (0.55 + 0.45 * vel);
    o[i] = (car + tine + body) * amp * e[i];
  }
  return o;
});

/** FM bell. */
const bellNote = memo((midi) => {
  const f = mtof(midi);
  const n = Math.round(2.2 * SR);
  const o = new Float32Array(n),
    wc = (TAU * f) / SR;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const idx = 0.9 * Math.exp(-t / 0.4) + 0.12;
    o[i] =
      (Math.sin(wc * i + idx * Math.sin(wc * 3.5 * i)) * Math.exp(-t / 0.7) +
        0.3 * Math.sin(wc * 2 * i) * Math.exp(-t / 0.3)) *
      Math.min(1, t / 0.002);
  }
  d.fade(o, 0, 0.1);
  return o;
});

// ---------------------------------------------------------------- patterns

/**
 * The heartbeat kick eases in over its first two bars in the Opening and out
 * over its last two in the Return (mirrored, so the loop wrap is seamless): a
 * kick arriving at full level after 18 s of pads reads as an impact.
 */
function kickEntry(b) {
  const s = secOf(b);
  if (s.key === "O") return s.k === 8 ? 0.45 : s.k === 9 ? 0.7 : 1;
  if (s.key === "R") return s.k === 7 ? 0.45 : s.k === 6 ? 0.7 : 1;
  return 1;
}

// drum hits per bar: [instrument, step, velocity]
function drumHits(b) {
  const s = secOf(b),
    k = s.k,
    H = [];
  const hats16 = (acc, v = 1) => {
    for (let st = 0; st < 16; st++) H.push(["hat", st, v * acc[st % 4]]);
  };
  const heart = () => {
    H.push(["kick", 0, 0.75], ["kick", 10, 0.4]);
    for (let st = 0; st < 16; st += 2)
      H.push(["shaker", st, st % 4 ? 0.5 : 0.8]);
  };
  switch (s.key) {
    case "O":
      if (k >= 8) heart();
      break;
    case "R":
      if (k < 8) heart();
      break;
    case "A":
      H.push(["kick", 0, 1], ["kick", 10, 0.75]);
      if (k >= 4) H.push(["snare", 8, 1]);
      hats16([0.55, 0.22, 0.4, 0.25], k < 4 ? 0.7 : 1);
      if (k >= 16)
        for (let st = 2; st < 16; st += 4) H.push(["shaker", st, 0.6]);
      break;
    case "B":
      H.push(["kick", 0, 1], ["kick", 7, 0.5], ["kick", 10, 0.85]);
      H.push(["snare", 4, 0.85], ["snare", 12, 0.95]);
      for (let st = 0; st < 16; st++) {
        if (st % 4 === 2) H.push(["ohat", st, 0.7]);
        else H.push(["hat", st, [0.4, 0.2, 0, 0.25][st % 4]]);
        H.push(["shaker", st, [0.5, 0.25, 0.4, 0.3][st % 4]]);
      }
      break;
    case "C":
      H.push(["kick", 0, 0.8], ["kick", 8, 0.55]);
      H.push(["rim", 12, 0.8]);
      H.push(["tomL", 3, 0.5], ["tomM", 6, 0.55], ["tomL", 10, 0.45]);
      if (k % 2) H.push(["tomM", 14, 0.4]);
      hats16([0.35, 0.12, 0.25, 0.15], k < 16 ? 0.7 : 1);
      break;
    case "D": {
      const last = k === s.len - 1;
      H.push(["kick", 0, 1], ["kick", 6, 0.55]);
      if (!last) H.push(["kick", 10, 0.85]);
      H.push(["snare", 8, 1]);
      hats16([0.5, 0.2, 0.38, 0.22]);
      if (k >= 8) for (let st = 0; st < 16; st += 4) H.push(["ride", st, 0.6]);
      if (k % 4 === 3)
        [0, 4, 8, 10, 12, 14].forEach((st, j) =>
          H.push(["taiko", st, 0.3 + j * 0.08]),
        );
      else H.push(["taiko", 0, 0.65], ["taiko", 10, 0.45]);
      break;
    }
    case "E":
      if (k >= 4) {
        H.push(["kick", 0, 0.55], ["rim", 8, 0.55]);
        for (let st = 2; st < 16; st += 4) H.push(["hat", st, 0.3]);
        if (k >= 16)
          for (let st = 0; st < 16; st += 4) H.push(["hat", st, 0.18]);
      }
      break;
    case "A2":
      H.push(["kick", 0, 1], ["kick", 3, 0.45], ["kick", 10, 0.8]);
      H.push(["snare", 8, 1], ["snare", 15, 0.22]);
      hats16([0.5, 0.28, 0.42, 0.3]);
      for (let st = 0; st < 16; st += 2) H.push(["shaker", st, 0.45]);
      break;
    case "F": {
      const last = k === s.len - 1;
      H.push(["kick", 0, 1], ["kick", 6, 0.55]);
      if (!last) H.push(["kick", 10, 0.85]);
      H.push(["snare", 4, 0.8], ["snare", 12, 0.95]);
      hats16([0.5, 0.22, 0.4, 0.25]);
      for (let st = 0; st < 16; st += 4) H.push(["ride", st, 0.6]);
      if (k % 4 === 3)
        [0, 4, 8, 10, 12, 14].forEach((st, j) =>
          H.push(["taiko", st, 0.3 + j * 0.08]),
        );
      else H.push(["taiko", 0, 0.6], ["taiko", 10, 0.4]);
      break;
    }
  }
  return H;
}

const ARP = {
  O: [0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3],
  A: [0, 2, 1, 3, 2, 1, 3, 2, 0, 2, 1, 3, 2, 3, 1, 2],
  B: [0, -1, 2, 1, -1, 3, 2, -1, 0, -1, 2, 3, -1, 1, 2, 1],
  C: [0, 0, 2, 0, 3, 0, 2, 1, 0, 0, 2, 0, 3, 2, 1, 2],
  D: [0, 1, 2, 3, 4, 3, 2, 1, 0, 1, 2, 3, 4, 3, 4, 2],
  A2: [3, 2, 1, 0, 2, 1, 0, 1, 3, 2, 1, 0, 1, 2, 3, 2],
  F: [0, 2, 4, 2, 1, 3, 4, 3, 0, 2, 4, 2, 1, 3, 4, 2],
};
ARP.R = ARP.O;
// second-half variants, so a section's repeat is not a copy of its first pass
const ARP2 = {
  C: [0, 0, 3, 0, 2, 0, 3, 1, 0, 0, 3, 0, 2, 3, 1, 3],
  D: [4, 3, 2, 1, 0, 1, 2, 3, 4, 2, 3, 1, 2, 0, 1, 2],
  F: [4, 2, 0, 2, 3, 1, 0, 1, 4, 2, 0, 2, 3, 1, 2, 3],
};
const ARP_GAIN = {
  O: 0.85,
  A: 1,
  B: 0.85,
  C: 0.9,
  D: 1,
  E: 0,
  A2: 1,
  F: 1,
  R: 0.85,
};

// bass: [step, length16, interval, velocity]
const BASS = {
  drone: { pat: [[0, 16, 0, 0.8]], cut: 120, sub: 0.45 },
  pulse: {
    pat: [0, 2, 4, 6, 8, 10, 12, 14].map((s) => [s, 2, 0, s % 4 ? 0.75 : 1]),
    cut: 650,
    sub: 0.3,
  },
  pulseOct: {
    pat: [0, 2, 4, 6, 8, 10, 12, 14].map((s) => [
      s,
      2,
      s === 6 || s === 14 ? 12 : 0,
      s % 4 ? 0.75 : 1,
    ]),
    cut: 800,
    sub: 0.3,
  },
  sync: {
    pat: [
      [0, 3, 0, 1],
      [3, 3, 0, 0.8],
      [6, 2, 12, 0.7],
      [8, 3, 0, 0.9],
      [11, 3, 0, 0.8],
      [14, 2, 7, 0.7],
    ],
    cut: 850,
    sub: 0.3,
  },
  ostinato: {
    pat: [
      [0, 2, 0, 1],
      [2, 1, 0, 0.6],
      [3, 2, 0, 0.8],
      [6, 2, 0, 0.8],
      [8, 2, 0, 0.9],
      [10, 1, 0, 0.6],
      [11, 2, 0, 0.8],
      [14, 2, 0, 0.7],
    ],
    cut: 380,
    sub: 0.32,
  },
  whole: { pat: [[0, 16, 0, 0.8]], cut: 200, sub: 0.4 },
};
function bassStyle(b) {
  const s = secOf(b);
  switch (s.key) {
    case "O":
      return s.k >= 8 ? "drone" : null;
    case "R":
      return s.k < 8 ? "drone" : null;
    case "A":
      return s.k >= 4 ? "pulse" : "drone";
    case "B":
      return "sync";
    case "C":
      return "ostinato";
    case "D":
      return s.k < 8 ? "pulse" : "pulseOct";
    case "E":
      return s.k >= 4 ? "whole" : null;
    case "A2":
      return "pulseOct";
    case "F":
      return "pulseOct";
  }
  return null;
}

// ---------------------------------------------------------------- render

console.log(
  `Frontliner battle: ${NBARS} bars @ ${BPM} BPM, D minor, loop ${(LOOP / SR).toFixed(3)} s (${LOOP} samples)`,
);
const r = d.rng("frontliner-battle-music");

// kick positions incl. a virtual continuation past the loop end (periodic duck)
const kicks = [];
for (let b = 0; b < NBARS + 4; b++)
  for (const [inst, st, v] of drumHits(b))
    if (inst === "kick") kicks.push([b * BAR + st * S16, v]);
const PUMP = new Float32Array(N);
{
  const att = Math.round(0.004 * SR),
    rel = Math.round(0.28 * SR);
  for (const [h, v] of kicks) {
    for (let i = -att; i < rel && h + i < N; i++) {
      if (h + i < 0) continue;
      const e =
        v * (i < 0 ? 1 + i / att : 0.5 * (1 + Math.cos((Math.PI * i) / rel)));
      if (e > PUMP[h + i]) PUMP[h + i] = e;
    }
  }
}
const duck = (bus, depth) => {
  for (const c of bus) for (let i = 0; i < N; i++) c[i] *= 1 - depth * PUMP[i];
  return bus;
};

const MASTER = stereoBus();
const SEND = stereoBus();
const stats = {};
const STAT_RANGES = [
  [0, LOOP],
  [16 * BAR, 48 * BAR],
  [80 * BAR, 112 * BAR],
  [112 * BAR, 152 * BAR],
  [152 * BAR, 184 * BAR],
];
const commit = (name, bus, g, send = 0) => {
  addBus(MASTER, bus, g);
  if (send) addBus(SEND, bus, g * send);
  stats[name] = STAT_RANGES.map(([a, b]) => busRmsDb(bus, a, b) + d.ampToDb(g));
};

// ----- drums
{
  const kick = makeKick();
  const snares = [0, 1, 2].map((k) => makeSnare(r.fork(2 + k)));
  const rim = makeRim(r.fork(5));
  const hatC = [0, 1, 2].map((k) => makeHat(r.fork(10 + k), 0.04, 0.08));
  const hatO = makeHat(r.fork(13), 0.22, 0.35);
  const shaker = [0, 1].map((k) => makeShaker(r.fork(20 + k)));
  const ride = makeRide(r.fork(30));
  const tomL = makeTom(r.fork(40), 98);
  const tomM = makeTom(r.fork(41), 131);
  const taiko = [0, 1].map((k) => makeTaiko(r.fork(50 + k)));
  const hr = r.fork(7);
  const DR = stereoBus(); // general kit
  const SN = stereoBus(); // snare/rim (bigger room)
  const LO = stereoBus(); // toms + taiko
  for (let b = 0; b < NBARS; b++) {
    const base = b * BAR;
    const swing = secOf(b).key === "A2" ? Math.round(0.009 * SR) : 0;
    for (const [inst, st, v] of drumHits(b)) {
      const pos = base + st * S16 + (st % 2 ? swing : 0);
      const h = v * hr.uniform(0.9, 1.06);
      switch (inst) {
        case "kick":
          put(DR, kick, pos, 0.6 * v * kickEntry(b));
          break;
        case "snare":
          put(SN, snares[b % 3], pos, 0.7 * h, 0.04);
          break;
        case "rim":
          put(SN, rim, pos, 0.28 * h, 0.1);
          break;
        case "hat":
          put(DR, hatC[st % 3], pos, 0.75 * h, 0.22);
          break;
        case "ohat":
          put(DR, hatO, pos, 0.32 * h, 0.22);
          break;
        case "shaker":
          put(DR, shaker[st % 2], pos, 0.3 * h, -0.3);
          break;
        case "ride":
          put(DR, ride, pos, 0.18 * h, -0.25);
          break;
        case "tomL":
          put(LO, tomL, pos, 0.45 * h, -0.25);
          break;
        case "tomM":
          put(LO, tomM, pos, 0.4 * h, 0.25);
          break;
        case "taiko":
          put(LO, taiko[st % 2 ? 1 : 0], pos, 0.5 * h, st % 2 ? 0.15 : -0.15);
          break;
      }
    }
  }
  // soft reverse-air swells into the bigger sections (no hit at the end)
  {
    const sw = makeSwell(r.fork(70));
    const len = sw[0].length;
    for (const b of [16, 48, 112, 184, 216]) put(DR, sw, b * BAR - len, 0.06);
  }
  // the opening/return drums sit behind a lowpass (same value at both ends)
  const lp = auto([
    [0, 3500],
    [16, 16000, "exp"],
    [248, 16000],
    [264, 3500, "exp"],
  ]);
  const DRF = filtBus(DR, "lp", lp, { q: 0.7 });
  commit("drums", DRF, 1.0, 0.06);
  commit("snare", filtBus(SN, "hp", 120), 1.0, 0.35);
  commit("toms/taiko", filtBus(LO, "lp", 3000), 1.0, 0.28);
  lap("drums");
}

// ----- bass
{
  const B = stereoBus();
  for (let b = 0; b < NBARS; b++) {
    const st = bassStyle(b);
    if (!st) continue;
    const { pat, cut, sub } = BASS[st];
    const c = CH[chordAt(b)];
    const gap =
      (secOf(b).key === "D" || secOf(b).key === "F") &&
      secOf(b).k === secOf(b).len - 1;
    for (const [s, l, iv, v] of pat) {
      if (gap && s >= 10) continue;
      put(
        B,
        bassNote(c.bass + iv, l * S16 - 500, cut, sub),
        b * BAR + s * S16,
        0.34 * v,
      );
    }
  }
  const lvl = perBar((b) => {
    const k = secOf(b).key;
    return { O: 0.8, R: 0.8, C: 1.05, E: 0.85 }[k] ?? 1;
  });
  scaleBus(B, lvl);
  let BF = filtBus(B, "lp", 1800, { q: 0.7 });
  duck(BF, 0.22);
  commit("bass", BF, 1.0, 0);
  lap("bass");
}

// ----- pads (lush detuned saws, slow attack)
{
  const P = stereoBus();
  for (let b = 0; b < NBARS; b++) {
    const c = CH[chordAt(b)];
    const notes = [c.bass + 12, ...c.v].join(",");
    put(P, supersaw("pad", notes, BAR, 5, 0.1, 0.6, 0.5, 1.2, 7), b * BAR, 1);
  }
  const lp = auto([
    [0, 700],
    [16, 1500, "exp"],
    [48, 1700],
    [80, 1700],
    [84, 950],
    [112, 1100],
    [114, 2000],
    [152, 2000],
    [156, 1500],
    [184, 1700],
    [216, 1900],
    [248, 1500],
    [264, 700, "exp"],
  ]);
  let PF = filtBus(P, "lp", lp, { q: 0.6, stages: 2 });
  PF = filtBus(PF, "hp", 200);
  // slow "breathing" movement (period 4 bars, so it is periodic in the loop)
  const breath = new Float32Array(N);
  for (let i = 0; i < N; i++)
    breath[i] = 1 + 0.08 * Math.sin((TAU * i) / (4 * BAR));
  scaleBus(PF, breath);
  scaleBus(
    PF,
    perBar((b) => ({ O: 1.25, R: 1.25, E: 1.3, C: 1.1 })[secOf(b).key] ?? 1),
  );
  duck(PF, 0.2);
  commit("pad", PF, 0.3, 0.35);
  lap("pad");
}

// ----- strings (detuned-saw ensemble swells)
{
  const S = stereoBus();
  for (let b = 0; b < NBARS; b++) {
    const s = secOf(b);
    let g = 0,
      low = false;
    if (s.key === "D") g = s.k < 8 ? 0.6 : 1;
    else if (s.key === "F") g = 1;
    else if (s.key === "C" && s.k >= 8) {
      g = 0.8;
      low = true;
    } else if (s.key === "A2" && s.k >= 16) g = 0.55;
    else if (s.key === "E" && s.k >= 16) g = 0.45;
    if (!g) continue;
    const c = CH[chordAt(b)];
    const notes = low
      ? [c.bass + 12, c.v[0] - 12, c.v[0], c.v[2]]
      : [c.bass + 12, c.bass + 19, ...c.v];
    put(
      S,
      supersaw("str", notes.join(","), BAR, 6, 0.09, 0.5, 0.7, 1.1, 13),
      b * BAR,
      g,
    );
  }
  let SF = filtBus(S, "lp", 1900, { q: 0.6, stages: 2 });
  SF = filtBus(SF, "hp", 110);
  SF = SF.map((c) => d.peaking(c, 1300, -3, { q: 0.7 }));
  // slow string vibrato-ish amplitude shimmer, L/R out of phase
  {
    const [L, R] = SF;
    for (let i = 0; i < N; i++) {
      const m = 0.05 * Math.sin((TAU * 5.4 * i) / SR);
      L[i] *= 1 + m;
      R[i] *= 1 - m;
    }
  }
  duck(SF, 0.15);
  commit("strings", SF, 0.42, 0.45);
  lap("strings");
}

// ----- pulse arp (+ ping-pong eighth delay)
{
  const Ar = stereoBus();
  const ar = r.fork(90);
  for (let b = 0; b < NBARS; b++) {
    const s = secOf(b);
    const pat = (s.k >= 24 ? ARP2[s.key] : undefined) ?? ARP[s.key];
    const gk = ARP_GAIN[s.key];
    if (!pat || !gk) continue;
    const c = CH[chordAt(b)];
    let tones = [...c.v].sort((a, z) => a - z);
    if (s.key === "C") tones = tones.map((m) => m - 12);
    tones.push(tones[0] + 12);
    const bright = {
      O: 0.3,
      R: 0.3,
      C: 0.4,
      B: 0.6,
      A: 0.6,
      A2: 0.7,
      D: 0.8,
      F: 0.8,
    }[s.key];
    for (let st = 0; st < 16; st++) {
      const ix = pat[st];
      if (ix < 0) continue;
      const v =
        (st % 4 === 0 ? 1 : st % 2 ? 0.62 : 0.8) * ar.uniform(0.92, 1.04);
      put(
        Ar,
        arpNote(tones[ix], bright),
        b * BAR + st * S16,
        0.3 * v * gk,
        st % 2 ? 0.3 : -0.3,
      );
    }
  }
  const lp = auto([
    [0, 900],
    [16, 4000, "exp"],
    [248, 4000],
    [264, 900, "exp"],
  ]);
  let AF = filtBus(Ar, "lp", lp, { q: 0.7 });
  AF = filtBus(AF, "hp", 150);
  // ping-pong 1/8 delay, filtered
  {
    const D = 2 * S16,
      fb = 0.32,
      mixA = 0.22;
    const [L, R] = AF;
    const lineL = new Float32Array(N),
      lineR = new Float32Array(N);
    let lpL = 0,
      lpR = 0;
    const a = Math.exp((-TAU * 2500) / SR);
    for (let i = 0; i < N; i++) {
      const yL = i >= D ? lineL[i - D] : 0,
        yR = i >= D ? lineR[i - D] : 0;
      lpL = (1 - a) * yL + a * lpL;
      lpR = (1 - a) * yR + a * lpR;
      lineL[i] = 0.5 * (L[i] + R[i]) + fb * lpR;
      lineR[i] = fb * lpL;
      L[i] += mixA * lpL;
      R[i] += mixA * lpR;
    }
  }
  duck(AF, 0.15);
  commit("arp", AF, 1.9, 0.15);
  lap("arp");
}

// ----- lead, pluck call, keys (EP), bell
{
  const Ld = stereoBus();
  const Pk = stereoBus();
  const K = stereoBus();
  const Bl = stereoBus();
  const kr = r.fork(80);
  for (let b = 0; b < NBARS; b++) {
    const s = secOf(b),
      base = b * BAR;
    const la = leadAt(b);
    if (la && la[0]) {
      const [notes, inst] = la;
      for (const [st, m, l] of notes) {
        if (inst === "pluck")
          put(Pk, pluck(m, l * S16 - 400), base + st * S16, 0.42);
        else {
          const bright =
            s.key === "C" ? 0.35 : s.key === "D" || s.key === "F" ? 0.8 : 0.6;
          put(Ld, leadNote(m, l * S16 - 600, bright), base + st * S16, 0.42);
          // the second heroic statement gains a quiet upper octave
          if ((s.key === "D" || s.key === "F") && s.k >= 24)
            put(
              Ld,
              leadNote(m + 12, l * S16 - 600, 0.45),
              base + st * S16,
              0.12,
              0.2,
            );
        }
      }
    }
    const c = CH[chordAt(b)];
    // EP: offbeat stabs in Groove B, broken chords in Calm E, soft pads in A'
    if (s.key === "B") {
      for (const [st, l] of [
        [2, 2],
        [6, 3],
        [10, 2],
        [14, 2],
      ])
        c.v.forEach((m, j) =>
          put(
            K,
            epNote(m, l * S16 - 400, 0.6),
            base + st * S16 + j * 70,
            0.16,
            (j - 1.5) * 0.2,
          ),
        );
    } else if (s.key === "E") {
      const tones = [c.bass + 12, ...c.v, c.v[1] + 12];
      [0, 1, 2, 3, 5, 4, 3, 2].forEach((ix, j) =>
        put(
          K,
          epNote(tones[ix], 6 * S16, j === 0 ? 0.7 : 0.45),
          base + j * 2 * S16 + kr.int(0, 120),
          0.24,
          (ix - 2.5) * 0.15,
        ),
      );
    } else if (s.key === "A2" && s.k < 8) {
      c.v.forEach((m, j) =>
        put(K, epNote(m, 10 * S16, 0.5), base + j * 90, 0.17, (j - 1.5) * 0.2),
      );
    }
    // bell: motif in Calm E, short answers in Theme A
    if (s.key === "E" && ((s.k >= 8 && s.k < 16) || s.k >= 24)) {
      const bar = CALM[s.k % 4];
      for (const [st, m] of bar) put(Bl, bellNote(m), base + st * S16, 0.22);
    }
    if (s.key === "A" && s.k >= 16 && s.k < 24 && s.k % 2)
      for (const [st, m] of [
        [8, 69],
        [12, 74],
      ])
        put(Bl, bellNote(m), base + st * S16, 0.18);
  }
  // lead: mellow, carved out of the siren band
  let LF = filtBus(Ld, "hp", 180);
  LF = LF.map((c) => d.lowpass(c, 3000));
  LF = LF.map((c) => d.peaking(c, 1500, -2.5, { q: 0.8 }));
  // dotted-eighth ping-pong delay (lead only)
  {
    const D = 3 * S16,
      fb = 0.3,
      mixA = 0.2;
    const [L, R] = LF;
    const lineL = new Float32Array(N),
      lineR = new Float32Array(N);
    let lpL = 0,
      lpR = 0;
    const a = Math.exp((-TAU * 2200) / SR);
    for (let i = 0; i < N; i++) {
      const yL = i >= D ? lineL[i - D] : 0,
        yR = i >= D ? lineR[i - D] : 0;
      lpL = (1 - a) * yL + a * lpL;
      lpR = (1 - a) * yR + a * lpR;
      lineL[i] = 0.5 * (L[i] + R[i]) + fb * lpR;
      lineR[i] = fb * lpL;
      L[i] += mixA * lpL;
      R[i] += mixA * lpR;
    }
  }
  commit("lead", LF, 1.25, 0.25);
  let PF = filtBus(Pk, "hp", 200);
  PF = PF.map((c) => d.peaking(c, 1500, -2, { q: 0.8 }));
  commit("pluck", PF, 1.6, 0.3);
  let KF = filtBus(K, "hp", 140);
  KF = filtBus(KF, "lp", 4500);
  {
    const [L, R] = KF;
    for (let i = 0; i < N; i++) {
      const m = 0.1 * Math.sin((TAU * 3.3 * i) / SR);
      L[i] *= 1 + m;
      R[i] *= 1 - m;
    }
  }
  commit("keys", KF, 1.0, 0.35);
  let BF = filtBus(Bl, "hp", 300);
  BF = filtBus(BF, "lp", 5000);
  commit("bell", BF, 1.4, 0.5);
  lap("lead / pluck / keys / bell");
}

// ----- reverb return (block convolution)
{
  const ir = d.makeIR({
    dur: 3.4,
    t60: 2.7,
    preDelay: 0.03,
    bright: 5500,
    dark: 1200,
    hp: 280,
    early: 14,
    earlySpread: 0.08,
    seed: 33,
  });
  const block = 1 << 16;
  const send = filtBus(SEND, "hp", 250);
  const ret = [new Float32Array(N), new Float32Array(N)];
  for (let c = 0; c < 2; c++) {
    const x = send[c],
      h = ir[c],
      out = ret[c];
    for (let s = 0; s < N; s += block) {
      const e = Math.min(N, s + block);
      let any = false;
      for (let i = s; i < e; i++)
        if (x[i] !== 0) {
          any = true;
          break;
        }
      if (!any) continue;
      const y = d.convolve(x.subarray(s, e), h);
      const m = Math.min(y.length, N - s);
      for (let i = 0; i < m; i++) out[s + i] += y[i];
    }
  }
  duck(ret, 0.15);
  commit("reverb", ret, 0.9, 0);
  lap("reverb");
}

// ---------------------------------------------------------------- fold + master

const loop = MASTER.map((c) => {
  const o = c.slice(0, LOOP);
  for (let i = 0; i < TAIL; i++) o[i] += c[LOOP + i];
  return o;
});
const tailEnergy = d.ampToDb(
  d.rmsOf(MASTER.map((c) => c.subarray(LOOP, LOOP + SR))),
);
MASTER.length = 0;
SEND.length = 0;

const PAD = 3 * SR;
const padC = (s) =>
  s.map((c) => {
    const o = new Float32Array(LOOP + 2 * PAD);
    o.set(c.subarray(LOOP - PAD), 0);
    o.set(c, PAD);
    o.set(c.subarray(0, PAD), PAD + LOOP);
    return o;
  });
const unpad = (s) => s.map((c) => c.slice(PAD, PAD + LOOP));

function kWeight(buf) {
  return d.filter(
    d.filter(buf, "highshelf", 1681.97, { q: 0.7071, gain: 4.0 }),
    "hp",
    38.13,
    { q: 0.5003 },
  );
}
function lufsRange(kw, a, b) {
  const blk = d.samples(0.4),
    hop = d.samples(0.1),
    p = [];
  for (let s = a; s + blk <= b; s += hop) {
    let e = 0;
    for (const k of kw) for (let i = s; i < s + blk; i++) e += k[i] * k[i];
    p.push(e / blk);
  }
  const toL = (x) => (x > 0 ? -0.691 + 10 * Math.log10(x) : -Infinity);
  const abs = p.filter((x) => toL(x) > -70);
  if (!abs.length) return -Infinity;
  const rel = toL(abs.reduce((x, y) => x + y, 0) / abs.length) - 10;
  const g = abs.filter((x) => toL(x) > rel);
  return toL(g.reduce((x, y) => x + y, 0) / g.length);
}
const quickLufs = (s) => lufsRange(s.map(kWeight), 0, s[0].length);

function glue(
  s,
  { thr = -12, ratio = 2, att = 0.012, rel = 0.2, knee = 6 } = {},
) {
  const [L, R] = s,
    n = L.length;
  const aA = Math.exp(-1 / (att * SR)),
    aR = Math.exp(-1 / (rel * SR));
  let env = 0,
    grMax = 0,
    grSum = 0;
  const oL = new Float32Array(n),
    oR = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = Math.max(Math.abs(L[i]), Math.abs(R[i]));
    env = x > env ? aA * env + (1 - aA) * x : aR * env + (1 - aR) * x;
    const lv = 20 * Math.log10(env + 1e-9);
    const over = lv - thr;
    let gr = 0;
    if (over > knee / 2) gr = over * (1 - 1 / ratio);
    else if (over > -knee / 2)
      gr = ((1 - 1 / ratio) * Math.pow(over + knee / 2, 2)) / (2 * knee);
    const g = Math.pow(10, -gr / 20);
    oL[i] = L[i] * g;
    oR[i] = R[i] * g;
    if (gr > grMax) grMax = gr;
    grSum += gr;
  }
  return { sound: [oL, oR], grMax, grAvg: grSum / n };
}

// master EQ (on the circularly padded loop): sub room for explosions, a wide
// dip where sirens/whistles live, a touch of air; moderate stereo width
let M = padC(loop);
loop.length = 0;
M = M.map((c) => d.filter(c, "hp", 45, { q: 0.7071, stages: 2 }));
M = M.map((c) => d.lowShelf(c, 140, -2, { q: 0.7 }));
M = M.map((c) => d.peaking(c, 1400, -2.5, { q: 0.5 }));
// low-mids, where the detonations' body and the alarm/whistle fundamentals sit
M = M.map((c) => d.peaking(c, 380, -2.5, { q: 0.7 }));
M = M.map((c) => d.peaking(c, 750, -1.5, { q: 0.9 }));
M = M.map((c) => d.highShelf(c, 9000, 1.5, { q: 0.7 }));
{
  const [L, R] = M;
  for (let i = 0; i < L.length; i++) {
    const m = 0.5 * (L[i] + R[i]),
      s = 0.5 * (L[i] - R[i]) * 0.8;
    L[i] = m + s;
    R[i] = m - s;
  }
}
lap("master EQ / width");

// section levelling: pull every section to within +-1 LU of the mean, with
// smooth 2-bar crossfades at each boundary (periodic, so the seam is safe)
const levelRows = [];
{
  const core = unpad(M);
  const kw = core.map(kWeight);
  const L = SECTIONS.map((s) =>
    lufsRange(kw, s.start * BAR, (s.start + s.len) * BAR),
  );
  const mean = L.reduce((a, b) => a + b, 0) / L.length;
  const corr = L.map((l) => {
    const dev = l - mean;
    return Math.max(-4, Math.min(4, Math.max(-1, Math.min(1, dev)) - dev));
  });
  SECTIONS.forEach((s, i) => levelRows.push([s.name, L[i], corr[i]]));
  const gs = corr.map(d.dbToAmp);
  const ns = SECTIONS.length;
  const gainAt = (p) => {
    // p: loop position in samples (0..LOOP)
    const t = p / BAR;
    let si = SECTIONS.findIndex((s) => t >= s.start && t < s.start + s.len);
    if (si < 0) si = ns - 1;
    const s = SECTIONS[si];
    const prev = gs[(si - 1 + ns) % ns],
      next = gs[(si + 1) % ns],
      cur = gs[si];
    const into = t - s.start,
      left = s.start + s.len - t;
    if (into < 1) {
      const w = 0.5 - 0.5 * Math.cos(Math.PI * (0.5 + into / 2));
      return prev * (1 - w) + cur * w;
    }
    if (left < 1) {
      const w = 0.5 - 0.5 * Math.cos(Math.PI * ((1 - left) / 2));
      return cur * (1 - w) + next * w;
    }
    return cur;
  };
  const G = new Float32Array(LOOP);
  for (let i = 0; i < LOOP; i += 64) {
    const g = gainAt(i);
    for (let j = i; j < Math.min(LOOP, i + 64); j++) G[j] = g;
  }
  // smooth the 64-sample steps
  let y = G[LOOP - 1];
  for (let pass = 0; pass < 2; pass++)
    for (let i = 0; i < LOOP; i++) {
      y += (G[i] - y) * 0.01;
      if (pass) G[i] = y;
    }
  for (const c of M)
    for (let j = 0; j < c.length; j++) {
      const p = (((j - PAD) % LOOP) + LOOP) % LOOP;
      c[j] *= G[p];
    }
  lap(
    "section levelling: " +
      levelRows
        .map(
          ([n, l, g]) =>
            `${n} ${l.toFixed(1)}${g >= 0 ? "+" : ""}${g.toFixed(1)}`,
        )
        .join(", "),
  );
}

{
  const l0 = quickLufs(unpad(M));
  d.gain(M, -22 - l0);
}
const gl = glue(M, { thr: -17, ratio: 1.6, att: 0.02, rel: 0.25, knee: 8 });
M = gl.sound;
lap(`glue (GR max ${gl.grMax.toFixed(1)} dB, avg ${gl.grAvg.toFixed(2)} dB)`);

let final,
  gainDb = 0;
for (let it = 0; it < 4; it++) {
  const pre = M.map((c) => c.slice());
  d.gain(pre, gainDb);
  const lim = d.limit(pre, {
    ceilingDb: CEIL - 0.05,
    lookahead: 0.002,
    release: 0.12,
  });
  final = unpad(lim);
  const l = quickLufs(final);
  lap(
    `limiter pass ${it + 1}: ${l.toFixed(2)} LUFS (gain ${gainDb.toFixed(2)} dB)`,
  );
  if (Math.abs(TARGET - l) < 0.1) break;
  gainDb += TARGET - l;
}
M = null;

// ---------------------------------------------------------------- report

const rep = d.loudness(final);
console.log(
  `\nMASTER  ${(rep.duration / 60) | 0}:${(rep.duration % 60).toFixed(2).padStart(5, "0")}  ${rep.lufs.toFixed(2)} LUFS  TP ${rep.truePeakDb.toFixed(2)} dBTP  peak ${rep.peakDb.toFixed(2)} dBFS  Mmax ${rep.momentary.toFixed(1)}  RMS ${rep.rmsDb.toFixed(1)}`,
);
console.log(
  `tail folded into start: ${tailEnergy.toFixed(1)} dBFS RMS (first second past the loop end)`,
);
console.log("bus levels (RMS dBFS before master gain): whole / A / C / D / E");
for (const [k, v] of Object.entries(stats))
  console.log(
    `  ${k.padEnd(11)} ${v.map((x) => x.toFixed(1).padStart(7)).join("")}`,
  );

const BANDS = [
  ["<45", (x) => d.lowpass(x, 45, { stages: 2 })],
  [
    "45-120",
    (x) => d.lowpass(d.highpass(x, 45, { stages: 2 }), 120, { stages: 2 }),
  ],
  [
    "120-500",
    (x) => d.lowpass(d.highpass(x, 120, { stages: 2 }), 500, { stages: 2 }),
  ],
  [
    ".5-2.5k",
    (x) => d.lowpass(d.highpass(x, 500, { stages: 2 }), 2500, { stages: 2 }),
  ],
  [
    "2.5-6k",
    (x) => d.lowpass(d.highpass(x, 2500, { stages: 2 }), 6000, { stages: 2 }),
  ],
  ["6k+", (x) => d.highpass(x, 6000, { stages: 2 })],
];
const toMono = (s) => {
  const m = new Float32Array(s[0].length);
  for (let i = 0; i < m.length; i++) m[i] = 0.5 * (s[0][i] + s[1][i]);
  return m;
};
const mono = toMono(final);
const bandSig = BANDS.map(([, f]) => f(mono));
const bandDbOf = (sigs, a, b) =>
  sigs.map((s) => {
    let e = 0;
    for (let i = a; i < b; i++) e += s[i] * s[i];
    return 10 * Math.log10(e / (b - a) + 1e-20);
  });
const bandDb = (a, b) => bandDbOf(bandSig, a, b);
const fmtT = (smp) => {
  const t = smp / SR;
  return `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`;
};
const kwF = final.map(kWeight);
console.log(`\nSECTION MAP (D minor, ${BPM} BPM; band energy dBFS RMS)`);
console.log(
  `${"section".padEnd(11)} ${"bars".padEnd(8)} ${"time".padEnd(14)} ${"LUFS".padStart(6)}  ` +
    BANDS.map(([n]) => n.padStart(8)).join(""),
);
const sectionRows = [];
for (const s of SECTIONS) {
  const a = s.start * BAR,
    b = (s.start + s.len) * BAR;
  const l = lufsRange(kwF, a, b);
  const bd = bandDb(a, b);
  sectionRows.push({ ...s, lufs: l });
  console.log(
    `${s.name.padEnd(11)} ${`${s.start + 1}-${s.start + s.len}`.padEnd(8)} ${`${fmtT(a)}-${fmtT(b)}`.padEnd(14)} ${l.toFixed(1).padStart(6)}  ` +
      bd.map((x) => x.toFixed(1).padStart(8)).join(""),
  );
}
const ls = sectionRows.map((x) => x.lufs);
console.log(
  `section LUFS spread: ${(Math.max(...ls) - Math.min(...ls)).toFixed(2)} LU`,
);

// stereo width
{
  let em = 0,
    es = 0;
  for (let i = 0; i < LOOP; i += 2) {
    const m = 0.5 * (final[0][i] + final[1][i]),
      s = 0.5 * (final[0][i] - final[1][i]);
    em += m * m;
    es += s * s;
  }
  console.log(
    `stereo: side/mid energy ${(10 * Math.log10(es / em)).toFixed(1)} dB`,
  );
}

// band balance vs the lobby track (band energy relative to integrated LUFS)
{
  const whole = bandDb(0, LOOP).map((x) => x - rep.lufs);
  console.log(`\nBAND vs LUFS   ${BANDS.map(([n]) => n.padStart(8)).join("")}`);
  console.log(
    `  battle       ${whole.map((x) => x.toFixed(1).padStart(8)).join("")}`,
  );
  const lobby = join(repo, "resources/sounds/music/frontliner-lobby.m4a");
  if (existsSync(lobby)) {
    const lb = d.decode(
      lobby,
      join(tmpdir(), "frontliner-lobby.cmp.wav"),
    ).sound;
    const lm = toMono(lb);
    const ll = d.loudness(lb).lufs;
    const lsig = BANDS.map(([, f]) => f(lm));
    const lw = bandDbOf(lsig, 0, lm.length).map((x) => x - ll);
    console.log(
      `  lobby        ${lw.map((x) => x.toFixed(1).padStart(8)).join("")}`,
    );
    console.log(
      `  difference   ${whole.map((x, i) => (x - lw[i]).toFixed(1).padStart(8)).join("")}`,
    );
  }
}

// seam: last bar vs first bar, and sample continuity across the wrap
{
  const first = bandDb(0, BAR),
    last = bandDb(LOOP - BAR, LOOP);
  const rms = (c, a, b) => {
    let e = 0;
    for (let i = a; i < b; i++) e += c[i] * c[i];
    return d.ampToDb(Math.sqrt(e / (b - a)));
  };
  console.log("\nLOOP SEAM");
  console.log(
    `  RMS first bar ${rms(mono, 0, BAR).toFixed(2)} dB, last bar ${rms(mono, LOOP - BAR, LOOP).toFixed(2)} dB`,
  );
  console.log(
    `  bands first  ${first.map((x) => x.toFixed(1).padStart(8)).join("")}`,
  );
  console.log(
    `  bands last   ${last.map((x) => x.toFixed(1).padStart(8)).join("")}`,
  );
  for (let c = 0; c < 2; c++) {
    const x = final[c];
    const jump = Math.abs(x[0] - x[LOOP - 1]);
    const diffs = new Float32Array(LOOP - 1);
    for (let i = 1; i < LOOP; i++) diffs[i - 1] = Math.abs(x[i] - x[i - 1]);
    const sorted = diffs.slice().sort();
    const p50 = sorted[Math.floor(sorted.length * 0.5)],
      p999 = sorted[Math.floor(sorted.length * 0.999)];
    let loc = 0;
    for (let i = LOOP - 2205; i < LOOP - 1; i++) loc = Math.max(loc, diffs[i]);
    for (let i = 0; i < 2205; i++) loc = Math.max(loc, diffs[i]);
    console.log(
      `  ch${c}: |x[0]-x[end]| = ${jump.toExponential(2)}  (median step ${p50.toExponential(2)}, p99.9 ${p999.toExponential(2)}, max step within +-50 ms ${loc.toExponential(2)})  ${jump <= p999 ? "OK, no click" : "CHECK"}`,
    );
  }
}

d.writeWav(WAV, final, { bits: 24 });
console.log(`\nwav: ${WAV}`);
if (!DRY) {
  d.encode(WAV, OUT, { bitrate: 160000 });
  const sz = statSync(OUT).size;
  const back = d.decode(OUT, join(tmpdir(), "frontliner-battle.decoded.wav"));
  const br = d.loudness(back.sound);
  console.log(
    `m4a: ${OUT}  ${(sz / 1048576).toFixed(2)} MB  decoded ${br.duration.toFixed(3)} s  ${br.lufs.toFixed(2)} LUFS  TP ${br.truePeakDb.toFixed(2)} dBTP`,
  );
}
lap("done");
