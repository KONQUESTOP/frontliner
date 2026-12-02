// Frontliner Battle Pass sounds: the crate opening and the vault doors.
//
//   export PATH=$HOME/.local/node/bin:$PATH
//   node scripts/frontliner/sfx/vault.mjs                       # render all
//   node scripts/frontliner/sfx/vault.mjs --only crate-tick --verify
//   node scripts/frontliner/sfx/vault.mjs --list
//   node scripts/frontliner/sfx/vault.mjs --out /tmp/sfx --wav-dir /tmp/wav
//
// Every sound here is synthesized from code in ./dsp.mjs (noise, oscillators,
// filters, modal resonators, synthetic reverb). No recorded audio is used.
// Rendering goes through world.mjs's pipeline (renderDef), so loudness and
// true-peak handling match the rest of the pack.
//
// The client plays these from src/client/battlepass/CrateAudio.ts, timed to
// the animations in CrateOpening.ts and VaultFx.ts:
//   crate-ticket-in      the ticket slides in
//   crate-ticket-tear    the ticket tears in two
//   crate-thump          the steel crate lands on its pedestal
//   crate-rattle         it shakes as its light builds (0.6 s)
//   crate-open(-rare)    latches pop, the lid blasts off
//   crate-tick           one reel card passing the marker (pitched by speed)
//   crate-glint          the gold card passing (legendary tease)
//   crate-riser          tension under the slowing reel: builds 4.5 s, then holds
//   crate-land           the reel locks on the winning card
//   crate-reveal-*       result stingers: empty, common, rare, epic, legendary
//   vault-open           the whole vault door, t=0 = the intro mounting:
//                        wheel spin, rings, 8 bolts, seal hiss, door swing,
//                        lights on (VAULT_TIMING partAt 640 / openAt 1120 ms)
//   vault-open-soft      the reduced-motion fade: one latch and a soft hum
//   bp-claim             a reward claimed on the pass
//   bp-level-up          a level gained

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as d from "./dsp.mjs";
import { renderDef } from "./world.mjs";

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

/** Noise swell rising into a hit at `dur` (a reverse-cymbal whoosh), peak 1. */
function swell(r, dur, { lo = 500, hi = 7000, k = -4 } = {}) {
  const n = samples(dur);
  const y = bandpass(
    pink(dur, r),
    [
      [0, lo],
      [dur, hi, "exp"],
    ],
    { q: 0.6 },
  );
  applyEnv(
    y,
    d.curve(
      [
        [0, 0],
        [dur, 1, k],
      ],
      n,
    ),
  );
  return normalizePeak(y, 0);
}

/** Glassy bell note (a struck metal bar tuned so its partials ring), peak 1. */
function bell(r, f, { t60 = 1.4, hard = 0.9 } = {}) {
  return strike(r, f, [1, 2.01, 2.99, 4.17, 5.43], {
    t60,
    damping: 0.75,
    tilt: 0.45,
    hard,
    detune: 0.002,
  });
}

/** Scattered high glints across [t0, t0 + spread], panned, into `out`. */
function sparkle(r, out, t0, spread, n, gainDb, { lo = 2600, hi = 7200 } = {}) {
  for (let i = 0; i < n; i++) {
    const at = t0 + spread * Math.pow(r(), 1.3);
    const g = bell(r, r.logUniform(lo, hi), {
      t60: r.uniform(0.25, 0.6),
      hard: 1,
    });
    mixInto(out, g, at, gainDb - r.uniform(0, 8), { pan: r.bi() * 0.8 });
  }
}

/** Frequency with a little vibrato and drift (for brass voices). */
function voiceFreq(r, f, dur, { vib = 0.005, vibHz = 5.2 } = {}) {
  const n = samples(dur),
    out = new Float32Array(n);
  const ph = r() * TAU;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const v =
      vib * clamp((t - 0.2) / 0.3, 0, 1) * Math.sin(TAU * vibHz * t + ph);
    out[i] = f * (1 + v) * (1 - 0.02 * Math.exp(-t / 0.05));
  }
  return out;
}

/** Brass-section voice: detuned saws, cutoff follows the envelope, peak 1. */
function brass(
  r,
  f,
  dur,
  { a = 0.04, rel = 0.3, bright = 6, drive = 1.8 } = {},
) {
  const env = adsr({ a, d: 0.12, s: 0.85, r: rel, dur, curve: 3 });
  const voices = [-8, 0, 7].map((c) => ({
    sig: osc("saw", voiceFreq(r, f * Math.pow(2, c / 1200), dur), dur, {
      phase: r(),
    }),
    gain: c ? -4 : 0,
  }));
  const raw = mix(voices, { dur });
  const cutoff = new Float32Array(env.length);
  for (let i = 0; i < env.length; i++)
    cutoff[i] = 350 + f * bright * env[i] * env[i];
  let y = lowpass(raw, cutoff, { q: 0.9, stages: 2 });
  y = peaking(y, 1100, 4, { q: 1.2 });
  applyEnv(y, env);
  return normalizePeak(softClip(normalizePeak(y, 0), drive), 0);
}

/** Soft string/choir-like pad tone (detuned saws, slow attack), peak 1. */
function padTone(r, f, dur, { a = 0.25, rel = 0.8, lp = 2400 } = {}) {
  const env = adsr({ a, d: 0.3, s: 0.8, r: rel, dur, curve: 2 });
  const raw = mix(
    [-11, -3, 4, 12].map((c) => ({
      sig: osc("saw", f * Math.pow(2, c / 1200), dur, { phase: r() }),
    })),
  );
  const y = applyEnv(lowpass(raw, lp, { q: 0.7, stages: 2 }), env);
  return normalizePeak(y, 0);
}

