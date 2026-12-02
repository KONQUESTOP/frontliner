// Frontliner lobby music: an original ~5:00 seamless loop in the style of
// uplifting electro/progressive house mixed with deep/classic house.
//
// Everything is synthesized here (dsp.mjs + the instruments below): PolyBLEP
// supersaws, a plucky saw lead, FM electric piano and bell, sine/saw basses,
// noise/metal drums, risers and a synthetic convolution reverb. No samples,
// no recorded audio, no borrowed melodies: the chord voicings, the hook and
// every pattern are written in this file.
//
//   export PATH=$HOME/.local/node/bin:$PATH
//   node scripts/frontliner/sfx/music.mjs              # render + encode + report
//   node scripts/frontliner/sfx/music.mjs --dry        # render + report, no .m4a
//   node scripts/frontliner/sfx/music.mjs --out x.m4a --wav x.wav
//
// Music facts: F minor (relative of Ab major), 125 BPM, 156 bars of 4/4
// (bar = 84672 samples exactly, loop = 13,208,832 samples = 4:59.52).
// Main progression Fm7 - Dbmaj7 - Abmaj7 - Eb(add9) (vi-IV-I-V in Ab).
//
// Loop: the outro strips back to exactly the intro texture (kick, closed hats,
// muffled pad, drum lowpass closing to the intro's starting cutoff), every
// release/reverb/delay tail rendered past the loop end is folded back into the
// start, the sidechain pump keeps running through the fold, and the master
// chain (EQ, glue compressor, limiter) runs on the loop padded circularly on
// both sides, so the last sample flows into the first with no click.

import { statSync } from "node:fs";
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
  opt("--out", join(repo, "resources/sounds/music/frontliner-lobby.m4a")),
);
const WAV = resolve(opt("--wav", join(tmpdir(), "frontliner-lobby.wav")));
const DRY = args.includes("--dry");
const TARGET = Number(opt("--target", -16));
const CEIL = Number(opt("--ceiling", -2)); // pre-encode; AAC overshoots ~1 dB

const SR = d.SR;
const TAU = Math.PI * 2;
const BPM = 125;
const BAR = Math.round((SR * 240) / BPM); // 84672
const BEAT = BAR / 4; // 21168
const S16 = BAR / 16; // 5292
const NBARS = 156;
const LOOP = NBARS * BAR;
const TAIL = 6 * SR;
const N = LOOP + TAIL;
const SWING = Math.round(0.011 * SR);
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
const T0 = performance.now();
const lap = (what) =>
  console.log(
    `  [${((performance.now() - T0) / 1000).toFixed(1).padStart(6)} s] ${what}`,
  );

// ---------------------------------------------------------------- harmony

const CH = {
  Fm: { bass: 41, v: [56, 60, 63, 65] }, // Ab C Eb F   (Fm7)
  Db: { bass: 37, v: [56, 60, 61, 65] }, // Ab C Db F   (Dbmaj7)
  Ab: { bass: 44, v: [55, 60, 63, 68] }, // G C Eb Ab   (Abmaj7)
  Eb: { bass: 39, v: [55, 58, 63, 65] }, // G Bb Eb F   (Eb add9)
  Bbm: { bass: 46, v: [56, 58, 61, 65] }, // Ab Bb Db F  (Bbm7)
  Cm: { bass: 36, v: [55, 58, 63, 67] }, // G Bb Eb G   (Cm7)
};
const CYCLE = ["Fm", "Db", "Ab", "Eb"];
function chordAt(b) {
  if (b >= 16 && b < 32) return ["Fm", "Db", "Bbm", "Eb"][b % 4];
  if (b >= 40 && b < 48)
    return ["Db", "Eb", "Fm", "Fm", "Db", "Eb", "Ab", "Eb"][b - 40];
  if (b >= 80 && b < 88) return ["Db", "Eb", "Cm", "Fm"][b % 4];
  return CYCLE[((b % 4) + 4) % 4];
}
const subMidi = (bass) => (mtof(bass - 12) < 41 ? bass : bass - 12);

// The hook: 8 bars over Fm Db Ab Eb, [16th step, midi, length in 16ths].
// A 3+3+2 call (bars 1-2) answered twice: once falling back to G (bar 4),
// once climbing to Ab5 and landing on F (bars 7-8).
const HOOK = [
  [
    [0, 72, 3],
    [3, 75, 3],
    [6, 77, 2],
    [8, 75, 2],
    [10, 72, 2],
    [12, 70, 2],
    [14, 72, 2],
  ],
  [
    [0, 68, 3],
    [3, 72, 3],
    [6, 73, 4],
    [12, 72, 2],
    [14, 70, 2],
  ],
  [
    [0, 72, 3],
    [3, 75, 3],
    [6, 79, 2],
    [8, 77, 2],
    [10, 75, 2],
    [12, 72, 4],
  ],
  [
    [0, 70, 3],
    [3, 72, 3],
    [6, 75, 2],
    [8, 70, 4],
    [12, 67, 4],
  ],
  null, // = bar 0
  null, // = bar 1
  [
    [0, 72, 3],
    [3, 75, 3],
    [6, 80, 3],
    [9, 79, 3],
    [12, 77, 4],
  ],
  [
    [0, 79, 3],
    [3, 75, 3],
    [6, 77, 10],
  ],
];
HOOK[4] = HOOK[0];
HOOK[5] = HOOK[1];

// ---------------------------------------------------------------- arrangement

const SECTIONS = [
  { name: "Intro", start: 0, len: 16 },
  { name: "Verse (groove)", start: 16, len: 24 },
  { name: "Build 1", start: 40, len: 8 },
  { name: "Drop 1", start: 48, len: 32 },
  { name: "Breakdown", start: 80, len: 16 },
  { name: "Build 2", start: 96, len: 8 },
  { name: "Drop 2", start: 104, len: 32 },
  { name: "Outro", start: 136, len: 20 },
];
const inR = (b, a, z) => b >= a && b < z;

