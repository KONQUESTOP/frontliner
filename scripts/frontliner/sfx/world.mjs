// Frontliner world, build, alert and UI sounds plus ambience loops.
//
//   export PATH=$HOME/.local/node/bin:$PATH
//   node scripts/frontliner/sfx/world.mjs                    # render all
//   node scripts/frontliner/sfx/world.mjs --only spawn,click --verify
//   node scripts/frontliner/sfx/world.mjs --list
//   node scripts/frontliner/sfx/world.mjs --out /tmp/sfx --wav-dir /tmp/wav
//
// Every sound here is synthesized from code in ./dsp.mjs (noise, oscillators,
// filters, modal resonators, synthetic reverb). No recorded audio is used.
//
// The default export is an array of definitions in run.mjs's format, plus two
// extra fields this script's own pipeline understands:
//   loop: true   ambience loop. The render returns exactly one period that is
//                already seamless (beds crossfaded, events and reverb tails
//                wrapped around), so the pipeline skips the edge fades and
//                DC-blocks it circularly. run.mjs would fade the ends, which
//                puts a 16 ms dip in the loop; render loops with this script.
//   short: true  measured over a full 400 ms momentary window (the sound is
//                padded with silence for measurement only), so 50 ms clicks
//                are not over-attenuated by being averaged over 50 ms.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as d from "./dsp.mjs";

const {
  SR,
  osc,
  white,
  pink,
  brown,
  lowpass,
  highpass,
  bandpass,
  peaking,
  softClip,
  applyEnv,
  expDecay,
  adsr,
  mix,
  mixInto,
  modal,
  modes,
  crackle,
  reverb,
  makeIR,
  toMono,
  distance,
  normalizePeak,
  buffer,
  samples,
  clamp,
} = d;
const TAU = Math.PI * 2;

// ------------------------------------------------------------------ helpers

/** Crop or pad a sound to `dur` seconds with a release fade at the end. */
function fit(s, dur, fadeOut = 0.12) {
  const c = d.chans(s),
    n = samples(dur);
  const out = c.map((ch) => {
    const o = new Float32Array(n);
    o.set(ch.subarray(0, Math.min(n, ch.length)));
    return o;
  });
  d.fade(out, 0, fadeOut);
  return s instanceof Float32Array ? out[0] : out;
}

/** Short noise exciter: harder => shorter and brighter. */
function exciter(r, hard = 0.6, { len } = {}) {
  const L = len ?? 0.0004 + (1 - hard) * 0.006;
  const x = white(L + 0.002, r);
  const lp = lowpass(x, 1500 + hard * 14000);
  return applyEnv(lp, expDecay(L * 0.7, { dur: L + 0.002 }));
}

/** A struck object (modal bank) normalized to peak 1. */
function strike(
  r,
  f0,
  preset,
  {
    t60 = 0.4,
    damping = 0.6,
    tilt = 0.75,
    hard = 0.6,
    dur,
    detune = 0.02,
  } = {},
) {
  const m = modes(f0, preset, { t60, damping, tilt, detune, r });
  const y = modal(exciter(r, hard), m, { dur: dur ?? t60 + 0.02 });
  return normalizePeak(y, 0);
}

/** Low body thud: pitch-dropping sine + lowpassed noise slap, peak 1. */
function thud(
  r,
  f0,
  f1,
  dur,
  { noise = 0.6, noiseLp = 600, drive = 1.5 } = {},
) {
  const body = applyEnv(
    osc(
      "sine",
      [
        [0, f0],
        [dur * 0.6, f1, "exp"],
      ],
      dur,
    ),
    expDecay(dur * 0.8, { attack: 0.002, dur }),
  );
  const slap = applyEnv(
    lowpass(brown(dur, r), noiseLp, { stages: 2 }),
    expDecay(dur * 0.35, { attack: 0.001, dur }),
  );
  normalizePeak(slap, 0);
  const y = mix([
    { sig: body },
    { sig: slap, gain: 20 * Math.log10(noise + 1e-6) },
  ]);
  return normalizePeak(softClip(y, drive), 0);
}

/** Band-limited noise burst with an envelope, peak 1. */
function hiss(r, dur, lo, hi, env, { kind = "white" } = {}) {
  const src = kind === "pink" ? pink(dur, r) : white(dur, r);
  const y = applyEnv(
    lowpass(highpass(src, lo, { stages: 2 }), hi, { stages: 2 }),
    env,
  );
  return normalizePeak(y, 0);
}

/** Two-way radio voice-band chain with mild overdrive. */
function radio(buf, { lo = 380, hi = 3000, drive = 2.5 } = {}) {
  let y = highpass(buf, lo, { stages: 2 });
  y = lowpass(y, hi, { stages: 2 });
  y = peaking(y, 1600, 4, { q: 1 });
  return softClip(y, drive);
}

/** Radio static: band-limited hiss plus crackle, length `dur`. */
function staticNoise(r, dur, { crack = 60 } = {}) {
  const h = bandpass(white(dur, r), 1800, { q: 0.5 });
  const c = crackle(dur, {
    rate: crack,
    freq: [900, 5000],
    q: 2,
    grain: [0.001, 0.006],
    power: 3,
    r,
  });
  normalizePeak(c, 0);
  return mix([{ sig: normalizePeak(h, 0) }, { sig: c, gain: -6 }]);
}

/** Radio key-up/key-off squelch "chk": a 15-40 ms burst of static. */
function squelch(r, len = 0.03) {
  const n = staticNoise(r, len + 0.01, { crack: 400 });
  const env = d.curve(
    [
      [0, 0],
      [0.001, 1],
      [len * 0.6, 0.7],
      [len, 0, 3],
    ],
    n.length,
  );
  return normalizePeak(radio(applyEnv(n, env), { drive: 4 }), 0);
}

/** Frequency curve with delayed vibrato, a small scoop into the note and jitter. */
function voiceFreq(
  r,
  f,
  dur,
  {
    vib = 0.006,
    vibHz = 5.4,
    vibDelay = 0.25,
    scoop = 0.03,
    scoopT = 0.06,
    jitter = 0.002,
  } = {},
) {
  const n = samples(dur),
    out = new Float32Array(n);
  const ph = r() * TAU;
  let j = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const v =
      vib * clamp((t - vibDelay) / 0.3, 0, 1) * Math.sin(TAU * vibHz * t + ph);
    const sc = 1 - scoop * Math.exp(-t / scoopT);
    j += 0.002 * (r.bi() * jitter * 50 - j);
    out[i] = f * (1 + v + j) * sc;
  }
  return out;
}

/**
 * Brass-like voice: three detuned band-limited saws whose lowpass cutoff
 * follows the amplitude (brass gets brighter as it gets louder), plus a
 * breath-noise attack. Returns mono, peak 1.
 */
function brass(
  r,
  f,
  dur,
  {
    a = 0.05,
    rel = 0.25,
    s = 0.85,
    bright = 6,
    floor = 350,
    vib = 0.005,
    drive = 1.8,
    formant = 1100,
  } = {},
) {
  const env = adsr({ a, d: 0.12, s, r: rel, dur, curve: 3 });
  const voices = [];
  for (const cents of [-7, 0, 6]) {
    const fq = voiceFreq(r, f * Math.pow(2, cents / 1200), dur, {
      vib,
      scoop: 0.025,
    });
    voices.push({
      sig: osc("saw", fq, dur, { phase: r() }),
      gain: cents ? -4 : 0,
    });
  }
  const raw = mix(voices, { dur });
  const cutoff = new Float32Array(env.length);
  for (let i = 0; i < env.length; i++)
    cutoff[i] = floor + f * bright * env[i] * env[i];
  let y = lowpass(raw, cutoff, { q: 0.9, stages: 2 });
  y = peaking(y, formant, 5, { q: 1.2 });
  applyEnv(y, env);
  const breath = applyEnv(
    bandpass(white(dur, r), formant * 1.5, { q: 0.8 }),
    d.curve(
      [
        [0, 0],
        [a * 0.6, 0.25],
        [a + 0.1, 0.05],
        [dur, 0.03],
      ],
      env.length,
    ),
  );
  y = mix([{ sig: normalizePeak(y, 0) }, { sig: breath, gain: -8 }]);
  return normalizePeak(softClip(y, drive), 0);
}

/**
 * Ship / air horn: low reed-like pulse (rich harmonics, "blat") with a
 * second horn slightly detuned for beating, formant at the bell resonance.
 */