/** Cubic-bezier easing (CSS semantics): progress at time fraction u. */
function cssEase(x1, y1, x2, y2) {
  const B = (p1, p2, s) =>
    3 * (1 - s) * (1 - s) * s * p1 + 3 * (1 - s) * s * s * p2 + s * s * s;
  return (u) => {
    if (u <= 0) return 0;
    if (u >= 1) return 1;
    let lo = 0,
      hi = 1;
    for (let i = 0; i < 40; i++) {
      const m = (lo + hi) / 2;
      if (B(x1, x2, m) < u) lo = m;
      else hi = m;
    }
    return B(y1, y2, hi);
  };
}

/**
 * Stick-slip friction (a heavy hinge, a ring turning in its seat): a pulse
 * train at `rate` Hz (param over `dur`) with jitter, driven through metal
 * modes around `f0`. Returns mono, peak 1.
 */
function friction(
  r,
  dur,
  rate,
  f0,
  { jitter = 0.25, preset = "hull", t60 = 0.12 } = {},
) {
  const n = samples(dur);
  const R = d.param(rate, n);
  const ex = new Float32Array(n);
  let next = 0;
  while (next < n) {
    const i = Math.floor(next);
    const amp = 0.4 + 0.6 * r();
    ex[i] += amp * (r() < 0.5 ? -1 : 1);
    if (i + 1 < n) ex[i + 1] -= amp * 0.5;
    const hz = typeof R === "number" ? R : R[Math.min(n - 1, i)];
    next += (SR / Math.max(1, hz)) * (1 + jitter * r.bi());
  }
  const grit = applyEnv(highpass(white(dur, r), 1500), 0.05);
  for (let i = 0; i < n; i++)
    ex[i] += grit[i] * (Math.abs(ex[i]) > 0 ? 1 : 0.15);
  const y = modal(
    ex,
    modes(f0, preset, { t60, damping: 0.5, tilt: 0.8, detune: 0.02, r }),
    {
      dur,
    },
  );
  return normalizePeak(y, 0);
}

/** Room presets: a steel vault and a small reveal hall. */
const IR = {
  vault: () =>
    makeIR({
      dur: 2.0,
      t60: 1.5,
      preDelay: 0.012,
      earlySpread: 0.06,
      early: 16,
      earlyGain: 1.25,
      bright: 4200,
      dark: 900,
      seed: 41,
    }),
  room: () =>
    makeIR({
      dur: 0.9,
      t60: 0.55,
      preDelay: 0.006,
      earlySpread: 0.04,
      early: 12,
      earlyGain: 1.0,
      bright: 6500,
      dark: 1500,
      seed: 42,
    }),
  hall: () =>
    makeIR({
      dur: 3.0,
      t60: 2.3,
      preDelay: 0.024,
      earlySpread: 0.1,
      early: 12,
      bright: 8500,
      dark: 2000,
      seed: 43,
    }),
};
const monoVerb = (s, opts) => toMono(reverb(s, opts));

// ------------------------------------------------------------------ ticket

function ticketIn({ r }) {
  // Stiff card sliding over a steel counter: a band of noise sweeping up as
  // it accelerates, a little flutter, and a soft stop.
  const dur = 0.42;
  const out = buffer(dur);
  const n = samples(0.34);
  const slide = bandpass(
    pink(0.34, r),
    [
      [0, 700],
      [0.3, 2200, "exp"],
    ],
    { q: 0.9 },
  );
  const flutter = new Float32Array(n);
  for (let i = 0; i < n; i++)
    flutter[i] = 0.8 + 0.2 * Math.sin((TAU * 34 * i) / SR + r() * 0.3);
  applyEnv(slide, flutter);
  applyEnv(
    slide,
    d.curve(
      [
        [0, 0],
        [0.12, 1, 2],
        [0.3, 0.5],
        [0.34, 0],
      ],
      n,
    ),
  );
  mixInto(out, normalizePeak(slide, 0), 0, 0);
  mixInto(out, strike(r, 820, "wood", { t60: 0.05, hard: 0.6 }), 0.3, -16);
  return fit(monoVerb(out, { ir: IR.room(), mix: 0.15 }), dur, 0.05);
}

function ticketTear({ r }) {
  // Heavy cardstock ripping: dense fibre crackle, the rip's body, a snap.
  const dur = 0.5;
  const out = buffer(dur);
  const rip = crackle(0.3, {
    rate: [
      [0, 900],
      [0.08, 3500],
      [0.3, 600],
    ],
    freq: [1400, 7000],
    q: 1.4,
    grain: [0.0008, 0.004],
    power: 2.2,
    r,
  });
  applyEnv(
    rip,
    d.curve(
      [
        [0, 0.3],
        [0.05, 1],
        [0.22, 0.7],
        [0.3, 0, 3],
      ],
      rip.length,
    ),
  );
  mixInto(out, normalizePeak(rip, 0), 0.01, 0);
  const body = hiss(
    r,
    0.28,
    600,
    2600,
    d.curve(
      [
        [0, 0],
        [0.03, 1],
        [0.2, 0.5],
        [0.28, 0, 3],
      ],
      samples(0.28),
    ),
    { kind: "pink" },
  );
  mixInto(out, body, 0.02, -6);
  mixInto(out, strike(r, 2400, "wood", { t60: 0.02, hard: 1 }), 0.29, -10);
  return fit(monoVerb(out, { ir: IR.room(), mix: 0.15 }), dur, 0.08);
}

// ------------------------------------------------------------------ crate

