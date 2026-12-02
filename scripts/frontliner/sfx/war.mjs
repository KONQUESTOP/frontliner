// Frontliner war sounds: missile launches, the falling-bomb whistle, nuclear
// blasts, SAM launch/interception and naval combat. Everything is synthesized
// here from seeded noise, oscillators, filters, modal resonators and a
// synthetic outdoor convolution reverb (dsp.mjs): no recorded audio is used.
//
//   node scripts/frontliner/sfx/war.mjs                  # render all into resources/sounds/effects
//   node scripts/frontliner/sfx/war.mjs --only atom-hit,bomb-whistle
//   node scripts/frontliner/sfx/war.mjs --out /tmp/sfx --wav-dir /tmp/sfx-wav --verify
//   node scripts/frontliner/sfx/war.mjs --dry            # render + analyse, write nothing
//
// The default export is the list of sound definitions in the runner's format
// (see run.mjs), so `node scripts/frontliner/sfx/run.mjs` renders them too
// (sounds/war.mjs re-exports this module). Running this file directly uses the
// same pipeline and additionally prints a spectral/temporal analysis.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as d from "./dsp.mjs";

const SR = d.SR;

// ---------------------------------------------------------------- helpers

/** Breakpoint envelope rendered to `sec` seconds. */
const env = (pts, sec) => d.curve(pts, d.samples(sec));

/** Apply an envelope/param to every channel (in place); returns the sound. */
const envS = (s, e) => {
  for (const c of d.chans(s)) d.applyEnv(c, e);
  return s;
};

/** Filter every channel; returns a sound of the same shape. */
const filt = (s, type, f, o = {}) =>
  d.eachChannel(s, (c) => d.filter(c, type, f, o));

/** Partially correlated stereo noise: `corr` 1 = mono, 0 = independent. */
function stNoise(gen, sec, r, corr = 0.4) {
  const c = gen(sec, r.fork(1)),
    l = gen(sec, r.fork(2)),
    rr = gen(sec, r.fork(3));
  const a = Math.sqrt(corr),
    b = Math.sqrt(1 - corr);
  const L = new Float32Array(c.length),
    R = new Float32Array(c.length);
  for (let i = 0; i < c.length; i++) {
    L[i] = a * c[i] + b * l[i];
    R[i] = a * c[i] + b * rr[i];
  }
  return [L, R];
}

/** Brown/pink blend (more brown = darker, heavier). */
const roarNoise = (brownAmt) => (sec, r) => {
  const b = d.brown(sec, r.fork(11)),
    p = d.pink(sec, r.fork(12));
  const o = new Float32Array(b.length);
  for (let i = 0; i < o.length; i++)
    o[i] = brownAmt * b[i] + (1 - brownAmt) * p[i];
  return o;
};

/** Slow random amplitude modulation >= 0 (turbulence, rolling rumble). */
function turb(sec, r, hz, depth) {
  const n = d.lowpass(d.white(sec, r), hz, { stages: 2 });
  const k = 1 / (d.rmsOf(n) || 1);
  for (let i = 0; i < n.length; i++) n[i] = Math.max(0, 1 + depth * n[i] * k);
  return n;
}

/** Glue: peak-normalize then tanh-saturate the dry mix, rounding off the
 *  first-millisecond spikes the way air and a mic preamp would. */
function glue(s, drive = 2) {
  d.normalizePeak(s, -1);
  return d.eachChannel(s, (c) => d.softClip(c, drive));
}

/** Crop to `sec` with a smooth fade over the last `fadeSec`. */
function crop(s, sec, fadeSec = 0.3) {
  const n = d.samples(sec);
  const out = d.chans(s).map((c) => {
    const o = new Float32Array(n);
    o.set(c.subarray(0, Math.min(n, c.length)));
    return o;
  });
  const nf = d.samples(fadeSec);
  for (const c of out)
    for (let i = 0; i < nf; i++) {
      const u = i / nf; // 0 at the end
      c[n - 1 - i] *= u * u * (3 - 2 * u);
    }
  return s instanceof Float32Array ? out[0] : out;
}

/**
 * Supersonic pressure crack: an N-wave (sharp rise, linear fall through zero,
 * recovery) plus a burst of bright noise. `ms` is the N-wave length.
 */
function crack(r, { ms = 4, noiseMs = 25, hp = 900, drive = 3 } = {}) {
  const len = 0.25;
  const n = d.buffer(len);
  const rise = d.samples(0.00025),
    fall = d.samples(ms / 1000),
    rec = d.samples((ms * 0.7) / 1000);
  for (let i = 0; i < rise; i++) n[i] = i / rise;
  for (let i = 0; i < fall; i++) n[rise + i] = 1 - 1.7 * (i / fall);
  for (let i = 0; i < rec; i++) n[rise + fall + i] = -0.7 * (1 - i / rec);
  const burst = d.applyEnv(
    d.highpass(d.white(len, r.fork(21)), hp, { stages: 2 }),
    d.expDecay(noiseMs / 1000, { attack: 0.0004, dur: len }),
  );
  const out = new Float32Array(n.length);
  for (let i = 0; i < out.length; i++) out[i] = 0.8 * n[i] + 2.2 * burst[i];
  return d.softClip(out, drive);
}