function horn(
  r,
  f,
  dur,
  { beat = 0.7, a = 0.12, rel = 0.3, drive = 3, bell = 380, second = 1 } = {},
) {
  const env = adsr({ a, d: 0.15, s: 0.9, r: rel, dur, curve: 3 });
  const f1 = voiceFreq(r, f, dur, {
    vib: 0.0015,
    vibHz: 3.1,
    vibDelay: 0.1,
    scoop: 0.06,
    scoopT: 0.08,
    jitter: 0.003,
  });
  const f2 = voiceFreq(r, f * second + beat, dur, {
    vib: 0.0015,
    vibHz: 2.7,
    vibDelay: 0.1,
    scoop: 0.07,
    scoopT: 0.1,
    jitter: 0.003,
  });
  const raw = mix([
    { sig: osc("square", f1, dur, { pw: 0.32 }) },
    { sig: osc("saw", f1, dur, { phase: 0.3 }), gain: -3 },
    { sig: osc("square", f2, dur, { pw: 0.36, phase: 0.5 }), gain: -1.5 },
  ]);
  let y = lowpass(raw, f * 14, { q: 0.8, stages: 2 });
  y = peaking(y, bell, 7, { q: 1.4 });
  y = peaking(y, bell * 2.6, 3, { q: 2 });
  applyEnv(y, env);
  y = softClip(normalizePeak(y, 0), drive);
  const air = applyEnv(
    bandpass(pink(dur, r), bell * 2, { q: 0.7 }),
    d.curve(
      [
        [0, 0],
        [a, 0.4],
        [a + 0.2, 0.12],
        [dur - rel, 0.1],
        [dur, 0],
      ],
      env.length,
    ),
  );
  return normalizePeak(mix([{ sig: y }, { sig: air, gain: -12 }]), 0);
}

/** Outdoor IR presets. */
const IR = {
  yard: () =>
    makeIR({
      dur: 0.9,
      t60: 0.6,
      preDelay: 0.008,
      earlySpread: 0.05,
      bright: 7000,
      dark: 1500,
      seed: 21,
    }),
  street: () =>
    makeIR({
      dur: 2.2,
      t60: 1.6,
      preDelay: 0.02,
      earlySpread: 0.18,
      early: 14,
      bright: 6000,
      dark: 900,
      seed: 22,
    }),
  harbor: () =>
    makeIR({
      dur: 3.0,
      t60: 2.4,
      preDelay: 0.03,
      earlySpread: 0.3,
      early: 16,
      earlyGain: 1.1,
      bright: 5000,
      dark: 700,
      seed: 23,
    }),
  valley: () =>
    makeIR({
      dur: 3.2,
      t60: 2.8,
      preDelay: 0.04,
      earlySpread: 0.35,
      early: 18,
      earlyGain: 1.0,
      bright: 4500,
      dark: 600,
      seed: 24,
    }),
  hall: () =>
    makeIR({
      dur: 2.6,
      t60: 2.0,
      preDelay: 0.022,
      earlySpread: 0.09,
      early: 12,
      bright: 8000,
      dark: 1800,
      seed: 25,
    }),
  bunker: () =>
    makeIR({
      dur: 1.8,
      t60: 1.3,
      preDelay: 0.01,
      earlySpread: 0.05,
      early: 14,
      earlyGain: 1.2,
      bright: 3500,
      dark: 900,
      seed: 26,
    }),
  shed: () =>
    makeIR({
      dur: 2.2,
      t60: 1.6,
      preDelay: 0.015,
      earlySpread: 0.08,
      early: 14,
      earlyGain: 1.0,
      bright: 6000,
      dark: 1200,
      seed: 27,
    }),
};

const monoVerb = (s, opts) => toMono(reverb(s, opts));

// ------------------------------------------------------------------ alerts

function nukeWarning({ r }) {
  // Two-chamber rotating siren: the rotor spins up (pitch rises fast, then
  // levels off), holds, then coasts down. The two chambers sit a minor
  // third apart; the horn rotating toward and away from the listener swings
  // level and brightness. Heard from a few hundred metres across a city.
  const dur = 2.7;
  const pitch = d.curve(
    [
      [0, 140],
      [0.85, 520, 3.2],
      [1.5, 540],
      [2.7, 230, 1.6],
    ],
    samples(dur),
  );
  for (let i = 0; i < pitch.length; i++)
    pitch[i] *= 1 + 0.004 * Math.sin(TAU * 6.3 * (i / SR));
  const p2 = pitch.map((f) => f * 1.2);
  const chamber = (f, pw) =>
    mix([
      { sig: osc("square", f, dur, { pw }) },
      { sig: osc("saw", f, dur, { phase: 0.25 }), gain: -6 },
    ]);
  let tone = mix([
    { sig: chamber(pitch, 0.42) },
    { sig: chamber(p2, 0.38), gain: -2 },
  ]);
  // ports chop the air stream: rounded pulses, slight air turbulence
  tone = lowpass(tone, (t, i) => pitch[i] * 6 + 600, { q: 0.7, stages: 2 });
  const rot = (t) => 0.62 + 0.38 * Math.cos(TAU * 0.42 * t + 0.6);
  const n = tone.length;
  for (let i = 0; i < n; i++) tone[i] *= rot(i / SR);
  tone = lowpass(tone, (t) => 1800 + 3500 * rot(t));
  const env = d.curve(
    [
      [0, 0],
      [0.25, 0.75, 2],
      [0.85, 1],
      [1.6, 1],
      [2.6, 0.18, 1.5],
      [2.7, 0],
    ],
    n,
  );
  applyEnv(tone, env);
  const air = applyEnv(
    bandpass(pink(dur, r), (t, i) => pitch[i] * 2.2, { q: 2 }),
    env,
  );
  normalizePeak(tone, 0);
  let y = mix([{ sig: tone }, { sig: normalizePeak(air, 0), gain: -14 }]);
  y = softClip(y, 1.6);
  y = distance(y, 450, { ref: 60 });
  // city block slap-back plus open-air tail
  const slap = d.delay(y, 0.31, {
    feedback: 0.25,
    mix: 0.35,
    damp: 2500,
    maxTail: 1,
  });
  const wet = reverb(slap, { ir: IR.valley(), mix: 0.55, dry: 1 });
  return fit(d.width(wet, 1.2), 3.1, 0.45);
}

// ------------------------------------------------------------------ ships

function transportShip({ r }) {
  const dur = 1.55;
  const h = horn(r, 102, dur, {
    beat: 0.8,
    a: 0.14,
    rel: 0.35,
    drive: 2.6,
    bell: 330,
  });
  let y = distance(h, 220, { ref: 60 });
  const wash = applyEnv(
    lowpass(bandpass(brown(2.6, r.fork(2)), 420, { q: 0.6 }), 1200),
    (t) => 0.35 + 0.45 * Math.sin(TAU * 0.7 * t + 1) ** 2,
  );
  const lap = crackle(2.6, {
    rate: 18,
    freq: [250, 900],
    q: 4,
    grain: [0.01, 0.04],
    power: 2,
    r: r.fork(3),
  });
  normalizePeak(wash, 0);
  normalizePeak(lap, 0);
  const water = mix([{ sig: wash }, { sig: lap, gain: -10 }]);
  applyEnv(
    water,
    d.curve(
      [
        [0, 0],
        [0.3, 1],
        [2.6, 0.4],
      ],
      water.length,
    ),
  );
  const dry = mix([{ sig: y }, { sig: water, gain: -17 }]);
  const wet = reverb(dry, { ir: IR.harbor(), mix: 0.5 });
  return fit(wet, 2.5, 0.5);
}

// ------------------------------------------------------------------ builds

function buildCity({ r }) {
  // Hammer on steel plate x3, then a wood-frame knock and a short drill burst.
  const L = [];
  [0, 0.17, 0.33].forEach((t, k) => {
    L.push({
      sig: strike(r, r.vary(1250, 0.06), "bar", {
        t60: 0.32,
        hard: 0.85,
        damping: 0.7,
      }),
      at: t,
      gain: -k * 1.5,
    });
    L.push({
      sig: thud(r, 260, 160, 0.06, { noise: 0.8, noiseLp: 2500 }),
      at: t,
      gain: -9,
    });
  });
  L.push({
    sig: strike(r, 190, "wood", { t60: 0.12, hard: 0.5 }),
    at: 0.52,
    gain: -3,
  });
  L.push({
    sig: thud(r, 120, 70, 0.14, { noise: 1, noiseLp: 900 }),
    at: 0.52,
    gain: -5,
  });
  // drill: motor whine + grinding noise, ramps up and stops
  const dd = 0.3;
  const mf = d.curve(
    [
      [0, 90],
      [0.08, 210, 3],
      [dd, 220],
    ],
    samples(dd),
  );
  const motor = lowpass(osc("saw", mf, dd), 1800);
  const grind = bandpass(white(dd, r), 2600, { q: 0.8 });
  const drill = mix([
    { sig: normalizePeak(motor, 0) },
    { sig: normalizePeak(grind, 0), gain: -9 },
  ]);
  for (let i = 0; i < drill.length; i++)
    drill[i] *= 0.75 + 0.25 * Math.sin(TAU * 38 * (i / SR));
  applyEnv(drill, adsr({ a: 0.03, d: 0.05, s: 0.9, r: 0.06, dur: dd }));
  L.push({ sig: drill, at: 0.66, gain: -10 });
  const dry = mix(L);
  return fit(monoVerb(dry, { ir: IR.yard(), mix: 0.35 }), 1.1, 0.12);
}