/** What plays in bar b (0..155). */
function flags(b) {
  b = ((b % NBARS) + NBARS) % NBARS;
  const f = {
    kick: 0,
    clap: 0,
    snare: 0,
    hat: 0,
    hatVel: 1,
    ohat: 0,
    shaker: 0,
    ride: 0,
    sub: 0,
    bass: null,
    pad: 0,
    keys: null,
    saw: 0,
    lead: null,
    arp: 0,
    bell: 0,
  };
  if (inR(b, 0, 16)) {
    Object.assign(f, { kick: 1, hat: 1, hatVel: 0.7, pad: 1 });
    f.shaker = b >= 4 ? 1 : 0;
    f.ohat = b >= 8 ? 1 : 0;
    f.clap = b >= 8 ? 1 : 0;
  } else if (inR(b, 16, 40)) {
    Object.assign(f, {
      kick: 1,
      clap: 1,
      hat: 1,
      ohat: 1,
      shaker: 1,
      pad: 1,
      sub: 1,
      bass: "deep",
      keys: "stab",
    });
    if (b >= 32) f.lead = "teaser";
  } else if (inR(b, 40, 48)) {
    f.kick = b < 44 ? 1 : b < 46 ? 2 : 0;
    f.clap = b < 44 ? 1 : 0;
    f.hat = b < 46 ? 1 : 0;
    f.ohat = b < 44 ? 1 : 0;
    f.sub = b < 46 ? 1 : 0;
    f.bass = b < 46 ? "roll" : null;
    f.saw = 1;
  } else if (inR(b, 48, 80)) {
    Object.assign(f, {
      kick: 1,
      clap: 1,
      snare: 1,
      hat: 1,
      ohat: 1,
      shaker: 1,
      sub: 1,
      bass: "roll",
      saw: 1,
      lead: "drop",
    });
    // second half of the drop lifts with a ride, so its 32 bars are not one
    // 4-bar loop played eight times
    f.ride = b >= 64 ? 1 : 0;
  } else if (inR(b, 80, 96)) {
    Object.assign(f, { pad: 1, keys: "sustain" });
    if (b >= 88) Object.assign(f, { bell: 1, hat: 1, hatVel: 0.45, shaker: 1 });
  } else if (inR(b, 96, 104)) {
    f.kick = b < 100 ? 1 : b < 102 ? 2 : 0;
    f.clap = b < 100 ? 1 : 0;
    f.hat = b < 102 ? 1 : 0;
    f.ohat = b < 100 ? 1 : 0;
    f.sub = b < 102 ? 1 : 0;
    f.bass = b < 102 ? "roll" : null;
    f.saw = 1;
    f.pad = 1;
    f.lead = "build";
  } else if (inR(b, 104, 136)) {
    Object.assign(f, {
      kick: 1,
      clap: 1,
      snare: 1,
      hat: 1,
      ohat: 1,
      shaker: 1,
      ride: 1,
      sub: 1,
      bass: "roll",
      saw: 1,
      lead: "drop2",
    });
    // the counter-arp enters on the second phrase, so drop 2 keeps growing
    f.arp = b >= 112 ? 1 : 0;
  } else {
    // Outro 136-155: strips back to exactly the intro's opening texture.
    Object.assign(f, { kick: 1, hat: 1, pad: 1 });
    f.clap = b < 148 ? 1 : 0;
    f.ohat = b < 148 ? 1 : 0;
    f.shaker = b < 152 ? 1 : 0;
    f.sub = b < 148 ? 1 : 0;
    f.bass = b < 144 ? "roll" : b < 148 ? "deep" : null;
    f.keys = b < 148 ? "stab" : null;
    f.saw = b < 140 ? 1 : 0;
    f.ride = b < 140 ? 1 : 0;
    f.hatVel = b >= 148 ? 0.7 : 1;
  }
  // mid-drop breath: kick, bass and sub drop out on beat 4 (under the snare
  // fill and a reverse cymbal) so the second half of each drop re-lands
  f.gap = GAPS.has(b) ? 1 : 0;
  return f;
}
const GAPS = new Set([63, 119]);
const FILLS = new Set([31, 63, 71, 79, 119, 127, 135, 143]);
const CRASH = [16, 32, 48, 56, 64, 72, 104, 112, 120, 128, 136];
const IMPACT = [
  [48, 1],
  [104, 1],
  [80, 0.5],
];
const REVCYM = [16, 48, 64, 80, 104, 120];
const RISERS = [
  [12, 4, 0.45],
  [40, 8, 1],
  [96, 8, 1],
];
const DOWNLIFT = [80, 136];
const ROLLS = [40, 96];

// ---------------------------------------------------------------- helpers

const stereoBus = () => [new Float32Array(N), new Float32Array(N)];
/** Add src (mono or [L,R]) into a stereo bus at sample pos, gain g, pan p. */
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

/** Band-limited saw sample-loop helper. Returns the next phase. */
function sawAdd(out, f, n, phase, amp, start = 0) {
  const dt = f / SR;
  let t = phase;
  for (let i = start; i < n; i++) {
    let v = 2 * t - 1;
    if (t < dt) {
      const u = t / dt;
      v -= u + u - u * u - 1;
    } else if (t > 1 - dt) {
      const u = (t - 1) / dt;
      v -= u * u + u + u + 1;
    }
    out[i] += v * amp;
    t += dt;
    if (t >= 1) t -= 1;
  }
  return t;
}
function sqAdd(out, f, n, phase, amp) {
  const dt = f / SR;
  let t = phase;
  const pb = (x) => {
    if (x < dt) {
      const u = x / dt;
      return u + u - u * u - 1;
    }
    if (x > 1 - dt) {
      const u = (x - 1) / dt;
      return u * u + u + u + 1;
    }
    return 0;
  };
  for (let i = 0; i < n; i++) {
    const v = (t < 0.5 ? 1 : -1) + pb(t) - pb((t + 0.5) % 1);
    out[i] += v * amp;
    t += dt;
    if (t >= 1) t -= 1;
  }
}
/** Simple AR-ish gate envelope for a note of `len` samples + release. */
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