/** Sub-bass thump: a sine with a falling pitch envelope, saturated a little. */
function thump(freqPts, sec, t60, { drive = 1.8, attack = 0.002 } = {}) {
  const s = d.osc("sine", freqPts, sec);
  d.applyEnv(s, d.expDecay(t60, { attack, dur: sec }));
  return d.softClip(s, drive);
}

/** Outdoor IR: sparse terrain reflections, dark decaying tail. */
const outdoor = (o = {}) =>
  d.makeIR({
    dur: 3,
    t60: 2.2,
    preDelay: 0.025,
    bright: 6000,
    dark: 700,
    hp: 40,
    early: 7,
    earlySpread: 0.32,
    earlyGain: 1.1,
    ...o,
  });

// ---------------------------------------------------------------- launches

/**
 * Silo missile launch: ignition (pressure thump + hiss burst), a roaring motor
 * (brown/pink roar with turbulence, rocket crackle and a resonant howl) that
 * climbs away: a tape-style downward pitch drift (doppler), a closing lowpass
 * and a distance model (level falls as 1/d, air absorbs the highs).
 */
function rocket(
  r,
  {
    dur = 2.5,
    brownAmt = 0.45,
    lpPeak = 4200,
    lpEnd = 450,
    rise = 0.35,
    hold = 0.85,
    dist = [35, 750],
    doppler = [1.06, 0.8],
    howl = [430, 230],
    crackRate = [500, 60],
    rumbleHz = 140,
    rumbleGain = -3,
    ign = { thump: [150, 42], gain: 0, hiss: 0.35 },
  } = {},
) {
  const src = dur * 1.15; // varispeed needs a little extra source
  const motor = filt(
    stNoise(roarNoise(brownAmt), src, r.fork(1), 0.5),
    "lp",
    [
      [0, 900],
      [0.12, lpPeak, "exp"],
      [hold, lpPeak * 0.75, "exp"],
      [src, lpEnd, "exp"],
    ],
    { stages: 2 },
  );
  const tb = turb(src, r.fork(2), 22, 0.35);
  envS(motor, tb);
  // rocket crackle (shock-cell popping), thinning as the missile climbs
  const crk = d.crackle(src, {
    rate: [
      [0, crackRate[0]],
      [src, crackRate[1], "exp"],
    ],
    freq: [250, 2600],
    q: 0.9,
    grain: [0.003, 0.03],
    power: 2.2,
    stereo: true,
    spread: 0.5,
    r: r.fork(3),
  });
  const howlS = filt(
    stNoise(d.pink, src, r.fork(4), 0.7),
    "bp",
    [
      [0, howl[0]],
      [src, howl[1], "exp"],
    ],
    { q: 4 },
  );
  let bus = d.mix([
    { sig: motor },
    { sig: crk, gain: 2 },
    { sig: howlS, gain: -3 },
  ]);
  envS(
    bus,
    env(
      [
        [0, 0],
        [0.05, 0.45],
        [rise, 1, 3],
        [hold, 1],
        [src, 0.6],
      ],
      src,
    ),
  );
  bus = d.eachChannel(bus, (c) =>
    d.varispeed(
      c,
      [
        [0, doppler[0]],
        [hold * 0.6, 1],
        [dur, doppler[1], "exp"],
      ],
      { sec: dur },
    ),
  );
  bus = d.distance(
    bus,
    [
      [0, dist[0]],
      [hold * 0.7, dist[0] * 1.4],
      [dur, dist[1], "exp"],
    ],
    { ref: 40 },
  );
  // ground rumble stays where the silo is, fades as the motor leaves
  const rumble = filt(stNoise(d.brown, dur, r.fork(5), 0.6), "lp", rumbleHz, {
    stages: 2,
  });
  envS(rumble, turb(dur, r.fork(6), 6, 0.4));
  envS(
    rumble,
    env(
      [
        [0, 0],
        [0.15, 1, 2],
        [hold, 0.8],
        [dur, 0.08, "exp"],
      ],
      dur,
    ),
  );
  const rumbleSat = d.eachChannel(rumble, (c) => d.softClip(c, 2));
  // ignition: pressure thump + hiss burst + pop
  const th = thump(
    [
      [0, ign.thump[0]],
      [0.3, ign.thump[1], "exp"],
    ],
    0.7,
    0.45,
    { drive: 2.2, attack: 0.004 },
  );
  const hiss = d.applyEnv(
    d.highpass(d.white(0.8, r.fork(7)), 1400),
    d.expDecay(ign.hiss, { attack: 0.006, dur: 0.8 }),
  );
  const pop = crack(r.fork(8), { ms: 3, noiseMs: 12, hp: 600 });
  const dry = d.mix(
    [
      { sig: bus, gain: 0 },
      { sig: rumbleSat, gain: rumbleGain },
      { sig: th, gain: -3 + ign.gain },
      { sig: d.stereoize(hiss, { seed: 3 }), gain: -6 + ign.gain },
      { sig: pop, gain: -12 + ign.gain },
    ],
    { dur, stereo: true },
  );
  return d.reverb(dry, {
    mix: 0.32,
    ir: outdoor({ t60: 1.9, seed: 31 }),
  });
}

const atomLaunch = ({ r }) => crop(rocket(r, { dur: 2.5 }), 2.5, 0.35);