function buildPort({ r }) {
  const dur = 1.3;
  const out = buffer(dur);
  // Chain paying out: dense link clinks that speed up then stop with a drop.
  let t = 0.02;
  let k = 0;
  while (t < 0.62) {
    const f = r.uniform(1400, 2800);
    const s = strike(r, f, "tube", {
      t60: r.uniform(0.04, 0.09),
      hard: 0.9,
      damping: 0.4,
      tilt: 0.8,
    });
    mixInto(out, s, t, -6 - r.uniform(0, 6) + Math.min(4, k * 0.2));
    // links dragging over each other
    t += r.uniform(0.012, 0.035) * (1 - 0.4 * (t / 0.62));
    k++;
  }
  const rattle = crackle(0.65, {
    rate: 260,
    freq: [2500, 7000],
    q: 6,
    grain: [0.001, 0.004],
    power: 2,
    r,
  });
  mixInto(out, normalizePeak(rattle, 0), 0.02, -12);
  // chain lands on the iron bollard / deck
  mixInto(out, strike(r, 420, "hull", { t60: 0.35, hard: 0.7 }), 0.64, -3);
  mixInto(out, thud(r, 110, 60, 0.18, { noise: 1 }), 0.64, -5);
  // two knocks on hollow wooden pier planks
  mixInto(out, strike(r, 150, "wood", { t60: 0.16, hard: 0.55 }), 0.8, -4);
  mixInto(out, thud(r, 140, 80, 0.12, { noise: 1, noiseLp: 1200 }), 0.8, -6);
  mixInto(out, strike(r, 172, "wood", { t60: 0.14, hard: 0.55 }), 0.95, -6);
  mixInto(out, thud(r, 150, 85, 0.1, { noise: 1, noiseLp: 1200 }), 0.95, -8);
  // water lapping against piles
  const lap = applyEnv(
    lowpass(bandpass(brown(dur, r), 500, { q: 0.7 }), 1400),
    d.curve(
      [
        [0, 0.3],
        [0.5, 0.5],
        [0.75, 1],
        [1.0, 0.6],
        [1.3, 0.2],
      ],
      samples(dur),
    ),
  );
  mixInto(out, normalizePeak(lap, 0), 0, -18);
  const plop = crackle(dur, {
    rate: 10,
    freq: [300, 900],
    q: 5,
    grain: [0.015, 0.04],
    power: 1.5,
    r,
  });
  mixInto(out, normalizePeak(plop, 0), 0, -20);
  return fit(monoVerb(out, { ir: IR.yard(), mix: 0.3 }), 1.3, 0.15);
}

function buildFactory({ r }) {
  const out = buffer(1.3);
  // Steam press: hiss as the valve opens, piston thump, steel clank.
  const hs = hiss(
    r,
    0.55,
    2500,
    9000,
    d.curve(
      [
        [0, 0],
        [0.03, 1],
        [0.25, 0.6],
        [0.55, 0, 2],
      ],
      samples(0.55),
    ),
  );
  const sweep = bandpass(
    hs,
    d.curve(
      [
        [0, 5000],
        [0.55, 2800, "exp"],
      ],
      hs.length,
    ),
    { q: 1.2 },
  );
  mixInto(
    out,
    mix([{ sig: hs }, { sig: normalizePeak(sweep, 0), gain: -3 }]),
    0.0,
    -12,
  );
  mixInto(
    out,
    thud(r, 75, 38, 0.35, { noise: 0.8, noiseLp: 500, drive: 2.2 }),
    0.18,
    0,
  );
  mixInto(
    out,
    strike(r, 310, "plate", { t60: 0.6, hard: 0.75, damping: 0.8 }),
    0.18,
    -6,
  );
  mixInto(
    out,
    thud(r, 70, 40, 0.3, { noise: 0.8, noiseLp: 500, drive: 2.2 }),
    0.62,
    -3,
  );
  mixInto(out, strike(r, 520, "bar", { t60: 0.4, hard: 0.85 }), 0.64, -8);
  // exhaust puff after the second stroke
  mixInto(
    out,
    hiss(r, 0.4, 900, 5000, expDecay(0.3, { attack: 0.01, dur: 0.4 }), {
      kind: "pink",
    }),
    0.7,
    -15,
  );
  return fit(monoVerb(out, { ir: IR.shed(), mix: 0.35 }), 1.3, 0.2);
}

function buildDefensePost({ r }) {
  const out = buffer(0.85);
  // Two sandbags dropped onto the pile: dull thud + sand grit.
  for (const [t, g] of [
    [0, 0],
    [0.19, -2],
  ]) {
    mixInto(
      out,
      thud(r, r.vary(85, 0.08), 45, 0.2, {
        noise: 1.6,
        noiseLp: 380,
        drive: 1.3,
      }),
      t,
      g,
    );
    const grit = crackle(0.12, {
      rate: 900,
      freq: [1200, 5000],
      q: 1,
      grain: [0.0006, 0.002],
      power: 2.5,
      r,
    });
    applyEnv(grit, expDecay(0.09, { dur: 0.12 }));
    mixInto(out, normalizePeak(grit, 0), t + 0.004, g - 15);
  }
  // Rifle bolt: lift-and-pull back, then slam home.
  const click = (f, t60, hard) => {
    const tr = highpass(exciter(r, 1, { len: 0.0006 }), 1500);
    normalizePeak(tr, 0);
    return mix([
      { sig: tr, gain: -4 },
      { sig: strike(r, f, "bar", { t60, hard, damping: 0.3 }) },
    ]);
  };
  mixInto(out, click(2300, 0.05, 0.9), 0.46, -9);
  const slide = hiss(
    r,
    0.07,
    2000,
    7000,
    d.curve(
      [
        [0, 0.2],
        [0.03, 1],
        [0.07, 0],
      ],
      samples(0.07),
    ),
  );
  mixInto(out, slide, 0.47, -22);
  mixInto(out, click(1700, 0.06, 0.95), 0.54, -8);
  mixInto(out, slide, 0.6, -23);
  mixInto(out, click(1450, 0.08, 1), 0.66, -6);
  mixInto(out, thud(r, 300, 200, 0.03, { noise: 1, noiseLp: 3000 }), 0.66, -14);
  return fit(monoVerb(out, { ir: IR.yard(), mix: 0.22 }), 0.85, 0.1);
}

function buildWarship({ r }) {
  const out = buffer(1.35);
  // Steel plate dropped onto a hull frame: deep ringing clang.
  mixInto(
    out,
    strike(r, 82, "hull", { t60: 1.4, hard: 0.6, damping: 0.5, tilt: 0.85 }),
    0,
    0,
  );
  mixInto(out, strike(r, 410, "plate", { t60: 0.5, hard: 0.8 }), 0.001, -9);
  mixInto(out, thud(r, 90, 45, 0.25, { noise: 1 }), 0, -4);
  // Arc welding: buzzing hiss with spitting sparks.
  const wd = 0.5;
  const arc = white(wd, r);
  for (let i = 0; i < arc.length; i++)
    arc[i] *= 0.6 + 0.4 * Math.abs(Math.sin(TAU * 50 * (i / SR)));
  let weld = highpass(arc, 1400, { stages: 2 });
  weld = lowpass(peaking(weld, 3200, 6, { q: 1.2 }), 7500);
  applyEnv(weld, adsr({ a: 0.02, d: 0.05, s: 0.8, r: 0.08, dur: wd }));
  const sparks = crackle(wd, {
    rate: 180,
    freq: [2000, 6500],
    q: 3,
    grain: [0.0005, 0.003],
    power: 2.5,
    r,
  });
  mixInto(out, normalizePeak(weld, 0), 0.32, -17);
  mixInto(out, normalizePeak(sparks, 0), 0.32, -16);
  // Yard horn blip.
  mixInto(
    out,
    horn(r, 138, 0.32, { a: 0.05, rel: 0.1, beat: 0.6, bell: 450, drive: 2.5 }),
    0.86,
    -8,
  );
  return fit(monoVerb(out, { ir: IR.harbor(), mix: 0.3 }), 1.35, 0.3);
}

function buildTrainStation({ r }) {
  const out = buffer(1.3);
  // Clickety-clack: wheel sets over a rail joint (pairs).
  for (const [t, g] of [
    [0, -2],
    [0.11, 0],
    [0.33, -4],
    [0.44, -2],
  ]) {
    mixInto(
      out,
      strike(r, r.vary(780, 0.05), "bar", {
        t60: 0.09,
        hard: 0.85,
        damping: 0.5,
      }),
      t,
      g - 4,
    );
    mixInto(
      out,
      thud(r, 140, 90, 0.07, { noise: 1.2, noiseLp: 1500 }),
      t,
      g - 3,
    );
  }
  // Short steam whistle: three pipes (a chord), breathy, pitch scoops up.
  const wd = 0.6;
  const env = adsr({ a: 0.04, d: 0.06, s: 0.85, r: 0.12, dur: wd });
  const pipes = [];
  for (const [f, g] of [
    [466, 0],
    [587, -2],
    [698, -3],
  ]) {
    const fq = voiceFreq(r, f, wd, {
      vib: 0.002,
      vibHz: 7,
      vibDelay: 0.05,
      scoop: 0.05,
      scoopT: 0.05,
    });
    const tone = lowpass(osc("tri", fq, wd), 3000);
    const steam = bandpass(white(wd, r), f * 2, { q: 6 });
    pipes.push({
      sig: mix([
        { sig: normalizePeak(tone, 0) },
        { sig: normalizePeak(steam, 0), gain: -12 },
      ]),
      gain: g,
    });
  }
  const whistle = applyEnv(mix(pipes), env);
  const chuff = hiss(r, wd, 1500, 8000, env);
  mixInto(
    out,
    mix([{ sig: normalizePeak(whistle, 0) }, { sig: chuff, gain: -16 }]),
    0.58,
    -5,
  );
  return fit(monoVerb(out, { ir: IR.street(), mix: 0.3 }), 1.3, 0.2);
}