const R0 = d.rng("frontliner-lobby");

function makeKick() {
  const n = d.samples(0.45),
    o = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const f = 45 + 125 * Math.exp(-t / 0.032) + 260 * Math.exp(-t / 0.004);
    ph += f / SR;
    const a =
      Math.min(1, t / 0.0006) * (t < 0.07 ? 1 : Math.exp(-(t - 0.07) / 0.085));
    o[i] = Math.sin(TAU * ph) * a;
  }
  const click = d.applyEnv(
    d.bandpass(d.white(0.45, R0.fork(1)), 3200, { q: 0.7 }),
    d.expDecay(0.012, { attack: 0.0002, dur: 0.45 }),
  );
  for (let i = 0; i < n; i++) o[i] += 0.55 * click[i];
  const y = d.softClip(o, 1.8);
  d.fade(y, 0, 0.02);
  return y;
}
function makeClap(r) {
  const dur = 0.5,
    n = d.samples(dur),
    nz = d.white(dur, r),
    o = new Float32Array(n);
  const hits = [0, 0.009, 0.019, 0.028];
  for (let k = 0; k < hits.length; k++) {
    const s0 = d.samples(hits[k]);
    const last = k === hits.length - 1;
    for (let i = s0; i < n; i++) {
      const t = (i - s0) / SR;
      o[i] +=
        nz[i] *
        (last ? Math.exp(-t / 0.075) : Math.exp(-t / 0.0045)) *
        (last ? 1 : 0.8);
    }
  }
  let y = d.bandpass(o, 1250, { q: 0.75 });
  y = d.highpass(y, 450);
  y = d.peaking(y, 3800, -3, { q: 1 });
  return d.softClip(
    y.map((v) => v * 3),
    1.4,
  );
}
function makeSnare(r, pitch = 1) {
  const dur = 0.25,
    n = d.samples(dur);
  const tone = d.osc(
    "sine",
    [
      [0, 330 * pitch],
      [0.03, 190 * pitch, "exp"],
    ],
    dur,
  );
  d.applyEnv(tone, d.expDecay(0.12, { dur }));
  const nz = d.applyEnv(
    d.highpass(d.bandpass(d.white(dur, r), 2400 * pitch, { q: 0.5 }), 700),
    d.expDecay(0.16, { dur }),
  );
  const o = new Float32Array(n);
  for (let i = 0; i < n; i++) o[i] = 0.6 * tone[i] + 1.6 * nz[i];
  return d.softClip(o, 1.5);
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
  for (let i = 0; i < o.length; i++) o[i] = 1.2 * m[i] + 1.1 * nz[i];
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
      [0.012, 1, -3],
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
    o[i] = 0.6 * m[i] + 0.4 * ping[i] + 0.25 * nz[i];
  d.applyEnv(o, d.expDecay(0.9, { attack: 0.0005, dur }));
  return o;
}
function makeCrash(r) {
  const dur = 2.6;
  const m = metal(dur, 1.4);
  const out = [];
  for (let c = 0; c < 2; c++) {
    const nz = d.white(dur, r.fork(c + 1));
    const o = new Float32Array(nz.length);
    for (let i = 0; i < o.length; i++) o[i] = nz[i] + 0.7 * m[i];
    let y = d.highpass(o, 4200, { stages: 2 });
    y = d.lowpass(y, [
      [0, 14000],
      [dur, 6000, "exp"],
    ]);
    d.applyEnv(y, d.expDecay(2.2, { attack: 0.002, dur }));
    out.push(y);
  }
  return out;
}

// ---------------------------------------------------------------- synths

/** Detuned supersaw chord, stereo. */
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

/** Plucky lead: two detuned saws + sub square, filter envelope. */
const pluck = memo((midi, lenS, bright) => {
  const f = mtof(midi);
  const rel = 0.09,
    n = lenS + Math.round(rel * SR);
  const o = new Float32Array(n);
  sawAdd(o, f * Math.pow(2, -9 / 1200), n, 0.1, 0.5);
  sawAdd(o, f * Math.pow(2, 9 / 1200), n, 0.6, 0.5);
  sqAdd(o, f / 2, n, 0.3, 0.22);
  const bq = new d.Biquad("lp", 2000, 1.1);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (i % 32 === 0) {
      const t = i / SR;
      bq.set(
        Math.min(14000, 700 + f * 1.5 + bright * 4200 * Math.exp(-t / 0.14)),
        1.1,
      );
    }
    out[i] = bq.process(o[i]);
  }
  const e = gateEnv(lenS, 0.002, rel, n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    out[i] *= e[i] * (0.42 + 0.58 * Math.exp(-t / 0.22));
  }
  return out;
});

/** Rolling house bass note: 2 saws + square through a plucked lowpass. */
const bassNote = memo((midi, lenS, cut) => {
  const f = mtof(midi);
  const rel = 0.025,
    n = lenS + Math.round(rel * SR);
  const o = new Float32Array(n);
  sawAdd(o, f, n, 0, 0.55);
  sawAdd(o, f * 1.005, n, 0.5, 0.45);
  sqAdd(o, f, n, 0.25, 0.25);
  const bq = new d.Biquad("lp", 500, 0.9);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (i % 16 === 0) bq.set(140 + cut * Math.exp(-i / SR / 0.07), 1.0);
    out[i] = bq.process(o[i]);
  }
  const e = gateEnv(lenS, 0.003, rel, n);
  for (let i = 0; i < n; i++) out[i] *= e[i];
  return d.softClip(out, 1.6);
});