const hydrogenLaunch = ({ r }) =>
  crop(
    rocket(r, {
      dur: 3,
      brownAmt: 0.62,
      lpPeak: 3000,
      lpEnd: 320,
      rise: 0.6,
      hold: 1.2,
      dist: [30, 650],
      doppler: [1.03, 0.78],
      howl: [300, 160],
      crackRate: [650, 70],
      rumbleHz: 110,
      rumbleGain: 0,
      ign: { thump: [110, 30], gain: 2, hiss: 0.5 },
    }),
    3,
    0.4,
  );

/** MIRV: the launch roar, then high up the bus splits: a muffled pop,
 *  a crackle burst and several warheads whooshing apart (panned outwards). */
function mirvLaunch({ r }) {
  const dur = 3;
  const base = rocket(r.fork(1), {
    dur: 2.0,
    brownAmt: 0.52,
    lpPeak: 3800,
    lpEnd: 600,
    rise: 0.4,
    hold: 0.8,
    dist: [35, 450],
    doppler: [1.05, 0.86],
    howl: [380, 250],
    crackRate: [550, 120],
  });
  const out = [d.buffer(dur + 3), d.buffer(dur + 3)];
  d.mixInto(out, crop(base, 2.0, 0.45), 0, 0);
  const tSplit = 1.55;
  // the separation: distant pop (already high and far, so dark)
  const pop = d.distance(
    d.mix([
      { sig: crack(r.fork(2), { ms: 6, noiseMs: 30, hp: 300 }) },
      {
        sig: thump(
          [
            [0, 220],
            [0.15, 90, "exp"],
          ],
          0.3,
          0.2,
        ),
        gain: -4,
      },
    ]),
    400,
    { ref: 40 },
  );
  d.mixInto(out, pop, tSplit, 14);
  const crk = d.crackle(1.0, {
    rate: [
      [0, 900],
      [1, 20, "exp"],
    ],
    freq: [700, 5000],
    q: 1.2,
    grain: [0.002, 0.012],
    power: 2.5,
    stereo: true,
    spread: 0.9,
    r: r.fork(3),
  });
  envS(crk, d.expDecay(0.9, { attack: 0.01, dur: 1 }));
  d.mixInto(out, d.distance(crk, 200, { ref: 40 }), tSplit + 0.02, 10);
  // warheads: band-passed noise with a falling centre, panned outwards
  const n = 5;
  for (let k = 0; k < n; k++) {
    const rk = r.fork(10 + k);
    const len = rk.uniform(1.0, 1.35);
    const f0 = rk.uniform(2600, 3600),
      f1 = rk.uniform(500, 800);
    const w = d.bandpass(
      d.pink(len, rk.fork(1)),
      [
        [0, f0],
        [len, f1, "exp"],
      ],
      { q: 2.2 },
    );
    d.applyEnv(
      w,
      env(
        [
          [0, 0],
          [0.12, 1, 2],
          [len, 0, -2],
        ],
        len,
      ),
    );
    const side = (k - (n - 1) / 2) / ((n - 1) / 2); // -1..1
    const p0 = side * 0.15,
      p1 = side * 0.95;
    const st = d.pan(w, [
      [0, p0],
      [len, p1],
    ]);
    d.mixInto(out, st, tSplit + 0.04 + k * rk.uniform(0.03, 0.07), -1);
  }
  const wet = d.reverb(out, { mix: 0.28, ir: outdoor({ t60: 2, seed: 33 }) });
  return crop(wet, dur, 0.4);
}

// ---------------------------------------------------------------- whistle

/** Classic falling-bomb whistle: a tonal whistle gliding down ~2200 -> 600 Hz
 *  with wobble, an air-noise band that tracks the pitch, rising wind hiss,
 *  getting louder as it approaches; ends abruptly (the hit cue follows). */
function bombWhistle({ r }) {
  const dur = 1.6,
    n = d.samples(dur);
  const glide = env(
    [
      [0, 2250],
      [0.55, 1700, 1.2],
      [dur, 600, "exp"],
    ],
    dur,
  );
  const vib = turb(dur, r.fork(1), 4, 1); // slow random drift
  const f = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const w = 1 + 0.012 * Math.sin(2 * Math.PI * (5.2 + 1.5 * t) * t);
    f[i] = glide[i] * w * (1 + 0.008 * (vib[i] - 1));
  }
  const f2 = f.map((x) => 2 * x);
  const tone = d.osc("sine", f, dur);
  const h2 = d.osc("sine", f2, dur, { phase: 0.25 });
  // amplitude roughness: the fins flutter
  const flutter = turb(dur, r.fork(2), 35, 0.12);
  const air = d.bandpass(d.white(dur, r.fork(3)), f, { q: 9 });
  const hiss = d.highpass(d.pink(dur, r.fork(4)), [
    [0, 3000],
    [dur, 1200, "exp"],
  ]);
  const sig = d.mix([
    { sig: tone, gain: 0 },
    { sig: h2, gain: -22 },
    { sig: air, gain: 2 },
    { sig: hiss, gain: -12 },
  ]);
  d.applyEnv(sig, flutter);
  d.applyEnv(
    sig,
    env(
      [
        [0, 0],
        [0.08, 0.09],
        [dur * 0.6, 0.4, "exp"],
        [dur, 1, "exp"],
      ],
      dur,
    ),
  );
  // a short sky reverb, kept mono, then hard-cut at the end
  const wet = d.reverb(sig, {
    mix: 0.18,
    ir: d.makeIR({ dur: 1.2, t60: 0.9, stereo: false, dark: 1500, seed: 41 }),
  });
  return crop(d.toMono(wet), dur, 0.012);
}