/** Hydraulic hatch / launcher: servo whine + hydraulic hiss, then lock clunks. */
function hatch(r, { f0, f1, servo = 0.55, clunkF, deep = 1 }) {
  const out = buffer(1.15);
  const sd = servo;
  const fq = d.curve(
    [
      [0, f0],
      [0.1, f0 * 1.15],
      [sd * 0.8, f1, 2],
      [sd, f1 * 0.9],
    ],
    samples(sd),
  );
  const whine = mix([
    { sig: lowpass(osc("saw", fq, sd), 1400) },
    {
      sig: osc(
        "sine",
        fq.map((f) => f * 3.01),
        sd,
      ),
      gain: -16,
    },
  ]);
  const gearN = bandpass(white(sd, r), (t, i) => fq[i] * 4, { q: 3 });
  const servoS = mix([
    { sig: normalizePeak(whine, 0) },
    { sig: normalizePeak(gearN, 0), gain: -14 },
  ]);
  applyEnv(servoS, adsr({ a: 0.06, d: 0.1, s: 0.8, r: 0.08, dur: sd }));
  mixInto(out, servoS, 0.02, -12);
  const hyd = hiss(
    r,
    sd + 0.1,
    600,
    4500,
    d.curve(
      [
        [0, 0],
        [0.05, 1],
        [sd, 0.7],
        [sd + 0.1, 0],
      ],
      samples(sd + 0.1),
    ),
    { kind: "pink" },
  );
  mixInto(out, hyd, 0, -16);
  // heavy door/rails moving
  const rumble = applyEnv(
    lowpass(brown(sd, r), 160 * deep + 60, { stages: 2 }),
    adsr({ a: 0.08, s: 0.8, r: 0.1, dur: sd }),
  );
  mixInto(out, normalizePeak(rumble, 0), 0.02, -10);
  // lock: big clunk + latch click + hydraulic release
  const tc = sd + 0.06;
  mixInto(
    out,
    thud(r, 90 * deep + 15, 40 * deep + 8, 0.3, {
      noise: 1,
      noiseLp: 400 + 300 * deep,
      drive: 2,
    }),
    tc,
    0,
  );
  mixInto(
    out,
    strike(r, clunkF, "hull", { t60: 0.45, hard: 0.7, damping: 0.6 }),
    tc,
    -6,
  );
  mixInto(out, strike(r, 1900, "bar", { t60: 0.05, hard: 1 }), tc + 0.09, -12);
  mixInto(
    out,
    hiss(r, 0.25, 1500, 7000, expDecay(0.2, { attack: 0.005, dur: 0.25 })),
    tc + 0.1,
    -18,
  );
  return out;
}

function samBuilt({ r }) {
  const y = hatch(r, { f0: 260, f1: 520, servo: 0.5, clunkF: 240, deep: 1 });
  return fit(monoVerb(y, { ir: IR.yard(), mix: 0.3 }), 1.05, 0.15);
}

function siloBuilt({ r }) {
  const y = hatch(r, { f0: 110, f1: 210, servo: 0.6, clunkF: 120, deep: 0.55 });
  return fit(monoVerb(y, { ir: IR.bunker(), mix: 0.35 }), 1.15, 0.15);
}

// ------------------------------------------------------------------ game flow

function spawn({ r }) {
  const out = buffer(0.62);
  // radio key-up, "deploy" thump of boots and gear hitting the ground, key-off
  mixInto(out, squelch(r, 0.025), 0, -12);
  mixInto(
    out,
    thud(r, 95, 42, 0.32, { noise: 1.2, noiseLp: 450, drive: 2 }),
    0.05,
    0,
  );
  const gear = crackle(0.15, {
    rate: 700,
    freq: [700, 4000],
    q: 1.2,
    grain: [0.001, 0.005],
    power: 2.5,
    r,
  });
  applyEnv(gear, expDecay(0.12, { dur: 0.15 }));
  mixInto(out, normalizePeak(gear, 0), 0.055, -14);
  mixInto(out, strike(r, 1050, "tube", { t60: 0.12, hard: 0.8 }), 0.07, -18);
  const tail = staticNoise(r, 0.12);
  applyEnv(
    tail,
    d.curve(
      [
        [0, 0.5],
        [0.09, 0.4],
        [0.12, 0],
      ],
      tail.length,
    ),
  );
  mixInto(out, radio(tail, { drive: 3 }), 0.4, -22);
  mixInto(out, squelch(r, 0.035), 0.5, -13);
  return fit(monoVerb(out, { ir: IR.yard(), mix: 0.2 }), 0.62, 0.05);
}

function gameStart({ r }) {
  const dur = 2.1;
  const out = [buffer(dur), buffer(dur)];
  // Big war drum (taiko-like): membrane modes + low pitch-drop body + slap.
  const drumModes = [1, 1.59, 2.14, 2.3, 2.65, 2.92].map((k, i) => ({
    f: 68 * k * (1 + 0.01 * r.bi()),
    t60: 0.9 / Math.pow(k, 0.9),
    amp: Math.pow(0.6, i),
  }));
  const membrane = normalizePeak(
    modal(exciter(r, 0.3, { len: 0.006 }), drumModes, { dur: 1.2 }),
    0,
  );
  const body = thud(r, 92, 52, 0.9, { noise: 0.5, noiseLp: 300, drive: 2.4 });
  const slap = hiss(r, 0.05, 300, 3000, expDecay(0.03, { dur: 0.05 }));
  const drum = mix([
    { sig: body },
    { sig: membrane, gain: -3 },
    { sig: slap, gain: -10 },
  ]);
  mixInto(out, drum, 0, 0);
  // Distant horns swelling in (a fifth), across a valley.
  const hd = 1.45;
  const h1 = brass(r, 146.8, hd, {
    a: 0.7,
    rel: 0.4,
    s: 1,
    bright: 4,
    floor: 250,
    vib: 0.003,
    drive: 1.5,
    formant: 700,
  });
  const h2 = brass(r, 220, hd, {
    a: 0.75,
    rel: 0.4,
    s: 1,
    bright: 4,
    floor: 250,
    vib: 0.003,
    drive: 1.5,
    formant: 900,
  });
  const horns = distance(mix([{ sig: h1 }, { sig: h2, gain: -3 }]), 500, {
    ref: 60,
  });
  mixInto(out, normalizePeak(horns, 0), 0.18, -7, { pan: -0.15 });
  const wet = reverb(out, { ir: IR.valley(), mix: 0.45 });
  return fit(wet, 2.3, 0.5);
}

function conquered({ r }) {
  const dur = 1.9;
  const out = [buffer(dur), buffer(dur)];
  // Snare roll building into an accent hit.
  const snare = (g, len = 0.18) => {
    const rr = r.fork(r.int(1, 1e6));
    const wires = applyEnv(
      bandpass(white(len, rr), 3800, { q: 0.6 }),
      expDecay(len * 0.8, { dur: len }),
    );
    const head = mix([
      {
        sig: osc(
          "sine",
          [
            [0, 205],
            [0.04, 180, "exp"],
          ],
          len,
        ),
      },
      {
        sig: osc(
          "sine",
          [
            [0, 340],
            [0.04, 315, "exp"],
          ],
          len,
        ),
        gain: -5,
      },
    ]);
    applyEnv(head, expDecay(0.09, { dur: len }));
    const s = mix([
      { sig: normalizePeak(wires, 0) },
      { sig: normalizePeak(head, 0), gain: -3 },
    ]);
    return d.gain(normalizePeak(softClip(s, 1.5), 0), g);
  };
  let t = 0,
    k = 0;
  while (t < 0.34) {
    mixInto(
      out,
      snare(-16 + 12 * (t / 0.34) + r.uniform(-1.5, 0), 0.07),
      t,
      0,
      { pan: 0.1 },
    );
    t += 0.034 - 0.01 * (t / 0.34) + (k % 2 ? 0.004 : 0);
    k++;
  }
  mixInto(out, snare(0, 0.3), 0.38, 0, { pan: 0.1 });
  mixInto(out, thud(r, 70, 45, 0.4, { noise: 0.5 }), 0.38, -2);
  // Crowd cheer: many voices ("yeah!") with formant-filtered pitched sources.
  const crowd = [buffer(dur), buffer(dur)];
  for (let v = 0; v < 16; v++) {
    const vr = r.fork(v + 1);
    const on = 0.3 + vr.uniform(0, 0.22),
      len = vr.uniform(0.8, 1.3);
    const f0 = vr.uniform(150, 330);
    const fq = d.curve(
      [
        [0, f0 * 0.85],
        [0.15, f0 * 1.15, 2],
        [len, f0 * 0.9],
      ],
      samples(len),
    );
    for (let i = 0; i < fq.length; i++)
      fq[i] *= 1 + 0.01 * Math.sin(TAU * vr.uniform(4, 7) * (i / SR));
    const src = mix([
      { sig: osc("saw", fq, len, { phase: vr() }) },
      { sig: white(len, vr), gain: -14 },
    ]);
    const F1 = vr.uniform(650, 850),
      F2 = vr.uniform(1100, 1500);
    const voice = mix([
      { sig: bandpass(src, F1, { q: 4 }) },
      { sig: bandpass(src, F2, { q: 5 }), gain: -4 },
      { sig: bandpass(src, 2600, { q: 6 }), gain: -10 },
    ]);
    applyEnv(
      voice,
      adsr({ a: vr.uniform(0.05, 0.15), d: 0.2, s: 0.7, r: 0.35, dur: len }),
    );
    mixInto(crowd, normalizePeak(voice, 0), on, -vr.uniform(0, 6), {
      pan: vr.bi() * 0.8,
    });
  }
  const crowdF = d.eachChannel(crowd, (c) => distance(c, 120, { ref: 40 }));
  mixInto(out, normalizePeak(crowdF, 0), 0, -7);
  const wet = reverb(out, { ir: IR.street(), mix: 0.35 });
  return fit(wet, 2.0, 0.4);
}