function crateThump({ r }) {
  // A steel ammo crate dropping onto a steel pedestal: the body thud, the box
  // ringing like a hollow container, contents shifting inside, dust.
  const dur = 0.75;
  const out = buffer(dur);
  mixInto(
    out,
    thud(r, 120, 44, 0.45, { noise: 1.1, noiseLp: 500, drive: 2.2 }),
    0,
    0,
  );
  mixInto(
    out,
    strike(r, 170, "hull", { t60: 0.4, hard: 0.55, damping: 0.55 }),
    0.002,
    -7,
  );
  mixInto(out, strike(r, 610, "plate", { t60: 0.18, hard: 0.8 }), 0.004, -15);
  const contents = crackle(0.16, {
    rate: 420,
    freq: [500, 3200],
    q: 3,
    grain: [0.001, 0.006],
    power: 2.4,
    r,
  });
  applyEnv(contents, expDecay(0.12, { dur: 0.16 }));
  mixInto(out, normalizePeak(contents, 0), 0.02, -15);
  mixInto(out, strike(r, 900, "bar", { t60: 0.08, hard: 0.9 }), 0.075, -20);
  const dust = hiss(
    r,
    0.25,
    300,
    2000,
    expDecay(0.2, { attack: 0.01, dur: 0.25 }),
    {
      kind: "pink",
    },
  );
  mixInto(out, dust, 0.01, -20);
  return fit(monoVerb(out, { ir: IR.vault(), mix: 0.22 }), dur, 0.15);
}

function crateRattle({ r }) {
  // 0.6 s of the crate shaking harder as its light builds: the lid knocking
  // in its frame faster and faster, the latches chattering, and an energy
  // hum swelling underneath.
  const dur = 0.72;
  const out = [buffer(dur), buffer(dur)];
  let t = 0.01,
    k = 0;
  while (t < 0.6) {
    const p = t / 0.6;
    const g = -14 + 12 * p + r.uniform(-3, 0);
    const knock = mix([
      {
        sig: strike(r, r.uniform(380, 520), "plate", { t60: 0.06, hard: 0.7 }),
      },
      { sig: thud(r, 150, 90, 0.06, { noise: 0.8, noiseLp: 700 }), gain: -3 },
    ]);
    mixInto(out, normalizePeak(knock, 0), t, g, { pan: k % 2 ? 0.25 : -0.25 });
    if (r.chance(0.6))
      mixInto(
        out,
        strike(r, r.uniform(2100, 3000), "bar", { t60: 0.03, hard: 1 }),
        t + 0.008,
        g - 11,
        {
          pan: r.bi() * 0.5,
        },
      );
    t += 0.075 - 0.04 * p + r.uniform(-0.006, 0.006);
    k++;
  }
  // Energy building inside: a resonant noise band and a low drone rising.
  const hum = mix([
    {
      sig: bandpass(
        pink(0.66, r),
        [
          [0, 300],
          [0.62, 1600, "exp"],
        ],
        { q: 5 },
      ),
    },
    {
      sig: osc(
        "saw",
        [
          [0, 80],
          [0.62, 150, "exp"],
        ],
        0.66,
      ),
      gain: -10,
    },
  ]);
  applyEnv(
    hum,
    d.curve(
      [
        [0, 0],
        [0.58, 1, -3],
        [0.66, 0],
      ],
      hum.length,
    ),
  );
  mixInto(out, normalizePeak(lowpass(hum, 2500), 0), 0, -10);
  return fit(reverb(out, { ir: IR.vault(), mix: 0.18 }), dur, 0.06);
}

function crateOpenLayers(r, rare) {
  const dur = rare ? 1.6 : 1.1;
  const out = [buffer(dur), buffer(dur)];
  // Two spring latches let go a hair before the lid.
  mixInto(out, strike(r, 1850, "bar", { t60: 0.04, hard: 1 }), 0, -8, {
    pan: -0.4,
  });
  mixInto(out, strike(r, 1980, "bar", { t60: 0.04, hard: 1 }), 0.022, -8, {
    pan: 0.4,
  });
  const t0 = 0.035;
  // The lid blasts off: a pressurized pop (low boom + air crack) and the big
  // steel clank of the lid leaving its frame.
  mixInto(
    out,
    thud(r, 95, 38, 0.5, { noise: 1.2, noiseLp: 450, drive: 2.6 }),
    t0,
    0,
  );
  mixInto(
    out,
    hiss(r, 0.18, 900, 9000, expDecay(0.12, { attack: 0.001, dur: 0.18 })),
    t0,
    -7,
  );
  mixInto(
    out,
    strike(r, 240, "hull", { t60: 0.7, hard: 0.85, damping: 0.5 }),
    t0 + 0.004,
    -5,
  );
  mixInto(
    out,
    strike(r, 760, "plate", { t60: 0.35, hard: 0.9 }),
    t0 + 0.006,
    -12,
    { pan: 0.2 },
  );
  // The lid flying up and away: a rising whoosh.
  const wd = 0.5;
  const whoosh = bandpass(
    pink(wd, r),
    [
      [0, 350],
      [wd, 2600, "exp"],
    ],
    { q: 0.8 },
  );
  applyEnv(
    whoosh,
    d.curve(
      [
        [0, 0],
        [0.08, 1, 2],
        [wd, 0, 2],
      ],
      whoosh.length,
    ),
  );
  mixInto(
    out,
    d.pan(normalizePeak(whoosh, 0), [
      [0, -0.1],
      [wd, 0.6],
    ]),
    t0 + 0.03,
    -9,
  );
  // Grit and chips off the hinges.
  const debris = crackle(0.25, {
    rate: 260,
    freq: [1200, 6000],
    q: 2,
    grain: [0.001, 0.005],
    power: 2.5,
    stereo: true,
    r,
  });
  for (const c of debris) applyEnv(c, expDecay(0.2, { dur: 0.25 }));
  mixInto(out, normalizePeak(debris, 0), t0 + 0.02, -18);
  if (rare) {
    // A rare crate lets out a blue shimmer.
    [1760, 2637, 3520].forEach((f, i) =>
      mixInto(
        out,
        bell(r, f, { t60: 1.1 }),
        t0 + 0.12 + i * 0.07,
        -15 - i * 2,
        {
          pan: (i - 1) * 0.4,
        },
      ),
    );
    sparkle(r, out, t0 + 0.15, 0.7, 10, -20);
  }
  return { out, dur };
}