// ---------------------------------------------------------------- explosions

/**
 * Large explosion core shared by atom and hydrogen hits.
 */
function blast(
  r,
  {
    dur,
    crackGain = 0,
    sub = [
      [0, 120],
      [0.05, 70, "exp"],
      [1.0, 30, "exp"],
    ],
    subT60 = 1.6,
    subGain = 0,
    bodyLp = [
      [0, 5000],
      [0.15, 2800, "exp"],
      [1.6, 260, "exp"],
    ],
    bodyT60 = 2.4,
    brownAmt = 0.65,
    debris = 1,
    rubbleGain = -4,
    rumbleLp = 220,
    rumbleGain = -6,
    tearT60 = 1.3,
    tearGain = -1,
    debrisGain = 2,
  },
) {
  const out = [d.buffer(dur + 4), d.buffer(dur + 4)];
  // 1) crack
  d.mixInto(
    out,
    d.stereoize(crack(r.fork(1), { ms: 5, noiseMs: 30 })),
    0,
    -5 + crackGain,
  );
  // 2) massive body: roar noise, LP closing, saturated
  const body = filt(
    stNoise(roarNoise(brownAmt), dur, r.fork(2), 0.35),
    "lp",
    bodyLp,
    {
      stages: 2,
    },
  );
  envS(body, d.expDecay(bodyT60, { attack: 0.004, dur }));
  envS(body, turb(dur, r.fork(3), 12, 0.3));
  const bodySat = d.eachChannel(body, (c) => d.softClip(c, 3.5, { asym: 0.2 }));
  d.mixInto(out, bodySat, 0, 0);
  // 2b) tearing mid-band roar: the violent, ragged part of the fireball
  const tDur = Math.min(dur, 2.2);
  const tear = filt(
    filt(stNoise(d.pink, tDur, r.fork(8), 0.3), "hp", 350, { stages: 2 }),
    "lp",
    [
      [0, 4000],
      [tDur, 700, "exp"],
    ],
    { stages: 2 },
  );
  envS(tear, turb(tDur, r.fork(9), 30, 0.8));
  envS(tear, d.expDecay(tearT60, { attack: 0.003, dur: tDur }));
  d.mixInto(
    out,
    d.eachChannel(tear, (c) => d.softClip(c, 3)),
    0,
    tearGain,
  );
  // 3) sub thump
  d.mixInto(
    out,
    thump(sub, dur, subT60, { drive: 2.6, attack: 0.003 }),
    0,
    -4 + subGain,
  );
  // 4) debris crackle (bright, early) and falling rubble (darker, later)
  if (debris > 0) {
    const crk = d.crackle(dur - 0.1, {
      rate: [
        [0, 350],
        [dur * 0.7, 15, "exp"],
      ],
      freq: [500, 5500],
      q: 1.4,
      grain: [0.002, 0.015],
      power: 3,
      stereo: true,
      spread: 0.9,
      r: r.fork(4),
    });
    envS(crk, d.expDecay(dur * 0.8, { attack: 0.05, dur: dur - 0.1 }));
    d.mixInto(out, d.distance(crk, 90, { ref: 40 }), 0.1, debrisGain);
    const rub = d.crackle(dur - 0.4, {
      rate: [
        [0, 10],
        [0.4, 60],
        [dur - 0.4, 6, "exp"],
      ],
      freq: [120, 1400],
      q: 2,
      grain: [0.01, 0.05],
      power: 2,
      stereo: true,
      spread: 0.8,
      r: r.fork(5),
    });
    envS(rub, d.expDecay(dur, { attack: 0.2, dur: dur - 0.4 }));
    d.mixInto(out, rub, 0.4, rubbleGain);
  }
  // 5) rolling rumble tail
  const rum = filt(stNoise(d.brown, dur, r.fork(6), 0.3), "lp", rumbleLp, {
    stages: 2,
  });
  envS(rum, turb(dur, r.fork(7), 3, 0.6));
  envS(
    rum,
    env(
      [
        [0, 0],
        [0.35, 1, 2],
        [dur * 0.45, 0.7],
        [dur, 0.05, "exp"],
      ],
      dur,
    ),
  );
  d.mixInto(out, rum, 0.05, rumbleGain);
  return out;
}

function atomHit({ r }) {
  const dur = 3.5;
  const dry = glue(blast(r, { dur }), 2.2);
  const wet = d.reverb(dry, { mix: 0.38, ir: outdoor({ t60: 2.4, seed: 51 }) });
  return crop(wet, dur, 0.6);
}

/** Thermonuclear: deeper and longer, then a delayed pressure-wave roar and a
 *  wind rush sweeping across the field. */