function kaChing({ r }) {
  const out = buffer(0.65);
  // Coins dropping onto a pile: inharmonic thin-disc modes, random pitches.
  const coin = [1, 1.47, 2.09, 2.56, 2.65, 3.6];
  const times = [0, 0.05, 0.085, 0.14, 0.2, 0.26, 0.33];
  times.forEach((t, k) => {
    const s = strike(r, r.uniform(2200, 3600), coin, {
      t60: r.uniform(0.18, 0.42),
      hard: 0.95,
      damping: 0.5,
      tilt: 0.8,
      detune: 0.03,
    });
    mixInto(out, s, t + r.uniform(0, 0.01), -k * 1.6 - r.uniform(0, 3));
  });
  const jingle = crackle(0.35, {
    rate: 120,
    freq: [3000, 8000],
    q: 8,
    grain: [0.001, 0.004],
    power: 2,
    r,
  });
  mixInto(out, normalizePeak(jingle, 0), 0.02, -16);
  return fit(monoVerb(out, { ir: IR.yard(), mix: 0.2 }), 0.65, 0.12);
}

function victory({ r }) {
  // Bugle-style call: triplet pickup into a held major chord, with timpani.
  const dur = 3.0;
  const out = [buffer(dur), buffer(dur)];
  const C4 = 261.63,
    E4 = 329.63,
    G4 = 392.0,
    C5 = 523.25,
    G3 = 196.0;
  const notes = [
    [G3, 0.0, 0.14],
    [C4, 0.15, 0.14],
    [E4, 0.3, 0.14],
    [G4, 0.45, 0.3],
    [E4, 0.76, 0.14],
  ];
  for (const [f, t, len] of notes)
    mixInto(
      out,
      brass(r, f, len + 0.05, { a: 0.02, rel: 0.05, bright: 9, drive: 2.2 }),
      t,
      -2,
      { pan: -0.1 },
    );
  const chordT = 0.92,
    cl = 1.55;
  for (const [f, g, p] of [
    [C5, -1, -0.1],
    [G4, -3, 0.25],
    [E4, -4, -0.3],
    [C4, -3, 0.15],
  ])
    mixInto(
      out,
      brass(r, f, cl, {
        a: 0.04,
        rel: 0.45,
        s: 0.9,
        bright: 8,
        vib: 0.006,
        drive: 2,
      }),
      chordT,
      g,
      { pan: p },
    );
  // timpani rolls under the chord
  const timp = (f, at, g) => {
    const m = [1, 1.5, 1.98, 2.44].map((k, i) => ({
      f: f * k,
      t60: 1.2 / (1 + i),
      amp: Math.pow(0.55, i),
    }));
    mixInto(
      out,
      normalizePeak(modal(exciter(r, 0.4, { len: 0.004 }), m, { dur: 1.3 }), 0),
      at,
      g,
    );
  };
  timp(98, 0.45, -8);
  timp(65.4, chordT, -4);
  mixInto(out, thud(r, 70, 55, 0.6, { noise: 0.3 }), chordT, -8);
  const wet = reverb(out, { ir: IR.hall(), mix: 0.4 });
  return fit(wet, 3.2, 0.6);
}

function defeat({ r }) {
  // Low horn falling a minor third then a semitone, over distant rumble.
  const dur = 3.1;
  const out = [buffer(dur), buffer(dur)];
  const D3 = 146.83,
    Bb2 = 116.54,
    A2 = 110.0;
  const notes = [
    [D3, 0, 0.65],
    [Bb2, 0.7, 0.6],
    [A2, 1.35, 1.4],
  ];
  for (const [f, t, len] of notes) {
    const h = brass(r, f, len, {
      a: 0.12,
      rel: 0.4,
      s: 0.85,
      bright: 3.5,
      floor: 200,
      vib: 0.004,
      drive: 1.6,
      formant: 650,
    });
    const h2 = brass(r, f * 0.5, len, {
      a: 0.15,
      rel: 0.4,
      s: 0.85,
      bright: 3,
      floor: 150,
      vib: 0.002,
      drive: 1.4,
      formant: 400,
    });
    mixInto(out, mix([{ sig: h }, { sig: h2, gain: -7 }]), t, -2, {
      pan: 0.05,
    });
  }
  const rumble = applyEnv(
    lowpass(brown(dur, r), 110, { stages: 2 }),
    d.curve(
      [
        [0, 0],
        [0.8, 0.7],
        [1.8, 1],
        [3.1, 0.3],
      ],
      samples(dur),
    ),
  );
  const rum = d.stereoize(normalizePeak(rumble, 0), { amount: 0.8, seed: 3 });
  mixInto(out, rum, 0, -9);
  const far = crackle(dur, {
    rate: 3,
    freq: [80, 300],
    q: 2,
    grain: [0.05, 0.15],
    power: 1.5,
    stereo: true,
    r,
  });
  mixInto(out, normalizePeak(far, 0), 0, -14);
  const wet = reverb(
    d.eachChannel(out, (c) => distance(c, 150, { ref: 60 })),
    { ir: IR.valley(), mix: 0.5 },
  );
  return fit(wet, 3.3, 0.6);
}

// ------------------------------------------------------------------ alliances (radio)

/** Keyed CW tone: soft 4 ms edges, slight drift, with radio static that the
 *  receiver's AGC ducks while a tone is on. */
function cw(r, pattern, { f = 720, dit = 0.06, pre = 0.06, post = 0.12 } = {}) {
  let t = pre;
  const keys = [];
  for (const ch of pattern) {
    if (ch === ".") {
      keys.push([t, dit]);
      t += dit * 2;
    } else if (ch === "-") {
      keys.push([t, dit * 3]);
      t += dit * 4;
    } else t += dit * 2;
  }
  const dur = t + post;
  const n = samples(dur),
    key = new Float32Array(n);
  for (const [s, len] of keys) {
    const a = samples(s),
      b = samples(s + len),
      e = samples(0.004);
    for (let i = a; i < b && i < n; i++)
      key[i] = Math.min(1, (i - a) / e, (b - i) / e);
  }
  const fq = (tt) => f * (1 + 0.0015 * Math.sin(TAU * 0.8 * tt));
  const tone = mul(osc("sine", fq, dur), key);
  const st = staticNoise(r, dur, { crack: 90 });
  const agc = smooth(key, 0.03);
  for (let i = 0; i < n; i++) st[i] *= 1 - 0.75 * agc[i];
  const y = mix([{ sig: tone }, { sig: normalizePeak(st, 0), gain: -14 }]);
  return { sig: radio(y, { drive: 2 }), dur };
}
const mul = d.mul,
  smooth = d.smooth;

function allianceSuggested({ r }) {
  const { sig, dur } = cw(r, "-.-.-", { f: 760, dit: 0.055 });
  const out = buffer(dur + 0.05);
  mixInto(out, squelch(r, 0.025), 0, -6);
  mixInto(out, sig, 0.02, 0);
  mixInto(out, squelch(r, 0.04), dur - 0.06, -8);
  return fit(out, dur + 0.05, 0.03);
}