function crateOpen({ r }) {
  const { out, dur } = crateOpenLayers(r, false);
  return fit(reverb(out, { ir: IR.vault(), mix: 0.24 }), dur, 0.2);
}

function crateOpenRare({ r }) {
  const { out, dur } = crateOpenLayers(r, true);
  return fit(reverb(out, { ir: IR.vault(), mix: 0.26 }), dur, 0.3);
}

// ------------------------------------------------------------------ reel

function crateTick({ r }) {
  // A spring pawl snapping over one card divider: a bright click on a short
  // metal ring with a little body. The client pitches it up as the reel slows.
  const dur = 0.09;
  const out = buffer(dur);
  mixInto(
    out,
    normalizePeak(highpass(exciter(r, 1, { len: 0.0003 }), 3000), 0),
    0.001,
    -8,
  );
  mixInto(out, strike(r, 1750, "bar", { t60: 0.03, hard: 1 }), 0.001, 0);
  mixInto(out, strike(r, 430, "wood", { t60: 0.025, hard: 0.8 }), 0.002, -9);
  return fit(out, dur, 0.02);
}

function crateGlint({ r }) {
  // The gold card catching the light: one high bell glint and two glimmers.
  const dur = 0.7;
  const out = [buffer(dur), buffer(dur)];
  mixInto(out, bell(r, 2793, { t60: 0.9 }), 0, 0, { pan: 0.1 });
  mixInto(out, bell(r, 4186, { t60: 0.5 }), 0.05, -8, { pan: -0.3 });
  mixInto(out, bell(r, 5588, { t60: 0.4 }), 0.1, -12, { pan: 0.4 });
  return fit(reverb(out, { ir: IR.hall(), mix: 0.25 }), dur, 0.25);
}

function crateRiser({ r }) {
  // Tension under the slowing reel: builds for 4.5 s, then holds at its peak
  // (the client starts it part-way in so the peak meets the landing, and cuts
  // it at the landing). A drone of detuned saws rising a fifth and a half
  // through an opening filter, a tremolo speeding up, air on top, and a low
  // rumble underneath.
  const dur = 6.0,
    top = 4.5;
  const n = samples(dur);
  const fq = [
    [0, 65],
    [top, 175, "exp"],
    [dur, 178],
  ];
  const drone = mix(
    [-9, 0, 8].map((c) => ({
      sig: osc(
        "saw",
        fq.map(([t, f, s]) =>
          [t, f * Math.pow(2, c / 1200), s].filter((x) => x !== undefined),
        ),
        dur,
        { phase: r() },
      ),
    })),
  );
  const filtered = lowpass(
    drone,
    [
      [0, 220],
      [top, 2400, "exp"],
      [dur, 2500],
    ],
    { q: 2.5, stages: 2 },
  );
  // Tremolo: 5 Hz rising to 13 Hz, then steady.
  const trem = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const hz = 5 + 8 * clamp(t / top, 0, 1);
    ph += hz / SR;
    trem[i] = 0.72 + 0.28 * Math.sin(TAU * ph);
  }
  applyEnv(filtered, trem);
  const air = highpass(
    white(dur, r),
    [
      [0, 1500],
      [top, 6500, "exp"],
      [dur, 6500],
    ],
    { stages: 2 },
  );
  const rumble = lowpass(brown(dur, r), 110, { stages: 2 });
  const y = mix([
    { sig: normalizePeak(filtered, 0) },
    { sig: normalizePeak(air, 0), gain: -17 },
    { sig: normalizePeak(rumble, 0), gain: -9 },
  ]);
  // Rise ~30 dB to the peak, then hold flat.
  const env = d.curve(
    [
      [0, 0.03],
      [top, 1, "exp"],
      [dur, 1],
    ],
    n,
  );
  applyEnv(y, env);
  const st = d.stereoize(y, { amount: 0.4, seed: 7 });
  return reverb(st, { ir: IR.room(), mix: 0.15 }).map((c) => c.slice(0, n));
}

function crateLand({ r }) {
  // The reel locks on the winning card: a hard detent clack and a short
  // mechanical thunk through the frame.
  const dur = 0.55;
  const out = buffer(dur);
  mixInto(out, strike(r, 1350, "bar", { t60: 0.06, hard: 1 }), 0, -3);
  mixInto(
    out,
    thud(r, 170, 62, 0.22, { noise: 0.9, noiseLp: 800, drive: 2.4 }),
    0.002,
    0,
  );
  mixInto(out, strike(r, 520, "plate", { t60: 0.22, hard: 0.8 }), 0.004, -10);
  mixInto(out, strike(r, 2600, "bar", { t60: 0.03, hard: 1 }), 0.05, -16);
  return fit(monoVerb(out, { ir: IR.vault(), mix: 0.2 }), dur, 0.12);
}

// ------------------------------------------------------------------ reveals