function hydrogenHit({ r }) {
  const dur = 5;
  const out = blast(r, {
    dur,
    crackGain: 1,
    sub: [
      [0, 95],
      [0.06, 55, "exp"],
      [1.6, 22, "exp"],
    ],
    subT60: 2.6,
    subGain: 1,
    bodyLp: [
      [0, 4200],
      [0.12, 1800, "exp"],
      [2.4, 170, "exp"],
    ],
    bodyT60: 3.4,
    brownAmt: 0.75,
    rubbleGain: -5,
    tearT60: 1.8,
    rumbleLp: 170,
    rumbleGain: -3,
  });
  // delayed pressure wave: swelling torn roar
  const pwDur = 3.6;
  const pw = filt(
    filt(
      stNoise(roarNoise(0.55), pwDur, r.fork(20), 0.3),
      "lp",
      [
        [0, 2500],
        [pwDur, 300, "exp"],
      ],
      { stages: 2 },
    ),
    "hp",
    50,
  );
  envS(pw, turb(pwDur, r.fork(21), 18, 0.55));
  envS(
    pw,
    env(
      [
        [0, 0],
        [0.35, 1, -3],
        [0.9, 0.7],
        [pwDur, 0.02, "exp"],
      ],
      pwDur,
    ),
  );
  const pwSat = d.eachChannel(pw, (c) => d.softClip(c, 3));
  d.mixInto(out, pwSat, 0.75, -1);
  // second, smaller crack as the shock front arrives
  d.mixInto(
    out,
    d.stereoize(crack(r.fork(22), { ms: 9, noiseMs: 40, hp: 400 })),
    0.78,
    -10,
  );
  // wind rush: band-passed pink, centre sweeping up then down, panning across
  const wDur = 3.8;
  const wind = d.bandpass(
    d.pink(wDur, r.fork(23)),
    [
      [0, 400],
      [1.0, 2200, "exp"],
      [wDur, 700, "exp"],
    ],
    { q: 0.9 },
  );
  d.applyEnv(wind, turb(wDur, r.fork(24), 5, 0.6));
  d.applyEnv(
    wind,
    env(
      [
        [0, 0],
        [0.9, 1, -2],
        [wDur, 0.03, "exp"],
      ],
      wDur,
    ),
  );
  d.mixInto(
    out,
    d.pan(wind, [
      [0, -0.6],
      [wDur, 0.6],
    ]),
    1.0,
    -7,
  );
  const wet = d.reverb(glue(out, 2.2), {
    mix: 0.4,
    ir: outdoor({ t60: 3, dur: 3.5, seed: 52 }),
  });
  return crop(wet, dur, 0.8);
}

// ---------------------------------------------------------------- SAM

/** SAM launch: ignition pop then a fast whoosh leaving (falling band centre,
 *  closing lowpass, distance falloff). Mono. */
function samShoot({ r }) {
  const dur = 1.2;
  const pop = crack(r.fork(1), { ms: 2, noiseMs: 10, hp: 1200, drive: 4 });
  const th = thump(
    [
      [0, 180],
      [0.08, 70, "exp"],
    ],
    0.25,
    0.12,
  );
  const src = 1.4;
  const whoosh = d.bandpass(
    d.pink(src, r.fork(2)),
    [
      [0, 3200],
      [0.15, 2400, "exp"],
      [src, 650, "exp"],
    ],
    { q: 1.1 },
  );
  const motor = d.highpass(d.white(src, r.fork(3)), 2500);
  const crk = d.crackle(src, {
    rate: 300,
    freq: [1500, 6000],
    q: 1,
    power: 2,
    r: r.fork(4),
  });
  let bus = d.mix([
    { sig: whoosh, gain: 0 },
    { sig: motor, gain: -9 },
    { sig: crk, gain: -6 },
  ]);
  d.applyEnv(bus, turb(src, r.fork(5), 40, 0.25));
  d.applyEnv(
    bus,
    env(
      [
        [0, 0],
        [0.03, 1, -2],
        [0.12, 1],
        [src, 0.5],
      ],
      src,
    ),
  );
  bus = d.varispeed(
    bus,
    [
      [0, 1.1],
      [dur, 0.8, "exp"],
    ],
    { sec: dur },
  );
  bus = d.distance(
    bus,
    [
      [0, 15],
      [0.15, 25],
      [dur, 600, "exp"],
    ],
    { ref: 25 },
  );
  const dry = d.mix(
    [
      { sig: bus, gain: 0 },
      { sig: pop, gain: -4 },
      { sig: th, gain: -6 },
    ],
    { dur },
  );
  const wet = d.reverb(dry, {
    mix: 0.22,
    ir: outdoor({ t60: 1.3, dur: 1.5, stereo: false, seed: 61 }),
  });
  return crop(d.toMono(wet), dur, 0.2);
}

/** Mid-air interception: sharp high crack, small airburst, shrapnel sizzle,
 *  open-sky reverb. Lighter than atom-hit. */