function radioTones(r, seq, { level = 0, wave = "tri", tail = 0.12 }) {
  const dur = seq.reduce((m, [, t, len]) => Math.max(m, t + len), 0) + tail;
  const out = buffer(dur + 0.06);
  mixInto(out, squelch(r, 0.025), 0, -7);
  const tones = buffer(dur);
  for (const [f, t, len, g = 0] of seq) {
    const fq = Array.isArray(f) ? f : f;
    const tone = osc(wave, fq, len);
    applyEnv(tone, adsr({ a: 0.006, d: 0.03, s: 0.85, r: 0.02, dur: len }));
    mixInto(tones, tone, t, g);
  }
  const st = staticNoise(r, dur, { crack: 80 });
  applyEnv(
    st,
    d.curve(
      [
        [0, 0.3],
        [0.03, 0.12],
        [dur - tail, 0.12],
        [dur, 0.5],
      ],
      st.length,
    ),
  );
  const y = radio(
    mix([
      { sig: normalizePeak(tones, 0) },
      { sig: normalizePeak(st, 0), gain: -14 },
    ]),
    { drive: 2.2 },
  );
  mixInto(out, y, 0.03, level);
  mixInto(out, squelch(r, 0.04), dur, -9);
  return fit(out, dur + 0.06, 0.02);
}

function allianceAccepted({ r }) {
  // Two ascending tones a fifth apart, the second held: "affirmative".
  return radioTones(
    r,
    [
      [
        [
          [0, 860],
          [0.02, 880],
        ],
        0.03,
        0.11,
      ],
      [
        [
          [0, 1290],
          [0.02, 1320],
        ],
        0.16,
        0.2,
      ],
    ],
    {},
  );
}

function allianceDeclined({ r }) {
  // Two descending low buzzy tones: "negative".
  return radioTones(
    r,
    [
      [
        [
          [0, 520],
          [0.12, 500],
        ],
        0.03,
        0.12,
      ],
      [
        [
          [0, 370],
          [0.2, 340, "exp"],
        ],
        0.17,
        0.22,
      ],
    ],
    { wave: "square" },
  );
}

function allianceBroken({ r }) {
  const dur = 1.3;
  const out = buffer(dur);
  // Transmission torn: harsh static burst with crackle, then cut.
  const st = staticNoise(r, 0.35, { crack: 600 });
  applyEnv(
    st,
    d.curve(
      [
        [0, 0],
        [0.01, 1],
        [0.2, 0.8],
        [0.35, 0, 2],
      ],
      st.length,
    ),
  );
  mixInto(
    out,
    radio(normalizePeak(st, 0), { drive: 6, lo: 300, hi: 4500 }),
    0,
    -4,
  );
  mixInto(out, squelch(r, 0.03), 0.33, -8);
  // Low dissonant hit: tritone cluster of brassy tones plus a body thump.
  const hd = 0.95;
  const cl = mix([
    {
      sig: brass(r, 73.4, hd, {
        a: 0.01,
        rel: 0.6,
        s: 0.5,
        bright: 5,
        floor: 150,
        drive: 2.5,
        formant: 500,
      }),
    },
    {
      sig: brass(r, 103.8, hd, {
        a: 0.01,
        rel: 0.6,
        s: 0.5,
        bright: 5,
        floor: 150,
        drive: 2.5,
        formant: 600,
      }),
      gain: -2,
    },
    {
      sig: brass(r, 77.8, hd, {
        a: 0.01,
        rel: 0.6,
        s: 0.5,
        bright: 4,
        floor: 150,
        drive: 2.5,
        formant: 500,
      }),
      gain: -5,
    },
  ]);
  applyEnv(cl, expDecay(0.9, { attack: 0.005, dur: hd }));
  mixInto(out, normalizePeak(cl, 0), 0.3, -3);
  mixInto(out, thud(r, 80, 40, 0.4, { noise: 0.8 }), 0.3, -2);
  return fit(monoVerb(out, { ir: IR.street(), mix: 0.3 }), 1.3, 0.25);
}

// ------------------------------------------------------------------ UI

/** Tactile switch click: tiny bright transient, short plastic modes, body. */
function uiClick(
  r,
  {
    f = 2600,
    body = 190,
    t60 = 0.025,
    bright = 1,
    release = 0,
    relGain = -9,
  } = {},
) {
  const n = 0.09;
  const out = buffer(n);
  const one = (ff, g) => {
    const m = [1, 1.62, 2.31, 3.05].map((k, i) => ({
      f: ff * k * (1 + 0.01 * r.bi()),
      t60: t60 / (1 + i * 0.5),
      amp: Math.pow(0.6, i),
    }));
    const tr = highpass(exciter(r, 1, { len: 0.0003 }), 3000 * bright);
    const res = normalizePeak(
      modal(exciter(r, 0.9, { len: 0.0006 }), m, { dur: 0.05 }),
      0,
    );
    const b = applyEnv(
      osc(
        "sine",
        [
          [0, body * 1.2],
          [0.01, body, "exp"],
        ],
        0.03,
      ),
      expDecay(0.012, { dur: 0.03 }),
    );
    return d.gain(
      mix([
        { sig: normalizePeak(tr, 0), gain: -8 },
        { sig: res },
        { sig: b, gain: -10 },
      ]),
      g,
    );
  };
  mixInto(out, one(f, 0), 0.002);
  if (release) mixInto(out, one(f * 1.15, relGain), release);
  return out;
}

const clicks = [
  ["click", { f: 2600, body: 200 }, -25],
  ["click-1", { f: 3200, body: 230, t60: 0.02, bright: 1.3 }, -25.5],
  ["click-2", { f: 2400, body: 180, release: 0.045 }, -24],
  ["click-3", { f: 1700, body: 150, t60: 0.035, bright: 0.7 }, -26.5],
].map(([name, o, target]) => ({
  name,
  out: `effects/${name}.m4a`,
  target,
  mode: "momentary",
  short: true,
  render: ({ r }) => uiClick(r, o),
}));

function slider({ r }) {
  // Detent tick: a single tiny high click.
  const out = buffer(0.05);
  const m = [1, 1.7, 2.6].map((k, i) => ({
    f: 3800 * k,
    t60: 0.012 / (1 + i),
    amp: Math.pow(0.5, i),
  }));
  mixInto(
    out,
    normalizePeak(modal(exciter(r, 1, { len: 0.0003 }), m, { dur: 0.03 }), 0),
    0.001,
  );
  mixInto(
    out,
    normalizePeak(highpass(exciter(r, 1, { len: 0.0002 }), 4000), 0),
    0.001,
    -10,
  );
  return out;
}

// ------------------------------------------------------------------ ambience loops

const XF = 2.0; // crossfade length used to make beds seamless

/** Make an N-sample periodic signal from a buffer >= N + xf samples long. */
function loopify(buf, N, xfSec = XF, equalPower = true) {
  const x = samples(xfSec),
    out = new Float32Array(N);
  out.set(buf.subarray(0, N));
  for (let i = 0; i < x; i++) {
    const u = i / x;
    const gi = equalPower ? Math.sin((u * Math.PI) / 2) : u;
    const go = equalPower ? Math.cos((u * Math.PI) / 2) : 1 - u;
    out[i] = buf[i] * gi + buf[N + i] * go;
  }
  return out;
}

/** Add src into a periodic buffer at time t, wrapping past the end. */
function addWrap(dst, src, t, g = 0, p) {
  const D = d.chans(dst);
  let S = d.chans(src);
  if (S.length === 1 && D.length === 2 && p !== undefined) S = d.pan(S[0], p);
  const N = D[0].length,
    off = samples(t),
    a = d.dbToAmp(g);
  for (let c = 0; c < D.length; c++) {
    const s = S[Math.min(c, S.length - 1)];
    for (let i = 0; i < s.length; i++)
      D[c][(((off + i) % N) + N) % N] += s[i] * a;
  }
}

/** Periodic reverb: convolve, then fold the tail back onto the start. */
function loopVerb(s, opts) {
  const N = d.lengthOf(s);
  const wet = reverb(s, opts);
  return wet.map((ch) => {
    const o = new Float32Array(N);
    for (let i = 0; i < ch.length; i++) o[i % N] += ch[i];
    return o;
  });
}

/** A stereo noise bed, filtered, made periodic. fn maps raw (len N+XF) -> filtered. */
function bed(r, N, fn, kind = "brown") {
  const sec = N / SR + XF + 0.5; // extra 0.5 s lets filters settle before the head
  const pre = samples(0.5);
  return [0, 1].map((c) => {
    const rr = r.fork(100 + c);
    const raw =
      kind === "pink"
        ? pink(sec, rr)
        : kind === "white"
          ? white(sec, rr)
          : brown(sec, rr);
    const y = fn(raw, c).subarray(pre);
    return loopify(y, N);
  });
}