function revealEmpty({ r }) {
  // An empty crate: a hollow knock on an empty box, a deflating puff and a
  // small two-step drop. Disappointing, not punishing.
  const dur = 1.0;
  const out = buffer(dur);
  mixInto(out, strike(r, 210, "wood", { t60: 0.25, hard: 0.5 }), 0, -2);
  mixInto(out, thud(r, 110, 60, 0.3, { noise: 0.5 }), 0, -6);
  const drop = (f, t, g) =>
    mixInto(
      out,
      applyEnv(
        osc(
          "tri",
          [
            [0, f],
            [0.25, f * 0.62, "exp"],
          ],
          0.3,
        ),
        expDecay(0.25, { attack: 0.01, dur: 0.3 }),
      ),
      t,
      g,
    );
  drop(330, 0.12, -10);
  drop(247, 0.34, -11);
  const puff = hiss(
    r,
    0.45,
    250,
    1400,
    d.curve(
      [
        [0, 0],
        [0.05, 1],
        [0.45, 0, 2],
      ],
      samples(0.45),
    ),
    { kind: "pink" },
  );
  mixInto(out, puff, 0.05, -14);
  return fit(monoVerb(out, { ir: IR.room(), mix: 0.2 }), dur, 0.2);
}

function revealCommon({ r }) {
  // A clean, pleasant "got it": a soft lift, a light thud and two bell notes.
  const dur = 1.4;
  const out = [buffer(dur), buffer(dur)];
  mixInto(out, swell(r, 0.16, { lo: 800, hi: 6000 }), 0, -16);
  const t = 0.15;
  mixInto(out, thud(r, 140, 70, 0.25, { noise: 0.5 }), t, -6);
  mixInto(out, bell(r, 1046.5, { t60: 1.2 }), t, -3, { pan: -0.15 });
  mixInto(out, bell(r, 1568, { t60: 1.2 }), t + 0.12, -4, { pan: 0.15 });
  sparkle(r, out, t + 0.05, 0.4, 4, -20);
  return fit(reverb(out, { ir: IR.hall(), mix: 0.22 }), dur, 0.35);
}

function revealRare({ r }) {
  // Blue: a whoosh into a soft impact, a rising four-bell arpeggio, shimmer.
  const dur = 1.9;
  const out = [buffer(dur), buffer(dur)];
  mixInto(out, swell(r, 0.25), 0, -11);
  const t = 0.24;
  mixInto(out, thud(r, 110, 50, 0.45, { noise: 0.8, drive: 2 }), t, -3);
  mixInto(out, hiss(r, 0.3, 2000, 9000, expDecay(0.25, { dur: 0.3 })), t, -14);
  [659.25, 830.61, 987.77, 1318.51].forEach((f, i) =>
    mixInto(out, bell(r, f, { t60: 1.4 }), t + 0.02 + i * 0.075, -4 - i * 0.5, {
      pan: -0.3 + i * 0.2,
    }),
  );
  sparkle(r, out, t + 0.25, 0.9, 12, -16);
  return fit(reverb(out, { ir: IR.hall(), mix: 0.28 }), dur, 0.45);
}

function revealEpic({ r }) {
  // Purple: a bigger swell, a heavy impact with a sub drop, a lush A major
  // (add 9) chord on brass and pad, and a long shimmer.
  const dur = 2.5;
  const out = [buffer(dur), buffer(dur)];
  mixInto(out, swell(r, 0.32, { lo: 300, hi: 8000 }), 0, -9);
  const t = 0.3;
  mixInto(
    out,
    thud(r, 75, 34, 0.9, { noise: 1, noiseLp: 400, drive: 2.6 }),
    t,
    0,
  );
  mixInto(out, hiss(r, 0.4, 1500, 10000, expDecay(0.3, { dur: 0.4 })), t, -11);
  mixInto(out, strike(r, 180, "hull", { t60: 0.9, hard: 0.7 }), t, -14);
  const chord = [220, 329.63, 440, 554.37, 659.25, 987.77];
  chord.forEach((f, i) => {
    mixInto(out, padTone(r, f, 1.9, { a: 0.06, rel: 0.9 }), t, -12 - i, {
      pan: (i % 2 ? 1 : -1) * 0.35,
    });
  });
  mixInto(out, brass(r, 440, 1.3, { a: 0.03, rel: 0.6 }), t + 0.01, -10, {
    pan: -0.2,
  });
  mixInto(out, brass(r, 554.37, 1.3, { a: 0.03, rel: 0.6 }), t + 0.01, -12, {
    pan: 0.2,
  });
  mixInto(out, bell(r, 1318.51, { t60: 1.6 }), t + 0.04, -8);
  sparkle(r, out, t + 0.1, 1.4, 18, -15);
  return fit(reverb(out, { ir: IR.hall(), mix: 0.32 }), dur, 0.6);
}