/** Sustained sub sine. */
const subNote = memo((midi, lenS) => {
  const n = lenS + Math.round(0.03 * SR);
  const o = new Float32Array(n),
    w = (TAU * mtof(midi)) / SR;
  const e = gateEnv(lenS, 0.01, 0.03, n);
  for (let i = 0; i < n; i++) o[i] = Math.sin(w * i) * e[i];
  return d.softClip(o, 1.3);
});

/** FM electric piano note (deep house keys). */
const epNote = memo((midi, lenS, vel) => {
  const f = mtof(midi);
  const rel = 0.22,
    n = lenS + Math.round(rel * SR);
  const o = new Float32Array(n);
  const wc = (TAU * f) / SR;
  const e = gateEnv(lenS, 0.002, rel, n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const idx =
      (0.25 + 1.9 * vel * Math.exp(-t / 0.22)) *
      (1 - Math.min(0.5, (f - 200) / 1600));
    const mod = Math.sin(wc * i + 0.3);
    const car = Math.sin(wc * i + idx * mod);
    const tine = 0.07 * vel * Math.exp(-t / 0.04) * Math.sin(wc * 7.02 * i);
    const body = 0.18 * Math.sin(wc * 2 * i) * Math.exp(-t / 0.5);
    const amp = Math.exp(-t / 1.6) * (0.55 + 0.45 * vel);
    o[i] = (car + tine + body) * amp * e[i];
  }
  return o;
});

/** FM bell (breakdown hook). */
const bellNote = memo((midi, lenS) => {
  const f = mtof(midi);
  const n = lenS + Math.round(1.6 * SR);
  const o = new Float32Array(n),
    wc = (TAU * f) / SR;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const idx = 1.1 * Math.exp(-t / 0.5) + 0.15;
    o[i] =
      (Math.sin(wc * i + idx * Math.sin(wc * 3.5 * i)) * Math.exp(-t / 0.85) +
        0.35 * Math.sin(wc * 2 * i) * Math.exp(-t / 0.35)) *
      Math.min(1, t / 0.002);
  }
  d.fade(o, 0, 0.05);
  return o;
});

/** Short square/tri pluck for the drop-2 counter arpeggio. */
const arpNote = memo((midi) => {
  const f = mtof(midi),
    n = Math.round(0.2 * SR);
  const o = new Float32Array(n);
  sqAdd(o, f, n, 0, 0.5);
  sawAdd(o, f * 1.003, n, 0.3, 0.3);
  const y = d.lowpass(
    o,
    [
      [0, 5200],
      [0.15, 900, "exp"],
    ],
    { q: 0.9 },
  );
  d.applyEnv(y, d.expDecay(0.25, { attack: 0.001, dur: 0.2 }));
  d.fade(y, 0, 0.01);
  return y;
});

// ---------------------------------------------------------------- FX

function makeRiser(r, bars, gainK) {
  const sec = (bars * BAR) / SR;
  const out = [];
  for (let c = 0; c < 2; c++) {
    const nz = d.white(sec, r.fork(40 + c));
    let y = d.bandpass(
      nz,
      [
        [0, 300],
        [sec, 9500, "exp"],
      ],
      { q: 1.6, step: 32 },
    );
    y = d.highpass(y, 200);
    d.applyEnv(y, [
      [0, 0],
      [sec * 0.97, gainK, -2.5],
      [sec, 0],
    ]);
    out.push(y);
  }
  // airy tonal swell underneath (rising fifth-stacked sines, very soft)
  const tone = new Float32Array(out[0].length);
  for (const m of [53, 60]) {
    const s = d.osc(
      "tri",
      [
        [0, mtof(m)],
        [sec, mtof(m + 12), "exp"],
      ],
      sec,
    );
    for (let i = 0; i < tone.length; i++) tone[i] += s[i] * 0.25;
  }
  d.applyEnv(tone, [
    [0, 0],
    [sec * 0.97, gainK * 0.35, -2],
    [sec, 0],
  ]);
  for (let i = 0; i < tone.length; i++) {
    out[0][i] += tone[i];
    out[1][i] += tone[i];
  }
  return out;
}
function makeDownlifter(r) {
  const sec = (2 * BAR) / SR;
  return [0, 1].map((c) => {
    const y = d.lowpass(
      d.white(sec, r.fork(60 + c)),
      [
        [0, 9000],
        [sec, 150, "exp"],
      ],
      { q: 1.2, step: 32 },
    );
    return d.applyEnv(y, [
      [0, 0],
      [0.02, 1],
      [sec, 0, 3],
    ]);
  });
}
function makeImpact(r) {
  const sec = 2.2;
  const sub = d.osc(
    "sine",
    [
      [0, 95],
      [0.7, 33, "exp"],
    ],
    sec,
  );
  d.applyEnv(sub, d.expDecay(1.3, { attack: 0.002, dur: sec }));
  const body = d.lowpass(d.brown(sec, r.fork(70)), [
    [0, 2200],
    [1.2, 120, "exp"],
  ]);
  d.applyEnv(body, d.expDecay(1.1, { attack: 0.001, dur: sec }));
  const o = new Float32Array(sub.length);
  for (let i = 0; i < o.length; i++) o[i] = sub[i] + 1.3 * body[i];
  return d.softClip(o, 1.8);
}

// ---------------------------------------------------------------- render

console.log(
  `Frontliner lobby: ${NBARS} bars @ ${BPM} BPM, F minor, loop ${(LOOP / SR).toFixed(3)} s (${LOOP} samples)`,
);
const FL = Array.from({ length: NBARS }, (_, b) => flags(b));
const r = d.rng("frontliner-lobby-music");