/** Periodic slow random control (0..1) built from smoothed noise. */
function drift(r, N, tau = 1.5) {
  const sec = N / SR + XF + 3;
  const x = white(sec, r);
  let y = d.smooth(d.smooth(x, tau), tau);
  y = y.subarray(samples(3));
  const l = loopify(y, N, XF, false);
  let lo = Infinity,
    hi = -Infinity;
  for (const v of l) {
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  for (let i = 0; i < l.length; i++) l[i] = (l[i] - lo) / (hi - lo || 1);
  return l;
}

/** Apply a (stateful) filter fn to a periodic buffer without a seam: run it
 *  over three periods and keep the middle one. */
function loopFilter(buf, fn) {
  const n = buf.length,
    x = new Float32Array(n * 3);
  for (let k = 0; k < 3; k++) x.set(buf, k * n);
  return fn(x).slice(n, 2 * n);
}

/** Slow periodic swell control in 0..1: a few random-phase sines with a
 *  whole number of cycles per loop (stationary, no trend across the loop). */
function swell(r, N, cycles = [2, 3, 5, 7]) {
  const o = new Float32Array(N);
  for (const c of cycles) {
    const ph = r() * TAU,
      a = r.uniform(0.5, 1) / c;
    for (let i = 0; i < N; i++) o[i] += a * Math.sin((TAU * c * i) / N + ph);
  }
  let lo = Infinity,
    hi = -Infinity;
  for (const v of o) {
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  for (let i = 0; i < N; i++) o[i] = (o[i] - lo) / (hi - lo || 1);
  return o;
}

/** A sine whose frequency is snapped to a whole number of cycles per loop. */
const loopSine = (f, N, ph = 0) => {
  const cyc = Math.max(1, Math.round((f * N) / SR));
  const o = new Float32Array(N);
  for (let i = 0; i < N; i++) o[i] = Math.sin((TAU * cyc * i) / N + ph);
  return o;
};

/** Harmonic hum snapped to the loop length; harm: [[k, dB], ...]. */
function hum(N, f, harm, ph = 0) {
  const o = new Float32Array(N);
  for (const [k, g] of harm) {
    const s = loopSine(f * k, N, ph * k);
    const a = d.dbToAmp(g);
    for (let i = 0; i < N; i++) o[i] += s[i] * a;
  }
  return normalizePeak(o, 0);
}

function ambCity({ r }) {
  const N = samples(16);
  const out = [buffer(16), buffer(16)];
  // Distant traffic rumble with slow swells.
  const traffic = bed(r, N, (x) =>
    lowpass(highpass(x, 40), 320, { stages: 2 }),
  );
  const sw = swell(r.fork(1), N);
  for (const c of traffic)
    for (let i = 0; i < N; i++) c[i] *= 0.55 + 0.45 * sw[i];
  addWrap(
    out,
    d.chans(traffic).map((c) => normalizePeak(c, 0)),
    0,
    -6,
  );
  // Crowd murmur: band-limited babble with syllabic flutter.
  const babble = bed(
    r,
    N,
    (x, c) => {
      let y = bandpass(x, 500, { q: 0.8 });
      y = mix([{ sig: y }, { sig: bandpass(x, 1300, { q: 1.2 }), gain: -5 }]);
      return lowpass(y, 2200);
    },
    "pink",
  );
  const syl = [drift(r.fork(2), N, 0.03), drift(r.fork(3), N, 0.03)];
  babble.forEach((c, k) => {
    for (let i = 0; i < N; i++) c[i] *= 0.35 + 0.65 * syl[k][i];
    normalizePeak(c, 0);
  });
  addWrap(out, babble, 0, -15);
  // Cars passing: engine tone + tyre noise, pan sweep, Doppler pitch drop.
  for (let k = 0; k < 4; k++) {
    const vr = r.fork(10 + k);
    const len = vr.uniform(3.5, 5);
    const n = samples(len);
    const dir = vr.chance(0.5) ? 1 : -1;
    const f = vr.uniform(55, 85);
    const fq = d.curve(
      [
        [0, f * 1.05],
        [len * 0.45, f * 1.03],
        [len * 0.55, f * 0.95, 2],
        [len, f * 0.93],
      ],
      n,
    );
    const eng = lowpass(osc("saw", fq, len), 400, { stages: 2 });
    const tyre = bandpass(pink(len, vr), 900, { q: 0.6 });
    const car = mix([
      { sig: normalizePeak(eng, 0) },
      { sig: normalizePeak(tyre, 0), gain: -3 },
    ]);
    applyEnv(car, (t) => Math.exp(-(((t - len / 2) / (len / 5)) ** 2)));
    const panC = (t) => dir * clamp((t - len / 2) / (len / 2.5), -0.8, 0.8);
    addWrap(
      out,
      distance(car, 260, { ref: 60 }),
      k * 4 + vr.uniform(0, 2),
      -14 - vr.uniform(0, 4),
      panC,
    );
  }
  // A far-off car horn once.
  addWrap(
    out,
    distance(
      horn(r, 415, 0.35, {
        a: 0.02,
        rel: 0.05,
        beat: 85,
        second: 1.0,
        bell: 900,
        drive: 2,
      }),
      600,
      { ref: 60 },
    ),
    9.3,
    -24,
    0.4,
  );
  const y = loopVerb(out, { ir: IR.street(), mix: 0.4 });
  return d.width(y, 1.3);
}

function ambFactory({ r }) {
  const P = 1.6;
  const N = samples(P * 10); // 16 s, 10 press strokes
  const out = [buffer(N / SR), buffer(N / SR)];
  // Motor and mains hum (50 Hz family) + a slightly beating second motor.
  const h1 = hum(N, 50, [
    [1, -6],
    [2, 0],
    [3, -8],
    [4, -6],
    [6, -14],
    [8, -18],
  ]);
  const h2 = hum(
    N,
    50.25,
    [
      [2, -2],
      [4, -10],
    ],
    1.3,
  );
  addWrap(out, h1, 0, -14, -0.2);
  addWrap(out, h2, 0, -18, 0.3);
  const whine = mix([
    { sig: loopSine(410, N) },
    { sig: loopSine(820, N), gain: -10 },
  ]);
  addWrap(out, whine, 0, -34, 0.2);
  // Machinery room noise and a conveyor rattle bed.
  const room = bed(r, N, (x) => lowpass(highpass(x, 60), 900));
  addWrap(
    out,
    room.map((c) => normalizePeak(c, 0)),
    0,
    -14,
  );
  const rattle = crackle(N / SR + XF, {
    rate: 70,
    freq: [600, 3500],
    q: 3,
    grain: [0.002, 0.01],
    power: 2.5,
    stereo: true,
    r,
  });
  addWrap(
    out,
    rattle.map((c) => normalizePeak(loopify(c, N), 0)),
    0,
    -26,
  );
  // Rhythmic press: thump + clank each stroke, hiss every other.
  for (let k = 0; k < 10; k++) {
    const t = k * P;
    addWrap(
      out,
      thud(r, 68, 36, 0.4, { noise: 0.9, noiseLp: 450, drive: 2 }),
      t,
      -4 - r.uniform(0, 1.5),
      -0.1,
    );
    addWrap(
      out,
      strike(r, r.vary(330, 0.03), "plate", {
        t60: 0.5,
        hard: 0.7,
        damping: 0.8,
      }),
      t + 0.01,
      -14,
      -0.1,
    );
    addWrap(
      out,
      strike(r, 780, "bar", { t60: 0.2, hard: 0.8 }),
      t + P / 2,
      -22 - r.uniform(0, 3),
      0.4,
    );
    if (k % 2 === 1)
      addWrap(
        out,
        hiss(
          r,
          0.6,
          1800,
          7000,
          d.curve(
            [
              [0, 0],
              [0.03, 1],
              [0.6, 0, 2],
            ],
            samples(0.6),
          ),
        ),
        t + 0.35,
        -22,
        0.25,
      );
  }
  const y = loopVerb(out, { ir: IR.shed(), mix: 0.45 });
  return d.width(y, 1.2);
}

function ambMissileSilo({ r }) {
  const N = samples(18);
  const out = [buffer(18), buffer(18)];
  // Transformer hum: 60 Hz family with a buzzy, slightly asymmetric edge.
  const hm = hum(N, 60, [
    [1, -4],
    [2, 0],
    [3, -6],
    [4, -9],
    [6, -16],
    [10, -24],
  ]);
  addWrap(out, softClip(hm, 1.8, { asym: 0.2 }), 0, -13);
  const beat = hum(N, 60.5, [[2, -3]], 0.7);
  addWrap(out, beat, 0, -20, 0.4);
  // Concrete room tone.
  const room = bed(r, N, (x) => lowpass(x, 250, { stages: 2 }));
  addWrap(
    out,
    room.map((c) => normalizePeak(c, 0)),
    0,
    -12,
  );
  // Ventilation cycles on and off: fan blade-pass flutter + air noise.
  for (const [t, len] of [
    [1.5, 6.5],
    [10.5, 5.5],
  ]) {
    const n = samples(len);
    const air = bandpass(pink(len, r), 700, { q: 0.5 });
    for (let i = 0; i < n; i++)
      air[i] *= 0.8 + 0.2 * Math.sin(TAU * 24 * (i / SR));
    const blade = lowpass(osc("tri", 24 * 6, len), 400);
    const fan = mix([
      { sig: normalizePeak(air, 0) },
      { sig: normalizePeak(blade, 0), gain: -14 },
    ]);
    applyEnv(
      fan,
      d.curve(
        [
          [0, 0],
          [1.2, 1, 2],
          [len - 1.5, 1],
          [len, 0, 2],
        ],
        n,
      ),
    );
    addWrap(out, fan, t, -16, r.bi() * 0.4);
  }
  // Occasional relay clicks.
  for (const t of [4.2, 4.35, 13.1])
    addWrap(
      out,
      strike(r, 2100, "bar", { t60: 0.04, hard: 1 }),
      t,
      -32,
      r.bi() * 0.6,
    );
  const y = loopVerb(out, { ir: IR.bunker(), mix: 0.4 });
  return d.width(y, 1.1);
}

function ambSamSilo({ r }) {
  const N = samples(16);
  const out = [buffer(16), buffer(16)];
  // Electrical hum bed (400 Hz aircraft-style power) + room tone.
  addWrap(
    out,
    hum(N, 400, [
      [1, 0],
      [2, -10],
      [3, -16],
    ]),
    0,
    -32,
  );
  addWrap(
    out,
    hum(N, 60, [
      [1, -3],
      [2, 0],
      [3, -8],
    ]),
    0,
    -18,
  );
  const room = bed(r, N, (x) => lowpass(x, 300, { stages: 2 }));
  addWrap(
    out,
    room.map((c) => normalizePeak(c, 0)),
    0,
    -14,
  );
  // Rotating radar: drive-motor drone with a swell + pan as the antenna
  // comes round (4 s per turn), and its pulse buzz brightening on-axis.
  const turn = 4;
  const motor = mix([
    {
      sig: hum(N, 95, [
        [1, 0],
        [2, -6],
        [3, -12],
      ]),
    },
    { sig: loopSine(380, N), gain: -18 },
  ]);
  const pulses = new Float32Array(N);
  const prf = 250;
  const cyc = Math.round((prf * N) / SR);
  for (let k = 0; k < cyc; k++) {
    const i0 = Math.floor((k * N) / cyc);
    for (let j = 0; j < 40 && i0 + j < N; j++)
      pulses[i0 + j] += Math.exp(-j / 6) * (j % 2 ? -1 : 1);
  }
  const pul = loopFilter(pulses, (x) => bandpass(x, 1400, { q: 2 }));
  normalizePeak(pul, 0);
  const L = new Float32Array(N),
    R = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const ph = (TAU * i) / samples(turn);
    const on = Math.pow(0.5 + 0.5 * Math.cos(ph), 3);
    const p = Math.sin(ph) * 0.6;
    const a = ((p + 1) * Math.PI) / 4;
    const m =
      motor[i] * (0.6 + 0.4 * on) * d.dbToAmp(-14) +
      pul[i] * on * d.dbToAmp(-24);
    L[i] = m * Math.cos(a) * Math.SQRT2;
    R[i] = m * Math.sin(a) * Math.SQRT2;
  }
  addWrap(out, [L, R], 0, 0);
  // Launcher servo whirs: traverse motor slewing up then settling.
  for (const t of [2.6, 9.1, 12.8]) {
    const len = r.uniform(0.8, 1.2);
    const f0 = r.uniform(180, 230);
    const fq = d.curve(
      [
        [0, f0],
        [len * 0.3, f0 * 1.7, 2],
        [len * 0.7, f0 * 1.6],
        [len, f0 * 1.1],
      ],
      samples(len),
    );
    const w = mix([
      { sig: lowpass(osc("saw", fq, len), 1200) },
      {
        sig: bandpass(white(len, r), (tt, i) => fq[i] * 5, { q: 4 }),
        gain: -10,
      },
    ]);
    applyEnv(w, adsr({ a: 0.1, d: 0.1, s: 0.8, r: 0.2, dur: len }));
    addWrap(out, normalizePeak(w, 0), t, -20, r.bi() * 0.5);
    addWrap(out, strike(r, 900, "bar", { t60: 0.08, hard: 0.8 }), t + len, -30);
  }
  const y = loopVerb(out, { ir: IR.yard(), mix: 0.35 });
  return d.width(y, 1.2);
}

// ------------------------------------------------------------------ definitions

const fx = (name, render, o = {}) => ({
  name,
  out: `effects/${name}.m4a`,
  render,
  ...o,
});
const amb = (name, render) => ({
  name: `amb-${name}`,
  out: `ambience/${name}.m4a`,
  target: -18,
  loop: true,
  render,
});

const DEFS = [
  fx("nuke-warning", nukeWarning, { target: -15 }),
  fx("transport-ship", transportShip, { target: -18 }),
  fx("build-city", buildCity, { target: -19 }),
  fx("build-port", buildPort, { target: -19 }),
  fx("build-factory", buildFactory, { target: -19 }),
  fx("build-defense-post", buildDefensePost, { target: -19 }),
  fx("build-warship", buildWarship, { target: -19 }),
  fx("build-train-station", buildTrainStation, { target: -19 }),
  fx("sam-built", samBuilt, { target: -19 }),
  fx("silo-built", siloBuilt, { target: -19 }),
  fx("spawn", spawn, { target: -17, mode: "momentary", short: true }),
  fx("game-start", gameStart, { target: -16 }),
  fx("conquered", conquered, { target: -17 }),
  fx("ka-ching", kaChing, { target: -19, mode: "momentary", short: true }),
  fx("victory", victory, { target: -15 }),
  fx("defeat", defeat, { target: -15 }),
  fx("alliance-suggested", allianceSuggested, { target: -18 }),
  fx("alliance-accepted", allianceAccepted, {
    target: -18,
    mode: "momentary",
    short: true,
  }),
  fx("alliance-declined", allianceDeclined, {
    target: -18,
    mode: "momentary",
    short: true,
  }),
  fx("alliance-broken", allianceBroken, { target: -17 }),
  ...clicks,
  fx("slider", slider, { target: -28.5, mode: "momentary", short: true }),
  amb("city", ambCity),
  amb("factory", ambFactory),
  amb("missile-silo", ambMissileSilo),
  amb("sam-silo", ambSamSilo),
];
export default DEFS;

// ------------------------------------------------------------------ pipeline

/** Same steps as run.mjs, plus loop-safe handling and short-sound metering. */
export function renderDef(def, { outDir, wavDir, verify = false, log = true }) {
  const sr = SR;
  const s = def.render({
    sr,
    r: d.rng(def.seed ?? def.name),
    name: def.name,
    dsp: d,
  });
  let c = d.chans(s).map((ch) => ch.slice());
  if (def.loop) {
    // circular DC block: run over three periods, keep the middle one
    c = c.map((ch) => {
      const n = ch.length,
        x = new Float32Array(n * 3);
      x.set(ch, 0);
      x.set(ch, n);
      x.set(ch, 2 * n);
      return d.dcBlock(x, 12, sr).slice(n, 2 * n);
    });
  } else {
    c = c.map((ch) => d.dcBlock(ch, 12, sr));
    d.fade(c, 0.001, 0.015, sr);
  }
  const n = d.lengthOf(c);
  const meterLen = def.short ? Math.max(n, samples(0.4)) : n;
  const padded = c.map((ch) => {
    const o = new Float32Array(meterLen);
    o.set(ch);
    return o;
  });
  const { sound } = d.normalize(padded, {
    target: def.target ?? -16,
    ceilingDb: def.ceiling ?? -2,
    mode: def.mode ?? "integrated",
    sr,
  });
  const final = sound.map((ch) => ch.slice(0, n));
  const wav = join(wavDir, `${def.name}.wav`);
  d.writeWav(wav, final, { sr, bits: 24 });
  const m4a = join(outDir, def.out);
  d.encode(wav, m4a, {
    bitrate: def.bitrate ?? (final.length > 1 ? 160000 : 128000),
  });
  const info = d.describe(
    def.name,
    def.short ? padded.map((ch, k) => (ch.set(final[k]), ch)) : final,
    { sr, log },
  );
  let back;
  if (verify) {
    const dec = d.decode(m4a, join(wavDir, `${def.name}.decoded.wav`));
    back = d.describe("  decoded", dec.sound, { sr: dec.sr, log });
  }
  return { m4a, info, back };
}

const isMain =
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const defs = DEFS;
  const here = dirname(fileURLToPath(import.meta.url));
  const args = process.argv.slice(2);
  const opt = (k, v) => {
    const i = args.indexOf(k);
    return i >= 0 ? args[i + 1] : v;
  };
  if (args.includes("--list")) {
    for (const def of defs) console.log(`${def.name.padEnd(24)} -> ${def.out}`);
    process.exit(0);
  }
  const only = opt("--only")
    ?.split(",")
    .map((x) => x.trim());
  const outDir = resolve(opt("--out", join(here, "../../../resources/sounds")));
  const keep = opt("--wav-dir");
  const wavDir = keep
    ? resolve(keep)
    : mkdtempSync(join(tmpdir(), "frontliner-world-"));
  const t0 = performance.now();
  let k = 0;
  for (const def of defs) {
    if (only && !only.includes(def.name)) continue;
    const t = performance.now();
    const { m4a } = renderDef(def, {
      outDir,
      wavDir,
      verify: args.includes("--verify"),
    });
    console.log(`  -> ${m4a} (${(performance.now() - t).toFixed(0)} ms)`);
    k++;
  }
  if (!keep) rmSync(wavDir, { recursive: true, force: true });
  console.log(
    `rendered ${k} sound(s) in ${((performance.now() - t0) / 1000).toFixed(1)} s`,
  );
}