function revealLegendary({ r }) {
  // Gold: a cinematic hit. Big riser into a huge impact (sub drop, war drum
  // membrane, steel boom, air crack), a brass fanfare G-C-E-G landing on a
  // held C major chord, a choir-like pad, and a cascade of sparkle.
  const dur = 3.4;
  const out = [buffer(dur), buffer(dur)];
  mixInto(out, swell(r, 0.4, { lo: 250, hi: 9000, k: -5 }), 0, -7);
  const t = 0.38;
  const sub = applyEnv(
    osc(
      "sine",
      [
        [0, 58],
        [1.2, 33, "exp"],
      ],
      1.6,
    ),
    expDecay(1.3, { attack: 0.004, dur: 1.6 }),
  );
  mixInto(out, softClip(normalizePeak(sub, 0), 1.6), t, -1);
  const drum = [1, 1.59, 2.14, 2.3, 2.65].map((k, i) => ({
    f: 62 * k * (1 + 0.01 * r.bi()),
    t60: 0.9 / Math.pow(k, 0.9),
    amp: Math.pow(0.6, i),
  }));
  mixInto(
    out,
    normalizePeak(
      modal(exciter(r, 0.3, { len: 0.006 }), drum, { dur: 1.2 }),
      0,
    ),
    t,
    -4,
  );
  mixInto(
    out,
    thud(r, 90, 40, 0.8, { noise: 1.2, noiseLp: 500, drive: 3 }),
    t,
    -2,
  );
  mixInto(out, strike(r, 140, "hull", { t60: 1.4, hard: 0.8 }), t, -11);
  mixInto(out, hiss(r, 0.5, 1800, 11000, expDecay(0.4, { dur: 0.5 })), t, -9);
  // Fanfare: three quick pickups into the held top note, then the chord.
  const notes = [392, 523.25, 659.25, 783.99];
  notes.forEach((f, i) => {
    const last = i === notes.length - 1;
    mixInto(
      out,
      brass(r, f, last ? 1.9 : 0.16, { a: 0.02, rel: last ? 0.7 : 0.08 }),
      t + i * 0.12,
      -7,
      {
        pan: 0,
      },
    );
  });
  const chordAt = t + 0.36;
  [261.63, 329.63, 523.25].forEach((f, i) =>
    mixInto(
      out,
      brass(r, f, 1.8, { a: 0.03, rel: 0.7, bright: 5 }),
      chordAt,
      -10,
      {
        pan: (i - 1) * 0.45,
      },
    ),
  );
  [130.81, 196, 261.63, 329.63, 392, 523.25].forEach((f, i) =>
    mixInto(
      out,
      padTone(r, f, 2.4, { a: 0.15, rel: 1.0, lp: 1800 }),
      chordAt,
      -14 - i * 0.5,
      {
        pan: (i % 2 ? 1 : -1) * 0.5,
      },
    ),
  );
  mixInto(out, bell(r, 2093, { t60: 2 }), chordAt, -8, { pan: 0.1 });
  mixInto(out, bell(r, 3135.96, { t60: 1.6 }), chordAt + 0.1, -12, {
    pan: -0.2,
  });
  sparkle(r, out, chordAt, 2.0, 30, -13);
  return fit(reverb(out, { ir: IR.hall(), mix: 0.36 }), dur, 0.8);
}

// ------------------------------------------------------------------ vault

/**
 * The vault door, laid on VaultFx.ts's timeline (t = 0 is the intro
 * mounting): the wheel spins (0.05 s, 0.55 s), the two rings turn (0.1 s,
 * 0.6 s), eight bolts retract one after another (0.07 s + i * 35 ms, 0.3 s
 * each), the seal breaks with a hiss and the leaf swings open on its hinge
 * (0.64 s to 1.12 s), and the vault lights come on as its light floods out
 * (1.12 s).
 */