// kick positions (incl. a virtual continuation past the loop end so the
// sidechain pump stays periodic through the folded tail)
const kicks = [];
for (let b = 0; b < NBARS + 4; b++) {
  const f = flags(b);
  const base = b * BAR;
  if (f.kick === 1)
    for (let k = 0; k < (f.gap ? 3 : 4); k++)
      kicks.push([base + k * BEAT, b < NBARS]);
  if (f.kick === 2)
    for (let k = 0; k < 8; k++) kicks.push([base + k * (BEAT / 2), b < NBARS]);
}
const PUMP = new Float32Array(N);
{
  const att = Math.round(0.003 * SR),
    rel = Math.round(0.3 * SR);
  for (const [h] of kicks) {
    for (let i = -att; i < rel && h + i < N; i++) {
      if (h + i < 0) continue;
      const v = i < 0 ? 1 + i / att : 0.5 * (1 + Math.cos((Math.PI * i) / rel));
      if (v > PUMP[h + i]) PUMP[h + i] = v;
    }
  }
}
const duck = (bus, depth) => {
  for (const c of bus) for (let i = 0; i < N; i++) c[i] *= 1 - depth * PUMP[i];
  return bus;
};

const MASTER = stereoBus();
const SEND = stereoBus(); // reverb send
const stats = {};
const commit = (name, bus, g, send = 0) => {
  addBus(MASTER, bus, g);
  if (send) addBus(SEND, bus, g * send);
  stats[name] = [
    busRmsDb(bus),
    busRmsDb(bus, 16 * BAR, 40 * BAR),
    busRmsDb(bus, 48 * BAR, 80 * BAR),
    busRmsDb(bus, 80 * BAR, 96 * BAR),
  ].map((x) => x + d.ampToDb(g));
};

// ----- drums
{
  const kick = makeKick();
  const clap = makeClap(r.fork(1));
  const snare = makeSnare(r.fork(2));
  const hatC = [0, 1, 2].map((k) => makeHat(r.fork(10 + k), 0.045, 0.09));
  const hatO = makeHat(r.fork(13), 0.28, 0.4);
  const shaker = [0, 1].map((k) => makeShaker(r.fork(20 + k)));
  const ride = makeRide(r.fork(30));
  const crash = makeCrash(r.fork(31));
  const hr = r.fork(5);
  const DR = stereoBus();
  const KB = stereoBus();
  for (const [h, real] of kicks) if (real) put(KB, kick, h, 1);
  for (let b = 0; b < NBARS; b++) {
    const f = FL[b],
      base = b * BAR;
    for (let s = 0; s < 16; s++) {
      const pos = base + s * S16 + (s % 2 ? SWING : 0);
      if (f.hat && !(f.ohat && s % 4 === 2)) {
        const v =
          [0.55, 0.32, 0.8, 0.38][s % 4] * f.hatVel * hr.uniform(0.85, 1.1);
        put(DR, hatC[s % 3], pos, 1.35 * v, 0.18);
      }
      if (f.ohat && s % 4 === 2)
        put(DR, hatO, pos, 0.8 * hr.uniform(0.9, 1.05), -0.12);
      if (f.shaker)
        put(
          DR,
          shaker[s % 2],
          pos,
          0.4 * [0.7, 0.35, 0.55, 0.35][s % 4] * hr.uniform(0.8, 1.1),
          -0.35,
        );
      if (f.ride && s % 2 === 0)
        put(
          DR,
          ride,
          pos,
          (s % 4 === 2 ? 0.3 : 0.18) * hr.uniform(0.9, 1.05),
          0.4,
        );
    }
    if (f.clap)
      for (const s of [4, 12]) {
        put(DR, clap, base + s * S16, 0.55);
        if (f.snare) put(DR, snare, base + s * S16, 0.25);
      }
    if (FILLS.has(b))
      for (const [s, v] of [
        [12, 0.5],
        [13, 0.6],
        [14, 0.75],
        [15, 0.9],
      ])
        put(
          DR,
          makeSnare(hr.fork(s), 1 + (s - 12) * 0.04),
          base + s * S16,
          0.32 * v,
          (s - 13.5) * 0.2,
        );
  }
  // snare rolls into the drops
  for (const b0 of ROLLS) {
    const hits = [];
    for (let k = 0; k < 8; k++) {
      const step = k < 2 ? 4 : k < 4 ? 2 : k < 6 ? 1 : 0.5;
      const end = k === 7 ? 12 : 16; // last beat silent before the drop
      for (let s = 0; s < end; s += step)
        hits.push((b0 + k) * BAR + Math.round(s * S16));
    }
    const span = 8 * BAR;
    for (const h of hits) {
      const u = (h - b0 * BAR) / span;
      put(
        DR,
        makeSnare(hr.fork(h), 0.9 + 0.35 * u),
        h,
        0.08 + 0.32 * u * u,
        (hr() - 0.5) * 0.3,
      );
    }
  }
  for (const b of CRASH) put(DR, crash, b * BAR, 0.5);
  // reverse cymbal into section starts
  {
    const rc = crash.map((c) => d.reverse(c));
    const take = Math.round(1.5 * SR);
    const seg = rc.map((c) => {
      const o = c.slice(c.length - take);
      d.fade(o, 0.4, 0.004);
      return o;
    });
    for (const b of REVCYM) put(DR, seg, b * BAR - take, 0.35);
  }
  addBus(DR, KB, 1);
  stats.kickOnly = [
    busRmsDb(KB),
    busRmsDb(KB, 16 * BAR, 40 * BAR),
    busRmsDb(KB, 48 * BAR, 80 * BAR),
    -Infinity,
  ];
  // intro/outro drum lowpass (identical cutoff at both ends of the loop)
  const lp = auto([
    [0, 1800],
    [8, 18000, "exp"],
    [148, 18000],
    [156, 1800, "exp"],
  ]);
  const DRF = filtBus(DR, "lp", lp, { q: 0.8 });
  // reverb send only for clap/snare area: send the drum bus band-limited lightly
  commit("drums", DRF, 1.0, 0.07);
  lap("drums");
}