function samHit({ r }) {
  const dur = 1.5;
  const out = [d.buffer(dur + 2), d.buffer(dur + 2)];
  d.mixInto(
    out,
    d.stereoize(crack(r.fork(1), { ms: 2.5, noiseMs: 14, hp: 1800, drive: 4 })),
    0,
    -9,
  );
  const burst = filt(
    stNoise(roarNoise(0.35), 0.9, r.fork(2), 0.4),
    "lp",
    [
      [0, 4500],
      [0.45, 450, "exp"],
    ],
    { stages: 2 },
  );
  envS(burst, d.expDecay(0.55, { attack: 0.002, dur: 0.9 }));
  d.mixInto(
    out,
    d.eachChannel(burst, (c) => d.softClip(c, 3.5)),
    0,
    0,
  );
  d.mixInto(
    out,
    thump(
      [
        [0, 160],
        [0.12, 65, "exp"],
      ],
      0.4,
      0.3,
    ),
    0,
    -6,
  );
  const sizzle = d.crackle(0.9, {
    rate: [
      [0, 700],
      [0.9, 20, "exp"],
    ],
    freq: [1500, 8000],
    q: 1.5,
    grain: [0.001, 0.008],
    power: 2.5,
    stereo: true,
    r: r.fork(3),
  });
  envS(sizzle, d.expDecay(0.7, { attack: 0.01, dur: 0.9 }));
  d.mixInto(out, sizzle, 0.02, -1);
  const wet = d.reverb(glue(out, 3.5), {
    mix: 0.45,
    ir: outdoor({ t60: 1.7, dur: 2, earlySpread: 0.4, dark: 900, seed: 62 }),
  });
  return crop(wet, dur, 0.4);
}

// ---------------------------------------------------------------- naval

/** Naval cannon: muzzle blast, deep boom, sub, a faint barrel ring, and a
 *  sea-air reverb (one strong flat-water reflection, long dark tail). */
function warshipShot({ r }) {
  const dur = 1.5;
  const out = [d.buffer(dur + 2), d.buffer(dur + 2)];
  const muzzle = d.lowpass(
    d.white(0.4, r.fork(1)),
    [
      [0, 7000],
      [0.15, 350, "exp"],
    ],
    { stages: 2 },
  );
  d.applyEnv(muzzle, d.expDecay(0.35, { attack: 0.0008, dur: 0.4 }));
  d.mixInto(out, d.stereoize(d.softClip(muzzle, 3)), 0, 2);
  const boom = filt(
    stNoise(d.brown, 1.2, r.fork(2), 0.6),
    "lp",
    [
      [0, 1500],
      [0.4, 220, "exp"],
    ],
    { stages: 2 },
  );
  envS(boom, d.expDecay(0.8, { attack: 0.002, dur: 1.2 }));
  d.mixInto(
    out,
    d.eachChannel(boom, (c) => d.softClip(c, 2.5)),
    0,
    0,
  );
  d.mixInto(
    out,
    thump(
      [
        [0, 110],
        [0.03, 75, "exp"],
        [0.5, 38, "exp"],
      ],
      0.9,
      0.6,
      { drive: 2 },
    ),
    0,
    -1,
  );
  d.mixInto(out, crack(r.fork(3), { ms: 4, noiseMs: 8, hp: 1500 }), 0, -14);
  const ring = d.modal(
    d.applyEnv(d.white(0.01, r.fork(4)), d.expDecay(0.008, { dur: 0.01 })),
    d.modes(165, "tube", { t60: 0.5, r: r.fork(5) }),
    { dur: 0.7 },
  );
  d.mixInto(out, d.normalizePeak(ring, -1), 0.002, -26);
  const ir = outdoor({
    t60: 1.6,
    dur: 2,
    preDelay: 0.018,
    early: 3,
    earlySpread: 0.06,
    earlyGain: 1.4,
    dark: 600,
    seed: 71,
  });
  const wet = d.reverb(glue(out, 2.2), { mix: 0.36, ir });
  // a far shore echo
  const echo = d.eachChannel(wet, (c) =>
    d.lowpass(d.delay(c, 0.42, { feedback: 0, mix: 1, dry: 0 }), 700),
  );
  d.mixInto(wet, echo, 0, -13);
  return crop(wet, dur, 0.35);
}

/** Ship destroyed: hull explosion, groaning metal (low hull modes + a plate
 *  creak, both bent down in pitch), water splash, bubbles and steam hiss. */