function vaultOpen({ r }) {
  const dur = 2.6;
  const out = [buffer(dur), buffer(dur)];
  // Wheel: a ratchet clicking with the wheel's speed (its CSS easing).
  const wheelEase = cssEase(0.6, 0, 0.25, 1);
  const clicks = 16;
  let prev = 0;
  for (let i = 0; i < 400; i++) {
    const u = i / 400;
    const p = wheelEase(u);
    if (Math.floor(p * clicks) > Math.floor(prev * clicks)) {
      const at = 0.05 + u * 0.55;
      mixInto(
        out,
        strike(r, r.uniform(2300, 2900), "bar", { t60: 0.025, hard: 1 }),
        at,
        -15,
        {
          pan: 0.15,
        },
      );
      mixInto(
        out,
        strike(r, r.uniform(600, 760), "plate", { t60: 0.05, hard: 0.8 }),
        at,
        -17,
        {
          pan: 0.1,
        },
      );
    }
    prev = p;
  }
  // Wheel and rings turning in their seats: steel grinding, loudest at speed.
  const gd = 0.68;
  const speed = new Float32Array(samples(gd));
  const ringEase = cssEase(0.5, 0, 0.2, 1);
  for (let i = 0; i < speed.length; i++) {
    const t = i / SR + 0.05;
    const vw =
      (wheelEase((t - 0.05) / 0.55 + 0.01) - wheelEase((t - 0.05) / 0.55)) *
      100;
    const vr =
      (ringEase((t - 0.1) / 0.6 + 0.01) - ringEase((t - 0.1) / 0.6)) * 100;
    speed[i] = clamp(Math.max(vw, vr) / 3, 0, 1);
  }
  const grind = friction(
    r,
    gd,
    (t, i) => 18 + 70 * speed[Math.min(speed.length - 1, i)],
    310,
    {
      t60: 0.08,
    },
  );
  applyEnv(grind, speed);
  mixInto(out, normalizePeak(grind, 0), 0.05, -14);
  const rumble = applyEnv(lowpass(brown(gd, r), 140, { stages: 2 }), speed);
  mixInto(out, normalizePeak(rumble, 0), 0.05, -12);
  // Bolts: each slides back (a short scrape) and seats with a clunk.
  const boltEase = cssEase(0.6, 0, 0.3, 1);
  for (let i = 0; i < 8; i++) {
    const s0 = 0.07 + i * 0.035;
    const p = Math.sin((i * Math.PI) / 4) * 0.7;
    const sd = 0.3;
    const v = new Float32Array(samples(sd));
    for (let k = 0; k < v.length; k++) {
      const u = k / v.length;
      v[k] = clamp((boltEase(u + 0.02) - boltEase(u)) * 25, 0, 1);
    }
    const scrape = applyEnv(
      modal(
        applyEnv(bandpass(white(sd, r), 2500, { q: 0.7 }), 0.2),
        modes(r.uniform(820, 980), "bar", { t60: 0.05, r }),
        { dur: sd },
      ),
      v,
    );
    mixInto(out, normalizePeak(scrape, 0), s0, -22, { pan: p });
    const seat = s0 + sd - 0.02;
    mixInto(
      out,
      thud(r, 150, 75, 0.16, { noise: 1, noiseLp: 700, drive: 2 }),
      seat,
      -9,
      { pan: p * 0.6 },
    );
    mixInto(
      out,
      strike(r, r.uniform(480, 560), "tube", { t60: 0.14, hard: 0.85 }),
      seat,
      -12,
      {
        pan: p,
      },
    );
  }
  // Seal breaks: a deep pressure "whump" and a long air hiss.
  const sealAt = 0.62;
  mixInto(
    out,
    thud(r, 70, 36, 0.5, { noise: 1.3, noiseLp: 300, drive: 2.4 }),
    sealAt,
    -2,
  );
  const hs = 0.85;
  const hissS = hiss(
    r,
    hs,
    1200,
    9500,
    d.curve(
      [
        [0, 0],
        [0.015, 1],
        [0.18, 0.55],
        [0.6, 0.18],
        [hs, 0, 2],
      ],
      samples(hs),
    ),
    { kind: "pink" },
  );
  mixInto(
    out,
    d.stereoize(hissS, { amount: 0.7, seed: 3 }),
    sealAt + 0.01,
    -10,
  );
  // The leaf swings: a heavy hinge groan, the mass of the door moving air,
  // all speeding up with its ease-in curve.
  const sw = 0.55;
  const swingEase = cssEase(0.55, 0, 0.75, 0.5);
  const sv = new Float32Array(samples(sw));
  for (let i = 0; i < sv.length; i++) {
    const u = i / SR / 0.48;
    sv[i] =
      u > 1
        ? Math.max(0, 1 - (u - 1) * 8)
        : clamp((swingEase(u + 0.02) - swingEase(u)) * 40, 0.15, 1);
  }
  const creak = friction(
    r,
    sw,
    (t, i) => 26 + 34 * sv[Math.min(sv.length - 1, i)],
    115,
    {
      t60: 0.2,
      jitter: 0.15,
    },
  );
  applyEnv(creak, sv);
  mixInto(out, normalizePeak(lowpass(creak, 2200), 0), 0.64, -9, {
    pan: -0.35,
  });
  const mass = applyEnv(lowpass(brown(sw, r), 90, { stages: 2 }), sv);
  mixInto(out, normalizePeak(mass, 0), 0.64, -6);
  const airMove = applyEnv(
    bandpass(
      pink(sw, r),
      [
        [0, 300],
        [sw, 1100, "exp"],
      ],
      { q: 0.7 },
    ),
    sv,
  );
  mixInto(
    out,
    d.pan(normalizePeak(airMove, 0), [
      [0, -0.5],
      [sw, 0.5],
    ]),
    0.64,
    -13,
  );
  // Lights on: a contactor "k-chunk", the transformer hum swelling, and a
  // warm air bloom as the light floods out.
  const lit = 1.12;
  mixInto(out, strike(r, 1500, "bar", { t60: 0.03, hard: 1 }), lit, -12);
  mixInto(
    out,
    thud(r, 100, 55, 0.18, { noise: 0.8, noiseLp: 600 }),
    lit + 0.01,
    -10,
  );
  const hd = 1.4;
  const humRaw = mix([
    { sig: osc("sine", 100, hd) },
    { sig: osc("sine", 50, hd), gain: -6 },
    { sig: osc("sine", 200, hd), gain: -10 },
    { sig: osc("sine", 300, hd), gain: -16 },
  ]);
  const hum = softClip(normalizePeak(humRaw, 0), 2.5);
  applyEnv(
    hum,
    d.curve(
      [
        [0, 0],
        [0.06, 1, 3],
        [0.4, 0.55],
        [hd, 0, 2],
      ],
      hum.length,
    ),
  );
  mixInto(out, normalizePeak(lowpass(hum, 1200), 0), lit + 0.02, -14);
  const bloom = applyEnv(
    bandpass(
      pink(0.9, r),
      [
        [0, 1800],
        [0.9, 5000, "exp"],
      ],
      { q: 0.6 },
    ),
    d.curve(
      [
        [0, 0],
        [0.12, 1, 2],
        [0.9, 0, 2],
      ],
      samples(0.9),
    ),
  );
  mixInto(
    out,
    d.stereoize(normalizePeak(bloom, 0), { amount: 0.8, seed: 5 }),
    lit - 0.06,
    -19,
  );
  sparkle(r, out, lit + 0.05, 0.6, 5, -27, { lo: 3000, hi: 6000 });
  return fit(reverb(out, { ir: IR.vault(), mix: 0.3 }), dur, 0.45);
}

function vaultOpenSoft({ r }) {
  // Reduced motion: no door on screen, just the pass fading in. One muffled
  // latch, a short breath of air and the lights' hum coming up softly.
  const dur = 1.2;
  const out = [buffer(dur), buffer(dur)];
  mixInto(
    out,
    thud(r, 90, 50, 0.3, { noise: 0.8, noiseLp: 400, drive: 1.6 }),
    0,
    0,
  );
  mixInto(out, strike(r, 460, "tube", { t60: 0.15, hard: 0.5 }), 0.002, -14);
  const air = hiss(
    r,
    0.45,
    900,
    5000,
    d.curve(
      [
        [0, 0],
        [0.04, 1],
        [0.45, 0, 2],
      ],
      samples(0.45),
    ),
    { kind: "pink" },
  );
  mixInto(out, d.stereoize(air, { amount: 0.6, seed: 9 }), 0.04, -16);
  const hd = 0.9;
  const hum = lowpass(
    mix([
      { sig: osc("sine", 100, hd) },
      { sig: osc("sine", 200, hd), gain: -10 },
    ]),
    800,
  );
  applyEnv(
    hum,
    d.curve(
      [
        [0, 0],
        [0.25, 1, -2],
        [hd, 0, 2],
      ],
      hum.length,
    ),
  );
  mixInto(out, normalizePeak(hum, 0), 0.15, -17);
  return fit(reverb(out, { ir: IR.vault(), mix: 0.22 }), dur, 0.3);
}