// ----- bass (sub + rolling saw bass), sidechained hard
{
  const B = stereoBus();
  const DEEP = [
    [3, 2, 0],
    [6, 1, 0],
    [7, 1, 12],
    [10, 2, 0],
    [13, 1, 0],
    [14, 2, 7],
  ];
  const ROLL = [
    [2, 2, 0],
    [6, 2, 0],
    [10, 2, 0],
    [14, 1, 12],
    [15, 1, 0],
  ];
  for (let b = 0; b < NBARS; b++) {
    const f = FL[b],
      base = b * BAR,
      c = CH[chordAt(b)];
    if (f.sub)
      put(
        B,
        subNote(subMidi(c.bass), (f.gap ? 3 * BEAT : BAR) - 400),
        base,
        0.62,
      );
    if (f.bass) {
      const pat = f.bass === "deep" ? DEEP : ROLL;
      const cut = f.bass === "deep" ? 900 : 1700;
      for (const [s, l, iv] of pat)
        if (!(f.gap && s >= 12))
          put(
            B,
            bassNote(c.bass + iv, l * S16 - 300, cut),
            base + s * S16,
            f.bass === "deep" ? 0.3 : 0.32,
          );
    }
  }
  // builds: open the bass filter as the riser climbs
  const lp = auto([
    [0, 20000],
    [40, 500],
    [46, 6000, "exp"],
    [48, 20000],
    [96, 500],
    [102, 6000, "exp"],
    [104, 20000],
  ]);
  let BF = filtBus(B, "lp", lp, { q: 0.9 });
  BF = filtBus(BF, "hp", 28, { q: 0.7 });
  duck(BF, 0.88);
  commit("bass", BF, 1.0, 0);
  lap("bass");
}

// ----- pad (soft supersaw, slow attack)
{
  const P = stereoBus();
  for (let b = 0; b < NBARS; b++) {
    if (!FL[b].pad) continue;
    const c = CH[chordAt(b)];
    const notes = [...c.v, c.bass + 12].join(",");
    put(P, supersaw("pad", notes, BAR, 5, 0.12, 0.8, 0.35, 0.9, 7), b * BAR, 1);
  }
  const lp = auto([
    [0, 500],
    [16, 2200, "exp"],
    [40, 2200],
    [80, 1600],
    [96, 2600],
    [104, 2600],
    [136, 2200],
    [144, 2200],
    [156, 500, "exp"],
  ]);
  let PF = filtBus(P, "lp", lp, { q: 0.6, stages: 2 });
  PF = filtBus(PF, "hp", 160);
  duck(PF, 0.55);
  scaleBus(
    PF,
    auto([
      [0, 1],
      [16, 1],
      [16.5, 0.72],
      [40, 0.72],
      [41, 1],
      [80, 1],
      [80.5, 1.25],
      [95.5, 1.25],
      [96, 1],
    ]),
  );
  commit("pad", PF, 0.42, 0.35);
  lap("pad");
}

// ----- keys: FM electric piano (deep-house stabs / breakdown chords)
{
  const K = stereoBus();
  const STAB = [
    [
      [3, 3],
      [6, 4],
      [12, 2],
    ],
    [
      [2, 2],
      [6, 2],
      [10, 4],
      [14, 2],
    ],
  ];
  const kr = r.fork(80);
  for (let b = 0; b < NBARS; b++) {
    const f = FL[b];
    if (!f.keys) continue;
    const c = CH[chordAt(b)],
      base = b * BAR;
    if (f.keys === "stab") {
      for (const [s, l] of STAB[b % 2]) {
        const vel = s === 3 || s === 2 ? 0.8 : 0.6;
        c.v.forEach((m, k) =>
          put(
            K,
            epNote(m, l * S16 - 500, Math.round(vel * 10) / 10),
            base + s * S16 + k * 60,
            0.3,
            (k - 1.5) * 0.25,
          ),
        );
      }
    } else {
      // breakdown: rolled chord on 1, re-strike on the "and" of 3
      const notes = [c.bass + 12, ...c.v];
      for (const [s, l, vel] of [
        [0, 10, 0.8],
        [10, 6, 0.55],
      ])
        notes.forEach((m, k) =>
          put(
            K,
            epNote(m, l * S16, vel),
            base + s * S16 + k * Math.round(0.018 * SR) + kr.int(0, 80),
            0.3,
            (k - 2) * 0.22,
          ),
        );
    }
  }
  // gentle stereo tremolo
  const [L, R] = K;
  for (let i = 0; i < N; i++) {
    const m = 0.12 * Math.sin((TAU * 4.2 * i) / SR);
    L[i] *= 1 + m;
    R[i] *= 1 - m;
  }
  scaleBus(
    K,
    auto([
      [80, 1],
      [80.25, 1.2],
      [95.75, 1.2],
      [96, 1],
    ]),
  );
  let KF = filtBus(K, "hp", 140);
  KF = filtBus(KF, "lp", 5500);
  duck(KF, 0.35);
  commit("keys", KF, 0.55, 0.35);
  lap("keys");
}

// ----- supersaw chords (builds + drops), pumping
{
  const Sw = stereoBus();
  for (let b = 0; b < NBARS; b++) {
    const f = FL[b];
    if (!f.saw) continue;
    const c = CH[chordAt(b)];
    const big = inR(b, 104, 136);
    const notes = [...c.v, c.v[c.v.length - 1] + 12, c.bass + 12];
    put(
      Sw,
      supersaw("saw", notes.join(","), BAR - 600, 7, 0.24, 1, 0.004, 0.12, 3),
      b * BAR,
      1,
    );
    if (big)
      put(
        Sw,
        supersaw(
          "saw2",
          c.v.map((m) => m + 12).join(","),
          BAR - 600,
          5,
          0.3,
          1,
          0.004,
          0.12,
          4,
        ),
        b * BAR,
        0.4,
      );
  }
  const lp = auto([
    [40, 350],
    [47.75, 5200, "exp"],
    [48, 7500],
    [80, 7500],
    [96, 350],
    [103.75, 5200, "exp"],
    [104, 8500],
    [136, 8500],
    [140, 900, "exp"],
  ]);
  let SF = filtBus(Sw, "lp", lp, { q: 0.75, stages: 2 });
  SF = filtBus(SF, "hp", 170);
  SF = SF.map((c) => d.peaking(c, 3200, -2.5, { q: 0.9 }));
  duck(SF, 0.84);
  commit("supersaw", SF, 0.7, 0.18);
  lap("supersaw");
}