function warshipLost({ r }) {
  const dur = 2.5;
  const out = [d.buffer(dur + 3), d.buffer(dur + 3)];
  // explosion
  d.mixInto(out, d.stereoize(crack(r.fork(1), { ms: 4, noiseMs: 22 })), 0, -9);
  const body = filt(
    stNoise(roarNoise(0.6), 1.6, r.fork(2), 0.4),
    "lp",
    [
      [0, 4500],
      [0.9, 420, "exp"],
    ],
    { stages: 2 },
  );
  envS(body, d.expDecay(1.1, { attack: 0.003, dur: 1.6 }));
  d.mixInto(
    out,
    d.eachChannel(body, (c) => d.softClip(c, 3.5)),
    0,
    0,
  );
  d.mixInto(
    out,
    thump(
      [
        [0, 120],
        [0.05, 70, "exp"],
        [0.7, 35, "exp"],
      ],
      1.2,
      0.9,
      { drive: 2.6 },
    ),
    0,
    -6,
  );
  // metal groan: hull modes excited by a dark scrape, pitch bent down
  const gDur = 2.3;
  const scrape = d.lowpass(d.brown(gDur, r.fork(3)), 600);
  d.applyEnv(scrape, turb(gDur, r.fork(4), 8, 0.8));
  d.applyEnv(
    scrape,
    env(
      [
        [0, 0],
        [0.3, 1, 2],
        [gDur, 0.1, "exp"],
      ],
      gDur,
    ),
  );
  const hull = d.modal(
    scrape,
    d.modes(62, "hull", { t60: 1.8, damping: 0.4, r: r.fork(5) }),
    {
      dur: gDur,
    },
  );
  const hullBent = d.varispeed(
    d.normalizePeak(hull, -1),
    [
      [0, 1.0],
      [gDur, 0.72, "exp"],
    ],
    { sec: gDur },
  );
  d.mixInto(out, d.pan(d.softClip(hullBent, 1.5), -0.2), 0.25, -6);
  const creakEx = d.crackle(gDur, {
    rate: [
      [0, 30],
      [gDur, 120],
    ],
    freq: [200, 900],
    q: 3,
    grain: [0.004, 0.02],
    power: 1.5,
    r: r.fork(6),
  });
  const plate = d.modal(
    creakEx,
    d.modes(240, "plate", { t60: 0.9, r: r.fork(7) }),
    {
      dur: gDur,
    },
  );
  const plateBent = d.varispeed(
    d.normalizePeak(plate, -1),
    [
      [0, 1.05],
      [gDur, 0.8, "exp"],
    ],
    { sec: gDur },
  );
  d.applyEnv(
    plateBent,
    env(
      [
        [0, 0],
        [0.4, 1],
        [gDur, 0.2],
      ],
      gDur,
    ),
  );
  d.mixInto(out, d.pan(plateBent, 0.3), 0.35, -6);
  // water: splash (the column falling back), bubbles, steam hiss
  const spDur = 1.4;
  const splash = d.highpass(d.pink(spDur, r.fork(8)), 900);
  d.applyEnv(splash, turb(spDur, r.fork(9), 25, 0.5));
  d.applyEnv(
    splash,
    env(
      [
        [0, 0],
        [0.12, 1, 2],
        [spDur, 0.01, "exp"],
      ],
      spDur,
    ),
  );
  d.mixInto(out, d.stereoize(splash, { seed: 5 }), 0.3, -4);
  const bubbles = d.crackle(1.8, {
    rate: [
      [0, 80],
      [1.8, 10, "exp"],
    ],
    freq: [250, 1100],
    q: 6,
    grain: [0.01, 0.04],
    power: 1.8,
    stereo: true,
    spread: 0.6,
    r: r.fork(10),
  });
  d.mixInto(out, bubbles, 0.6, -10);
  const steam = d.highpass(d.white(2, r.fork(11)), 3500);
  d.applyEnv(
    steam,
    env(
      [
        [0, 0],
        [0.2, 1],
        [2, 0.02, "exp"],
      ],
      2,
    ),
  );
  d.mixInto(out, d.stereoize(steam, { seed: 6 }), 0.4, -22);
  const wet = d.reverb(glue(out, 2.2), {
    mix: 0.3,
    ir: outdoor({
      t60: 1.6,
      dur: 2,
      early: 3,
      earlySpread: 0.06,
      dark: 650,
      seed: 72,
    }),
  });
  return crop(wet, dur, 0.45);
}

// ---------------------------------------------------------------- definitions

const fx = (name) => `effects/${name}.m4a`;

/** Trim wasted infrasonic energy (eats headroom, inaudible on most devices). */
const hp =
  (fn, f = 28) =>
  (ctx) =>
    d.eachChannel(fn(ctx), (c) => d.highpass(c, f, { stages: 2 }));

/** Loudness plan (the mixer has no per-cue trim, so the file sets the level):
 *  nuclear launches/hits -16 (hydrogen hit -15), SAM and naval cues a little
 *  under since they fire often and are smaller events, the whistle -19. */
const DEFS = [
  {
    name: "atom-launch",
    out: fx("atom-launch"),
    target: -16,
    render: hp(atomLaunch),
  },
  {
    name: "hydrogen-launch",
    out: fx("hydrogen-launch"),
    target: -16,
    render: hp(hydrogenLaunch),
  },
  {
    name: "mirv-launch",
    out: fx("mirv-launch"),
    target: -16,
    render: hp(mirvLaunch),
  },
  {
    name: "bomb-whistle",
    out: fx("bomb-whistle"),
    target: -19,
    render: hp(bombWhistle),
  },
  { name: "atom-hit", out: fx("atom-hit"), target: -16, render: hp(atomHit) },
  {
    name: "hydrogen-hit",
    out: fx("hydrogen-hit"),
    target: -15,
    render: hp(hydrogenHit),
  },
  {
    name: "sam-shoot",
    out: fx("sam-shoot"),
    target: -18,
    render: hp(samShoot),
  },
  { name: "sam-hit", out: fx("sam-hit"), target: -17, render: hp(samHit) },
  {
    name: "warship-shot",
    out: fx("warship-shot"),
    target: -17,
    render: hp(warshipShot),
  },
  {
    name: "warship-lost",
    out: fx("warship-lost"),
    target: -16,
    render: hp(warshipLost),
  },
];
export default DEFS;

// ---------------------------------------------------------------- analysis

const BANDS = [
  ["sub", 20, 60],
  ["bass", 60, 200],
  ["lowmid", 200, 800],
  ["mid", 800, 3000],
  ["high", 3000, 8000],
  ["air", 8000, 20000],
];