// ------------------------------------------------------------------ pass

function bpClaim({ r }) {
  // A reward claimed: a stamped "ka-chunk" into the locker and two bright
  // coin-like bells.
  const dur = 0.9;
  const out = [buffer(dur), buffer(dur)];
  mixInto(out, strike(r, 1700, "bar", { t60: 0.03, hard: 1 }), 0, -9);
  mixInto(
    out,
    thud(r, 190, 85, 0.16, { noise: 0.9, noiseLp: 900, drive: 2 }),
    0.04,
    -2,
  );
  mixInto(out, strike(r, 640, "plate", { t60: 0.16, hard: 0.85 }), 0.042, -11);
  mixInto(out, bell(r, 1568, { t60: 0.9 }), 0.07, -5, { pan: -0.15 });
  mixInto(out, bell(r, 2093, { t60: 0.9 }), 0.15, -6, { pan: 0.15 });
  sparkle(r, out, 0.12, 0.3, 4, -20);
  return fit(reverb(out, { ir: IR.room(), mix: 0.25 }), dur, 0.25);
}

function bpLevelUp({ r }) {
  // A level gained: a short lift into a soft hit and a rising brass fifth
  // (G4 to D5) with a bell on top and shimmer.
  const dur = 1.7;
  const out = [buffer(dur), buffer(dur)];
  mixInto(out, swell(r, 0.2, { lo: 600, hi: 7000 }), 0, -13);
  const t = 0.19;
  mixInto(out, thud(r, 120, 55, 0.35, { noise: 0.7, drive: 2 }), t, -5);
  mixInto(out, brass(r, 392, 0.2, { a: 0.02, rel: 0.08 }), t, -8, {
    pan: -0.15,
  });
  mixInto(out, brass(r, 587.33, 1.0, { a: 0.02, rel: 0.5 }), t + 0.16, -7, {
    pan: 0.15,
  });
  mixInto(
    out,
    brass(r, 783.99, 1.0, { a: 0.03, rel: 0.5, bright: 5 }),
    t + 0.16,
    -13,
    { pan: -0.2 },
  );
  mixInto(out, bell(r, 2349.32, { t60: 1.3 }), t + 0.16, -10);
  sparkle(r, out, t + 0.2, 0.7, 10, -18);
  return fit(reverb(out, { ir: IR.hall(), mix: 0.28 }), dur, 0.4);
}

// ------------------------------------------------------------------ definitions

const fx = (name, render, o = {}) => ({
  name,
  out: `effects/${name}.m4a`,
  ceiling: -2.6, // AAC overshoot stays under the -1.5 dBTP budget
  render,
  ...o,
});
const hit = { mode: "momentary", short: true };

const DEFS = [
  fx("crate-ticket-in", ticketIn, { target: -22, ...hit }),
  fx("crate-ticket-tear", ticketTear, { target: -19, ...hit }),
  fx("crate-thump", crateThump, { target: -17, ...hit }),
  fx("crate-rattle", crateRattle, { target: -19 }),
  fx("crate-open", crateOpen, { target: -17 }),
  fx("crate-open-rare", crateOpenRare, { target: -17 }),
  fx("crate-tick", crateTick, { target: -24, ...hit }),
  fx("crate-glint", crateGlint, { target: -24, ...hit }),
  fx("crate-riser", crateRiser, { target: -23 }),
  fx("crate-land", crateLand, { target: -18, ...hit }),
  fx("crate-reveal-empty", revealEmpty, { target: -20 }),
  fx("crate-reveal-common", revealCommon, { target: -17 }),
  fx("crate-reveal-rare", revealRare, { target: -16 }),
  fx("crate-reveal-epic", revealEpic, { target: -16 }),
  fx("crate-reveal-legendary", revealLegendary, { target: -15 }),
  fx("vault-open", vaultOpen, { target: -18 }),
  fx("vault-open-soft", vaultOpenSoft, { target: -24 }),
  fx("bp-claim", bpClaim, { target: -19, ...hit }),
  fx("bp-level-up", bpLevelUp, { target: -17 }),
];
export default DEFS;

// ------------------------------------------------------------------ CLI

const isMain =
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const here = dirname(fileURLToPath(import.meta.url));
  const args = process.argv.slice(2);
  const opt = (k, v) => {
    const i = args.indexOf(k);
    return i >= 0 ? args[i + 1] : v;
  };
  if (args.includes("--list")) {
    for (const def of DEFS) console.log(`${def.name.padEnd(24)} -> ${def.out}`);
    process.exit(0);
  }
  const only = opt("--only")
    ?.split(",")
    .map((x) => x.trim());
  const outDir = resolve(opt("--out", join(here, "../../../resources/sounds")));
  const keep = opt("--wav-dir");
  const wavDir = keep
    ? resolve(keep)
    : mkdtempSync(join(tmpdir(), "frontliner-vault-"));
  const t0 = performance.now();
  let k = 0;
  for (const def of DEFS) {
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