// ----- lead hook (+ ping-pong delay), counter arp, breakdown bell
{
  const Ld = stereoBus();
  const Bl = stereoBus();
  const Ar = stereoBus();
  const phraseStart = (b) => {
    for (const s of [32, 48, 56, 64, 72, 88, 96, 104, 112, 120, 128])
      if (b >= s && b < s + 8) return s;
    return null;
  };
  for (let b = 0; b < NBARS; b++) {
    const f = FL[b],
      base = b * BAR;
    const ps = phraseStart(b);
    const bar = ps !== null ? HOOK[(b - ps) % 8] : null;
    if (f.lead && bar)
      for (const [s, m, l] of bar) {
        const len = l * S16 - 700;
        put(Ld, pluck(m, len, 1), base + s * S16, 0.5);
        if (f.lead === "drop2")
          put(Ld, pluck(m + 12, len, 0.6), base + s * S16, 0.17);
      }
    if (f.bell && bar)
      for (const [s, m, l] of bar)
        put(Bl, bellNote(m, l * S16), base + s * S16, 0.35, 0);
    if (f.arp) {
      const c = CH[chordAt(b)];
      const tones = [...c.v].sort((a, z) => a - z).map((m) => m + 12);
      const PAT = [0, 1, 2, 3, 1, 2, 3, 2, 0, 1, 2, 3, 1, 3, 2, 1];
      for (let s = 0; s < 16; s++)
        put(
          Ar,
          arpNote(tones[PAT[s]]),
          base + s * S16 + (s % 2 ? SWING : 0),
          s % 4 === 0 ? 0.3 : 0.22,
          s % 2 ? 0.45 : -0.45,
        );
    }
  }
  // lead filter: muffled teaser in the verse, opening through build 2
  const lp = auto([
    [32, 1100],
    [40, 2400, "exp"],
    [48, 16000],
    [96, 900],
    [104, 16000, "exp"],
  ]);
  let LF = filtBus(Ld, "lp", lp, { q: 0.7 });
  LF = filtBus(LF, "hp", 220);
  LF = LF.map((c) => d.peaking(c, 3000, -2, { q: 1 }));
  // ping-pong dotted-eighth delay
  {
    const D = 3 * S16,
      fb = 0.38,
      mixA = 0.28;
    const [L, R] = LF;
    const lineL = new Float32Array(N),
      lineR = new Float32Array(N);
    let lpL = 0,
      lpR = 0,
      hpL = 0,
      hpR = 0;
    const a = Math.exp((-TAU * 3500) / SR),
      ah = Math.exp((-TAU * 300) / SR);
    for (let i = 0; i < N; i++) {
      const yL = i >= D ? lineL[i - D] : 0,
        yR = i >= D ? lineR[i - D] : 0;
      lpL = (1 - a) * yL + a * lpL;
      lpR = (1 - a) * yR + a * lpR;
      hpL = (1 - ah) * lpL + ah * hpL;
      hpR = (1 - ah) * lpR + ah * hpR;
      const dL = lpL - hpL,
        dR = lpR - hpR;
      lineL[i] = 0.5 * (L[i] + R[i]) + fb * dR;
      lineR[i] = fb * dL;
      L[i] += mixA * dL;
      R[i] += mixA * dR;
    }
  }
  duck(LF, 0.35);
  commit("lead", LF, 1.5, 0.22);
  let BF = filtBus(Bl, "hp", 300);
  BF = filtBus(BF, "lp", 6000);
  commit("bell", BF, 0.62, 0.55);
  let AF = filtBus(Ar, "hp", 400);
  duck(AF, 0.4);
  commit("arp", AF, 0.65, 0.3);
  lap("lead / bell / arp");
}

// ----- FX: risers, downlifters, impacts
{
  const FX = stereoBus();
  for (const [b, bars, g] of RISERS)
    put(FX, makeRiser(r.fork(100 + b), bars, g), b * BAR, 0.35);
  const dl = makeDownlifter(r.fork(200));
  for (const b of DOWNLIFT) put(FX, dl, b * BAR, 0.22);
  const imp = makeImpact(r.fork(300));
  for (const [b, g] of IMPACT) put(FX, imp, b * BAR, 0.6 * g);
  const FF = filtBus(FX, "peak", 3500, { gain: -3, q: 0.8 });
  commit("fx", FF, 1.0, 0.3);
  lap("fx");
}

// ----- reverb return (block convolution)
{
  const ir = d.makeIR({
    dur: 3,
    t60: 2.3,
    preDelay: 0.022,
    bright: 6500,
    dark: 1400,
    hp: 250,
    early: 12,
    earlySpread: 0.06,
    seed: 21,
  });
  const block = 1 << 16;
  const send = filtBus(SEND, "hp", 220);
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
  duck(ret, 0.45);
  commit("reverb", ret, 1.0, 0);
  lap("reverb");
}

// ---------------------------------------------------------------- fold + master

// fold the tail rendered past the loop end into the start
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