/** Energy share per band (percent) of the mono sum. */
export function bandEnergy(s) {
  const m = d.toMono(s);
  const res = {};
  let tot = 0;
  for (const [k, lo, hi] of BANDS) {
    const x = d.lowpass(d.highpass(m, lo, { stages: 2 }), hi, { stages: 2 });
    let e = 0;
    for (let i = 0; i < x.length; i++) e += x[i] * x[i];
    res[k] = e;
    tot += e;
  }
  for (const k in res) res[k] = (100 * res[k]) / (tot || 1);
  return res;
}

/** RMS (dBFS) of the mono sum per window. */
export function envelope(s, win = 0.25) {
  const m = d.toMono(s),
    w = d.samples(win),
    out = [];
  for (let i = 0; i < m.length; i += w) {
    let e = 0;
    const end = Math.min(m.length, i + w);
    for (let j = i; j < end; j++) e += m[j] * m[j];
    out.push(d.ampToDb(Math.sqrt(e / Math.max(1, end - i))));
  }
  return out;
}

/** Dominant frequency per frame (FFT peak, parabolic interpolation). */
export function pitchTrack(s, step = 0.2, N = 4096) {
  const m = d.toMono(s),
    out = [];
  for (let t = 0.05; t + N / SR <= m.length / SR + 1e-9; t += step) {
    const s0 = d.samples(t);
    const re = new Float64Array(N),
      im = new Float64Array(N);
    for (let i = 0; i < N; i++)
      re[i] = (m[s0 + i] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
    d.fft(re, im);
    let best = 1,
      bv = 0;
    const mag = (k) => Math.hypot(re[k], im[k]);
    for (let k = 4; k < N / 2 - 1; k++) {
      const v = mag(k);
      if (v > bv) {
        bv = v;
        best = k;
      }
    }
    const a = mag(best - 1),
      b = mag(best),
      c = mag(best + 1);
    const off = (0.5 * (a - c)) / (a - 2 * b + c || 1);
    out.push([t, ((best + off) * SR) / N]);
  }
  return out;
}

function analyse(name, s) {
  const be = bandEnergy(s);
  console.log(
    "  bands % " +
      Object.entries(be)
        .map(([k, v]) => `${k} ${v.toFixed(1)}`)
        .join("  "),
  );
  console.log(
    "  env dB/0.25s " +
      envelope(s)
        .map((v) => (Number.isFinite(v) ? v.toFixed(0) : "-inf"))
        .join(" "),
  );
  if (name === "bomb-whistle")
    console.log(
      "  pitch " +
        pitchTrack(s, 0.15, 2048)
          .map(([t, f]) => `${t.toFixed(2)}:${f.toFixed(0)}`)
          .join(" "),
    );
}

// ---------------------------------------------------------------- main

const isMain =
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMain) {
  const here = dirname(fileURLToPath(import.meta.url));
  const repo = resolve(here, "../../..");
  const args = process.argv.slice(2);
  const opt = (k, def) => {
    const i = args.indexOf(k);
    return i >= 0 ? args[i + 1] : def;
  };
  const only = opt("--only")
    ?.split(",")
    .map((s) => s.trim());
  const dry = args.includes("--dry");
  const verify = args.includes("--verify");
  const outDir = resolve(opt("--out", join(repo, "resources/sounds")));
  const keepWav = opt("--wav-dir");
  const wavDir = keepWav
    ? resolve(keepWav)
    : mkdtempSync(join(tmpdir(), "frontliner-war-"));
  const t0 = performance.now();
  for (const def of DEFS) {
    if (only && !only.includes(def.name)) continue;
    const t = performance.now();
    const raw = def.render({
      sr: SR,
      r: d.rng(def.seed ?? def.name),
      name: def.name,
      dsp: d,
    });
    // identical pipeline to run.mjs
    const c = d.chans(raw).map((ch) => d.dcBlock(ch.slice(), 12, SR));
    d.fade(c, 0.001, 0.015, SR);
    const pre = d.loudness(c);
    const target = def.target ?? -16,
      ceiling = def.ceiling ?? -2;
    const { sound } = d.normalize(c, {
      target,
      ceilingDb: ceiling,
      mode: def.mode ?? "integrated",
      sr: SR,
    });
    const gr = Math.max(0, pre.truePeakDb + (target - pre.lufs) - ceiling);
    d.describe(def.name, sound);
    console.log(
      `  pre: ${pre.lufs.toFixed(1)} LUFS TP ${pre.truePeakDb.toFixed(1)} (PLR ${(pre.truePeakDb - pre.lufs).toFixed(1)} dB) -> limiter ~${gr.toFixed(1)} dB GR`,
    );
    analyse(def.name, sound);
    if (!dry) {
      const wav = join(wavDir, `${def.name}.wav`);
      d.writeWav(wav, sound, { sr: SR, bits: 24 });
      const m4a = join(outDir, def.out);
      d.encode(wav, m4a, {
        bitrate: def.bitrate ?? (sound.length > 1 ? 160000 : 128000),
      });
      if (verify) {
        const back = d.decode(m4a, join(wavDir, `${def.name}.decoded.wav`));
        d.describe("  decoded", back.sound, { sr: back.sr });
      }
      console.log(`  -> ${m4a} (${(performance.now() - t).toFixed(0)} ms)`);
    } else console.log(`  (${(performance.now() - t).toFixed(0)} ms)`);
  }
  if (!keepWav) rmSync(wavDir, { recursive: true, force: true });
  console.log(`done in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
}