// circular padding so stateful master processing is continuous at the seam
const PAD = 2 * SR;
const ext = loop.map((c) => {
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
/** Gated integrated loudness of [a, b) from pre-K-weighted channels. */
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

// master EQ: sub cleanup, a little air, presence dip against fatigue
let M = ext.map((c) => d.filter(c, "hp", 26, { q: 0.7, stages: 2 }));
M = M.map((c) => d.peaking(c, 3600, -1.5, { q: 0.7 }));
M = M.map((c) => d.highShelf(c, 11000, 1, { q: 0.7 }));
// bring the bus to ~-19 LUFS before the glue compressor
{
  const l0 = quickLufs(unpad(M));
  d.gain(M, -19 - l0);
}
const gl = glue(M, { thr: -13, ratio: 2, att: 0.015, rel: 0.2 });
M = gl.sound;
lap(
  `master EQ + glue (GR max ${gl.grMax.toFixed(1)} dB, avg ${gl.grAvg.toFixed(2)} dB)`,
);

let final,
  gainDb = 0;
for (let it = 0; it < 4; it++) {
  const pre = M.map((c) => c.slice());
  d.gain(pre, gainDb);
  const lim = d.limit(pre, {
    ceilingDb: CEIL - 0.05,
    lookahead: 0.002,
    release: 0.09,
  });
  final = unpad(lim);
  const l = quickLufs(final);
  lap(
    `limiter pass ${it + 1}: ${l.toFixed(2)} LUFS (gain ${gainDb.toFixed(2)} dB)`,
  );
  if (Math.abs(TARGET - l) < 0.1) break;
  gainDb += TARGET - l;
}

// ---------------------------------------------------------------- report

const rep = d.loudness(final);
console.log(
  `\nMASTER  ${(rep.duration / 60) | 0}:${(rep.duration % 60).toFixed(2).padStart(5, "0")}  ${rep.lufs.toFixed(2)} LUFS  TP ${rep.truePeakDb.toFixed(2)} dBTP  peak ${rep.peakDb.toFixed(2)} dBFS  Mmax ${rep.momentary.toFixed(1)}  RMS ${rep.rmsDb.toFixed(1)}`,
);
console.log(
  `tail folded into start: ${tailEnergy.toFixed(1)} dBFS RMS (first second past the loop end)`,
);
console.log(
  "bus levels (RMS dBFS before master gain): whole / verse / drop 1 / breakdown",
);
for (const [k, v] of Object.entries(stats))
  console.log(
    `  ${k.padEnd(10)} ${v.map((x) => x.toFixed(1).padStart(7)).join("")}`,
  );

const mono = new Float32Array(LOOP);
for (let i = 0; i < LOOP; i++) mono[i] = 0.5 * (final[0][i] + final[1][i]);
const BANDS = [
  ["sub<60", (x) => d.lowpass(x, 60, { stages: 2 })],
  [
    "60-250",
    (x) => d.lowpass(d.highpass(x, 60, { stages: 2 }), 250, { stages: 2 }),
  ],
  [
    "250-2k",
    (x) => d.lowpass(d.highpass(x, 250, { stages: 2 }), 2000, { stages: 2 }),
  ],
  [
    "2k-5k",
    (x) => d.lowpass(d.highpass(x, 2000, { stages: 2 }), 5000, { stages: 2 }),
  ],
  ["5k+", (x) => d.highpass(x, 5000, { stages: 2 })],
];
const bandSig = BANDS.map(([, f]) => f(mono));
const kwF = final.map(kWeight);
const bandDb = (a, b) =>
  bandSig.map((s) => {
    let e = 0;
    for (let i = a; i < b; i++) e += s[i] * s[i];
    return 10 * Math.log10(e / (b - a) + 1e-20);
  });
const fmtT = (smp) => {
  const t = smp / SR;
  return `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`;
};
console.log(`\nSECTION MAP (F minor, ${BPM} BPM; band energy dBFS RMS)`);
console.log(
  `${"section".padEnd(16)} ${"bars".padEnd(8)} ${"time".padEnd(14)} ${"LUFS".padStart(6)}  ` +
    BANDS.map(([n]) => n.padStart(7)).join(""),
);
const sectionRows = [];
for (const s of SECTIONS) {
  const a = s.start * BAR,
    b = (s.start + s.len) * BAR;
  const l = lufsRange(kwF, a, b);
  const bd = bandDb(a, b);
  sectionRows.push({ ...s, lufs: l, bands: bd, t0: fmtT(a), t1: fmtT(b) });
  console.log(
    `${s.name.padEnd(16)} ${`${s.start + 1}-${s.start + s.len}`.padEnd(8)} ${`${fmtT(a)}-${fmtT(b)}`.padEnd(14)} ${l.toFixed(1).padStart(6)}  ` +
      bd.map((x) => x.toFixed(1).padStart(7)).join(""),
  );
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
    `  bands first  ${first.map((x) => x.toFixed(1).padStart(7)).join("")}`,
  );
  console.log(
    `  bands last   ${last.map((x) => x.toFixed(1).padStart(7)).join("")}`,
  );
  for (let c = 0; c < 2; c++) {
    const x = final[c];
    const jump = Math.abs(x[0] - x[LOOP - 1]);
    const diffs = new Float32Array(LOOP - 1);
    for (let i = 1; i < LOOP; i++) diffs[i - 1] = Math.abs(x[i] - x[i - 1]);
    const sorted = diffs.slice().sort();
    const p50 = sorted[Math.floor(sorted.length * 0.5)],
      p999 = sorted[Math.floor(sorted.length * 0.999)];
    // local neighbourhood around the seam (last/first 50 ms)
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
  const back = d.decode(OUT, join(tmpdir(), "frontliner-lobby.decoded.wav"));
  const br = d.loudness(back.sound);
  console.log(
    `m4a: ${OUT}  ${(sz / 1048576).toFixed(2)} MB  decoded ${br.duration.toFixed(3)} s  ${br.lufs.toFixed(2)} LUFS  TP ${br.truePeakDb.toFixed(2)} dBTP`,
  );
}
lap("done");
