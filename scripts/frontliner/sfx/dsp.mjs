// Frontliner offline sound-design DSP library.
//
// Dependency-free Node ESM. Every sound Frontliner ships from this folder is
// synthesized from code here (noise, oscillators, filters, resonators,
// synthetic reverb); no recorded or third-party audio is used.
//
// Conventions
//   - A "buffer" is a Float32Array of samples (mono).
//   - A "sound" is an array of channel buffers: [mono] or [L, R].
//     Functions that accept a sound also accept a bare Float32Array (mono).
//   - Times are in seconds, frequencies in Hz, levels in dB unless noted.
//   - A "param" is either a number (constant), a Float32Array/Array of
//     per-sample values, a breakpoint list [[t, v], [t, v, shape], ...]
//     (t in seconds; see curve()), or a function (t, i) => value.
//   - SR is 44100 everywhere unless an `sr` option is passed.

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const SR = 44100;
const TAU = Math.PI * 2;

// ---------------------------------------------------------------- basics

export const dbToAmp = (db) => Math.pow(10, db / 20);
export const ampToDb = (a) => (a > 0 ? 20 * Math.log10(a) : -Infinity);
export const samples = (sec, sr = SR) => Math.max(0, Math.round(sec * sr));
export const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
export const lerp = (a, b, t) => a + (b - a) * t;

/** Allocate a silent buffer of `sec` seconds. */
export function buffer(sec, sr = SR) {
  return new Float32Array(samples(sec, sr));
}

/** Normalize a buffer-or-sound to an array of channel buffers. */
export function chans(s) {
  if (s instanceof Float32Array) return [s];
  if (Array.isArray(s) && s.length && s[0] instanceof Float32Array) return s;
  throw new Error("expected Float32Array or [Float32Array, ...]");
}

export const lengthOf = (s) => Math.max(...chans(s).map((c) => c.length));
export const durationOf = (s, sr = SR) => lengthOf(s) / sr;
export const clone = (s) =>
  s instanceof Float32Array ? s.slice() : chans(s).map((c) => c.slice());

// ---------------------------------------------------------------- PRNG

/**
 * Seeded PRNG (sfc32 seeded through splitmix32). Same seed => same sound.
 * Returns a function () => [0,1) with helpers attached.
 */
export function rng(seed = 1) {
  if (typeof seed === "string") {
    let h = 2166136261;
    for (let i = 0; i < seed.length; i++) {
      h ^= seed.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    seed = h >>> 0;
  }
  let s = seed >>> 0;
  const split = () => {
    s = (s + 0x9e3779b9) | 0;
    let z = s;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
    return (z ^ (z >>> 16)) >>> 0;
  };
  let a = split(),
    b = split(),
    c = split(),
    d = split();
  const r = () => {
    a |= 0;
    b |= 0;
    c |= 0;
    d |= 0;
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
  for (let i = 0; i < 12; i++) r();
  r.uniform = (lo = 0, hi = 1) => lo + (hi - lo) * r();
  r.int = (lo, hi) => Math.floor(lo + (hi - lo + 1) * r());
  r.bi = () => r() * 2 - 1;
  r.gauss = () => {
    let u = 0;
    while (u === 0) u = r();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * r());
  };
  r.pick = (arr) => arr[Math.floor(r() * arr.length)];
  r.chance = (p) => r() < p;
  /** x scaled by a random factor in [1-pct, 1+pct]. */
  r.vary = (x, pct = 0.1) => x * (1 + pct * (r() * 2 - 1));
  /** Log-uniform value in [lo, hi] (good for frequencies). */
  r.logUniform = (lo, hi) => lo * Math.pow(hi / lo, r());
  r.fork = (salt = 1) => rng((r() * 4294967296) ^ Math.imul(salt, 0x27d4eb2d));
  return r;
}

// ---------------------------------------------------------------- params & curves

/**
 * Breakpoint curve rendered to `n` samples.
 * points: [[t, v], [t, v, shape], ...]; shape describes the segment ENDING
 * at that point: 'lin' (default), 'exp' (log-domain, values must be > 0),
 * or a number k (k>0 fast-then-slow, k<0 slow-then-fast). Holds the first
 * value before the first point and the last value after the last.
 */
export function curve(points, n, sr = SR) {
  const out = new Float32Array(n);
  const pts = points.map((p) => [p[0] * sr, p[1], p[2] ?? "lin"]);
  let seg = 0;
  for (let i = 0; i < n; i++) {
    while (seg < pts.length - 1 && i >= pts[seg + 1][0]) seg++;
    if (i < pts[0][0] || seg >= pts.length - 1) {
      out[i] = i < pts[0][0] ? pts[0][1] : pts[pts.length - 1][1];
      continue;
    }
    const [t0, v0] = pts[seg];
    const [t1, v1, shape] = pts[seg + 1];
    const u = t1 > t0 ? (i - t0) / (t1 - t0) : 1;
    if (shape === "exp" && v0 > 0 && v1 > 0) out[i] = v0 * Math.pow(v1 / v0, u);
    else if (typeof shape === "number" && shape !== 0)
      out[i] =
        v0 + (v1 - v0) * ((1 - Math.exp(-shape * u)) / (1 - Math.exp(-shape)));
    else out[i] = v0 + (v1 - v0) * u;
  }
  return out;
}

/**
 * Resolve a param to a number (constant) or a per-sample Float32Array of
 * length n.
 */
export function param(p, n, sr = SR) {
  if (typeof p === "number") return p;
  if (typeof p === "function") {
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = p(i / sr, i);
    return out;
  }
  if (p instanceof Float32Array || p instanceof Float64Array) {
    if (p.length >= n) return p;
    const out = new Float32Array(n);
    out.set(p);
    out.fill(p[p.length - 1] ?? 0, p.length);
    return out;
  }
  if (Array.isArray(p)) {
    if (p.length && Array.isArray(p[0])) return curve(p, n, sr);
    return param(Float32Array.from(p), n, sr);
  }
  throw new Error("bad param");
}
const at = (P) => (typeof P === "number" ? () => P : (i) => P[i]);

// ---------------------------------------------------------------- envelopes

/**
 * ADSR envelope. Times in seconds. If `dur` is given the sustain lasts
 * until dur - r. `curve` > 0 makes attack/decay/release exponential-ish.
 */
export function adsr(
  {
    a = 0.005,
    d = 0.1,
    s = 0.6,
    r = 0.3,
    hold = 0,
    dur,
    peak = 1,
    curve: k = 4,
  } = {},
  sr = SR,
) {
  const total = dur ?? a + d + hold + r;
  const sustainEnd = Math.max(a + d, total - r);
  return curve(
    [
      [0, 0],
      [a, peak, -k * 0.5],
      [a + d, s * peak, k],
      [sustainEnd, s * peak],
      [total, 0, k],
    ],
    samples(total, sr),
    sr,
  );
}

/**
 * Percussive envelope: linear-ish attack then exponential decay whose level
 * falls 60 dB in t60 seconds. Length = dur (default attack + t60).
 */
export function expDecay(t60, { attack = 0.001, dur, sr = SR } = {}) {
  const total = dur ?? attack + t60;
  const n = samples(total, sr);
  const out = new Float32Array(n);
  const na = Math.max(1, samples(attack, sr));
  const k = -6.907755 / (t60 * sr);
  for (let i = 0; i < n; i++) {
    const att = i < na ? Math.sin((i / na) * Math.PI * 0.5) : 1;
    out[i] = att * Math.exp(k * Math.max(0, i - na));
  }
  return out;
}

/** Multiply buffer by an envelope/param in place; returns buf. */
export function applyEnv(buf, env, sr = SR) {
  const P = param(env, buf.length, sr);
  if (typeof P === "number") {
    for (let i = 0; i < buf.length; i++) buf[i] *= P;
  } else {
    const m = Math.min(buf.length, P.length);
    for (let i = 0; i < m; i++) buf[i] *= P[i];
    for (let i = m; i < buf.length; i++) buf[i] = 0;
  }
  return buf;
}

/** Gain (dB) applied to a buffer or sound in place. g may be a param (linear). */
export function gain(s, db) {
  const g = dbToAmp(db);
  for (const c of chans(s)) for (let i = 0; i < c.length; i++) c[i] *= g;
  return s;
}

/** Fade a buffer/sound in and out (seconds, equal-power curves) in place. */
export function fade(s, fadeIn = 0.002, fadeOut = 0.02, sr = SR) {
  for (const c of chans(s)) {
    const ni = Math.min(c.length, samples(fadeIn, sr));
    const no = Math.min(c.length, samples(fadeOut, sr));
    for (let i = 0; i < ni; i++) c[i] *= Math.sin((i / ni) * Math.PI * 0.5);
    for (let i = 0; i < no; i++)
      c[c.length - 1 - i] *= Math.sin((i / no) * Math.PI * 0.5);
  }
  return s;
}

// ---------------------------------------------------------------- noise

function setRms(buf, target) {
  let e = 0;
  for (let i = 0; i < buf.length; i++) e += buf[i] * buf[i];
  const r = Math.sqrt(e / Math.max(1, buf.length));
  if (r > 0) for (let i = 0; i < buf.length; i++) buf[i] *= target / r;
  return buf;
}

/** White noise, RMS 0.3. */
export function white(sec, r = rng(1), sr = SR) {
  const n = samples(sec, sr),
    out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = r() * 2 - 1;
  return setRms(out, 0.3);
}

/** Pink noise (-3 dB/oct, Paul Kellet's refined filter), RMS 0.3. */
export function pink(sec, r = rng(2), sr = SR) {
  const n = samples(sec, sr),
    out = new Float32Array(n);
  let b0 = 0,
    b1 = 0,
    b2 = 0,
    b3 = 0,
    b4 = 0,
    b5 = 0,
    b6 = 0;
  for (let i = 0; i < n; i++) {
    const w = r() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856;
    b4 = 0.55 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.016898;
    out[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
    b6 = w * 0.115926;
  }
  return setRms(out, 0.3);
}

/** Brown/red noise (-6 dB/oct, leaky integrator, DC-blocked), RMS 0.3. */
export function brown(sec, r = rng(3), sr = SR) {
  const n = samples(sec, sr),
    out = new Float32Array(n);
  let b = 0;
  for (let i = 0; i < n; i++) {
    b = (b + 0.02 * (r() * 2 - 1)) / 1.02;
    out[i] = b;
  }
  dcBlock(out, 10, sr);
  return setRms(out, 0.3);
}

// ---------------------------------------------------------------- oscillators

function polyBlep(t, dt) {
  if (t < dt) {
    t /= dt;
    return t + t - t * t - 1;
  }
  if (t > 1 - dt) {
    t = (t - 1) / dt;
    return t * t + t + t + 1;
  }
  return 0;
}

/**
 * Oscillator. type: 'sine' | 'saw' | 'square' | 'tri'.
 * freq: param (Hz) - pass breakpoints for a pitch envelope, e.g.
 * [[0, 180], [0.4, 40, 'exp']]. saw/square are PolyBLEP band-limited.
 * opts: { phase (0..1), pw (pulse width), amp (param), sr }
 */
export function osc(
  type,
  freq,
  sec,
  { phase = 0, pw = 0.5, amp = 1, sr = SR } = {},
) {
  const n = samples(sec, sr),
    out = new Float32Array(n);
  const F = at(param(freq, n, sr));
  const A = at(param(amp, n, sr));
  let t = phase % 1;
  for (let i = 0; i < n; i++) {
    const dt = Math.min(0.5, Math.abs(F(i)) / sr);
    let v;
    switch (type) {
      case "sine":
        v = Math.sin(TAU * t);
        break;
      case "saw":
        v = 2 * t - 1 - polyBlep(t, dt);
        break;
      case "square":
        v =
          (t < pw ? 1 : -1) + polyBlep(t, dt) - polyBlep((t + 1 - pw) % 1, dt);
        break;
      case "tri":
        v = 1 - 4 * Math.abs(t - 0.5);
        break;
      default:
        throw new Error("osc type " + type);
    }
    out[i] = v * A(i);
    t += dt;
    if (t >= 1) t -= 1;
  }
  return out;
}

/**
 * Two-operator FM (phase modulation): carrier freq param, ratio, index param.
 * Useful for metallic/whistling tones; not for weapon bodies.
 */
export function fm(freq, ratio, index, sec, { sr = SR } = {}) {
  const n = samples(sec, sr),
    out = new Float32Array(n);
  const F = at(param(freq, n, sr)),
    I = at(param(index, n, sr));
  let pc = 0,
    pm = 0;
  for (let i = 0; i < n; i++) {
    const f = F(i);
    out[i] = Math.sin(TAU * pc + I(i) * Math.sin(TAU * pm));
    pc = (pc + f / sr) % 1;
    pm = (pm + (f * ratio) / sr) % 1;
  }
  return out;
}

// ---------------------------------------------------------------- filters

/** RBJ cookbook biquad coefficients, normalized so a0 = 1. */
export function biquadCoefs(type, f, q = 0.7071, gainDb = 0, sr = SR) {
  f = clamp(f, 5, sr * 0.49);
  const w = (TAU * f) / sr,
    cw = Math.cos(w),
    sw = Math.sin(w);
  const alpha = sw / (2 * q),
    A = Math.pow(10, gainDb / 40);
  let b0, b1, b2, a0, a1, a2;
  switch (type) {
    case "lp":
      b0 = (1 - cw) / 2;
      b1 = 1 - cw;
      b2 = b0;
      a0 = 1 + alpha;
      a1 = -2 * cw;
      a2 = 1 - alpha;
      break;
    case "hp":
      b0 = (1 + cw) / 2;
      b1 = -(1 + cw);
      b2 = b0;
      a0 = 1 + alpha;
      a1 = -2 * cw;
      a2 = 1 - alpha;
      break;
    case "bp":
      b0 = alpha;
      b1 = 0;
      b2 = -alpha;
      a0 = 1 + alpha;
      a1 = -2 * cw;
      a2 = 1 - alpha;
      break;
    case "notch":
      b0 = 1;
      b1 = -2 * cw;
      b2 = 1;
      a0 = 1 + alpha;
      a1 = -2 * cw;
      a2 = 1 - alpha;
      break;
    case "ap":
      b0 = 1 - alpha;
      b1 = -2 * cw;
      b2 = 1 + alpha;
      a0 = 1 + alpha;
      a1 = -2 * cw;
      a2 = 1 - alpha;
      break;
    case "peak":
      b0 = 1 + alpha * A;
      b1 = -2 * cw;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a1 = -2 * cw;
      a2 = 1 - alpha / A;
      break;
    case "lowshelf": {
      const s = 2 * Math.sqrt(A) * alpha;
      b0 = A * (A + 1 - (A - 1) * cw + s);
      b1 = 2 * A * (A - 1 - (A + 1) * cw);
      b2 = A * (A + 1 - (A - 1) * cw - s);
      a0 = A + 1 + (A - 1) * cw + s;
      a1 = -2 * (A - 1 + (A + 1) * cw);
      a2 = A + 1 + (A - 1) * cw - s;
      break;
    }
    case "highshelf": {
      const s = 2 * Math.sqrt(A) * alpha;
      b0 = A * (A + 1 + (A - 1) * cw + s);
      b1 = -2 * A * (A - 1 + (A + 1) * cw);
      b2 = A * (A + 1 + (A - 1) * cw - s);
      a0 = A + 1 - (A - 1) * cw + s;
      a1 = 2 * (A - 1 - (A + 1) * cw);
      a2 = A + 1 - (A - 1) * cw - s;
      break;
    }
    default:
      throw new Error("biquad type " + type);
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

/** Stateful biquad (transposed direct form II) for sample-by-sample use. */
export class Biquad {
  constructor(type, f, q = 0.7071, gainDb = 0, sr = SR) {
    this.type = type;
    this.sr = sr;
    this.z1 = 0;
    this.z2 = 0;
    this.set(f, q, gainDb);
  }
  set(f, q = this.q, gainDb = this.g ?? 0) {
    this.q = q;
    this.g = gainDb;
    Object.assign(this, biquadCoefs(this.type, f, q, gainDb, this.sr));
  }
  process(x) {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}

/**
 * Filter a buffer (returns a new buffer). type as in biquadCoefs.
 * freq, q, gain may be params (time-varying; coefficients are recomputed
 * every `step` samples). `stages` cascades identical sections (2 => 24 dB/oct
 * for lp/hp).
 */
export function filter(
  buf,
  type,
  freq,
  { q = 0.7071, gain: g = 0, stages = 1, step = 16, sr = SR } = {},
) {
  const n = buf.length;
  const F = param(freq, n, sr),
    Q = param(q, n, sr),
    G = param(g, n, sr);
  const constant =
    typeof F === "number" && typeof Q === "number" && typeof G === "number";
  const fF = at(F),
    fQ = at(Q),
    fG = at(G);
  let x = buf;
  for (let s = 0; s < stages; s++) {
    const out = new Float32Array(n);
    let c = biquadCoefs(type, fF(0), fQ(0), fG(0), sr);
    let z1 = 0,
      z2 = 0;
    for (let i = 0; i < n; i++) {
      if (!constant && i % step === 0 && i)
        c = biquadCoefs(type, fF(i), fQ(i), fG(i), sr);
      const xi = x[i];
      const y = c.b0 * xi + z1;
      z1 = c.b1 * xi - c.a1 * y + z2;
      z2 = c.b2 * xi - c.a2 * y;
      out[i] = y;
    }
    x = out;
  }
  return x;
}

export const lowpass = (b, f, o = {}) => filter(b, "lp", f, o);
export const highpass = (b, f, o = {}) => filter(b, "hp", f, o);
export const bandpass = (b, f, o = {}) => filter(b, "bp", f, o);
export const peaking = (b, f, gainDb, o = {}) =>
  filter(b, "peak", f, { ...o, gain: gainDb });
export const lowShelf = (b, f, gainDb, o = {}) =>
  filter(b, "lowshelf", f, { ...o, gain: gainDb });
export const highShelf = (b, f, gainDb, o = {}) =>
  filter(b, "highshelf", f, { ...o, gain: gainDb });

/** Apply a mono-buffer function to every channel of a sound. */
export function eachChannel(s, fn) {
  return s instanceof Float32Array
    ? fn(s, 0)
    : chans(s).map((c, i) => fn(c, i));
}

/** One-pole lowpass (6 dB/oct). freq may be a param. Returns new buffer. */
export function onePoleLP(buf, freq, sr = SR) {
  const n = buf.length,
    out = new Float32Array(n),
    F = at(param(freq, n, sr));
  let y = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.exp((-TAU * F(i)) / sr);
    y = (1 - a) * buf[i] + a * y;
    out[i] = y;
  }
  return out;
}

/** One-pole highpass (6 dB/oct). Returns new buffer. */
export function onePoleHP(buf, freq, sr = SR) {
  const lp = onePoleLP(buf, freq, sr);
  for (let i = 0; i < lp.length; i++) lp[i] = buf[i] - lp[i];
  return lp;
}

/** Exponential smoother (time constant tau seconds) for control signals. */
export class Smoother {
  constructor(tau, initial = 0, sr = SR) {
    this.a = tau > 0 ? Math.exp(-1 / (tau * sr)) : 0;
    this.y = initial;
  }
  next(x) {
    this.y = x + this.a * (this.y - x);
    return this.y;
  }
}

/** Smooth a buffer with a one-pole of time constant tau (seconds). */
export function smooth(buf, tau, sr = SR) {
  const s = new Smoother(tau, buf[0] ?? 0, sr),
    out = new Float32Array(buf.length);
  for (let i = 0; i < buf.length; i++) out[i] = s.next(buf[i]);
  return out;
}

/** DC blocker (first-order highpass at `freq`), in place. */
export function dcBlock(buf, freq = 15, sr = SR) {
  const R = Math.exp((-TAU * freq) / sr);
  let x1 = 0,
    y1 = 0;
  for (let i = 0; i < buf.length; i++) {
    const x = buf[i],
      y = x - x1 + R * y1;
    x1 = x;
    y1 = y;
    buf[i] = y;
  }
  return buf;
}

// ---------------------------------------------------------------- saturation

/**
 * tanh soft clip. drive: param (linear, 1 = gentle). asym adds even
 * harmonics (bias). Output is scaled so a full-scale input stays near 1.
 * mix blends dry/wet. Returns new buffer.
 */
export function softClip(buf, drive = 2, { asym = 0, mix = 1, sr = SR } = {}) {
  const n = buf.length,
    out = new Float32Array(n),
    D = at(param(drive, n, sr));
  const off = Math.tanh(asym);
  for (let i = 0; i < n; i++) {
    const d = Math.max(1e-6, D(i));
    const y = (Math.tanh(d * buf[i] + asym) - off) / Math.tanh(d);
    out[i] = buf[i] + (y - buf[i]) * mix;
  }
  return out;
}

/**
 * Generic waveshaper. shape: function x => y, or a Float32Array lookup table
 * spanning x in [-1, 1] (linear interpolation, clamped). Returns new buffer.
 */
export function waveshape(buf, shape) {
  const out = new Float32Array(buf.length);
  if (typeof shape === "function") {
    for (let i = 0; i < buf.length; i++) out[i] = shape(buf[i]);
    return out;
  }
  const m = shape.length - 1;
  for (let i = 0; i < buf.length; i++) {
    const p = (clamp(buf[i], -1, 1) + 1) * 0.5 * m;
    const k = Math.min(m - 1, Math.floor(p)),
      f = p - k;
    out[i] = shape[k] + (shape[k + 1] - shape[k]) * f;
  }
  return out;
}

/** Bit-depth + sample-hold reduction (radio / old-device grit). */
export function crush(buf, { bits = 8, hold = 1 } = {}) {
  const out = new Float32Array(buf.length),
    q = Math.pow(2, bits - 1);
  let v = 0;
  for (let i = 0; i < buf.length; i++) {
    if (i % hold === 0) v = Math.round(buf[i] * q) / q;
    out[i] = v;
  }
  return out;
}

// ---------------------------------------------------------------- delays / pitch

/**
 * Feedback delay with optional damping LP in the loop. Returns a new buffer
 * that includes the echo tail (until the feedback has decayed by 60 dB,
 * capped at maxTail seconds). time may be a param (modulated delay).
 */
export function delay(
  buf,
  time,
  { feedback = 0.35, mix = 0.4, dry = 1, damp = 0, maxTail = 3, sr = SR } = {},
) {
  const t0 = typeof time === "number" ? time : 0.1;
  const tail =
    feedback > 0
      ? Math.min(
          maxTail,
          t0 * Math.ceil(Math.log(0.001) / Math.log(Math.abs(feedback))),
        )
      : t0;
  const n = buf.length + samples(tail, sr);
  const out = new Float32Array(n),
    T = at(param(time, n, sr));
  const size = samples(maxTail + 2, sr) + 4;
  const line = new Float32Array(size);
  const a = damp > 0 ? Math.exp((-TAU * damp) / sr) : 0;
  let w = 0,
    lp = 0;
  for (let i = 0; i < n; i++) {
    const x = i < buf.length ? buf[i] : 0;
    const d = clamp(T(i) * sr, 1, size - 2);
    let rp = w - d;
    while (rp < 0) rp += size;
    const k = Math.floor(rp),
      f = rp - k;
    const y = line[k] + (line[(k + 1) % size] - line[k]) * f;
    lp = damp > 0 ? (1 - a) * y + a * lp : y;
    line[w] = x + lp * feedback;
    w = (w + 1) % size;
    out[i] = x * dry + y * mix;
  }
  return out;
}

/**
 * Variable-speed playback (tape-style pitch shift). rate: param (1 = same,
 * 0.5 = octave down and twice as long). Cubic interpolation. Output length
 * `sec` if given, else until the source runs out.
 */
export function varispeed(buf, rate, { sec, sr = SR } = {}) {
  const r0 = typeof rate === "number" ? rate : 1;
  const n =
    sec !== undefined && sec !== null
      ? samples(sec, sr)
      : Math.ceil(buf.length / Math.max(0.05, r0)) + 1;
  const out = new Float32Array(n),
    R = at(param(rate, n, sr));
  let p = 0;
  const g = (k) => (k >= 0 && k < buf.length ? buf[k] : 0);
  for (let i = 0; i < n && p < buf.length; i++) {
    const k = Math.floor(p),
      f = p - k;
    const y0 = g(k - 1),
      y1 = g(k),
      y2 = g(k + 1),
      y3 = g(k + 2);
    out[i] =
      y1 +
      0.5 *
        f *
        (y2 -
          y0 +
          f * (2 * y0 - 5 * y1 + 4 * y2 - y3 + f * (3 * (y1 - y2) + y3 - y0)));
    p += R(i);
  }
  return out;
}

// ---------------------------------------------------------------- FFT & convolution

const fftTables = new Map();
function tables(n) {
  let t = fftTables.get(n);
  if (t) return t;
  const bits = Math.log2(n);
  if (!Number.isInteger(bits)) throw new Error("FFT size must be a power of 2");
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >>> b) & 1) << (bits - 1 - b);
    rev[i] = r;
  }
  const cos = new Float64Array(n / 2),
    sin = new Float64Array(n / 2);
  for (let k = 0; k < n / 2; k++) {
    cos[k] = Math.cos((TAU * k) / n);
    sin[k] = Math.sin((TAU * k) / n);
  }
  t = { rev, cos, sin };
  fftTables.set(n, t);
  return t;
}

/** In-place iterative radix-2 complex FFT on Float64Arrays (inverse scales by 1/n). */
export function fft(re, im, inverse = false) {
  const n = re.length,
    { rev, cos, sin } = tables(n);
  for (let i = 0; i < n; i++) {
    const j = rev[i];
    if (j > i) {
      let t = re[i];
      re[i] = re[j];
      re[j] = t;
      t = im[i];
      im[i] = im[j];
      im[j] = t;
    }
  }
  const sg = inverse ? 1 : -1;
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1,
      step = n / size;
    for (let i = 0; i < n; i += size) {
      for (let j = 0, k = 0; j < half; j++, k += step) {
        const c = cos[k],
          s = sg * sin[k];
        const a = i + j,
          b = a + half;
        const tr = re[b] * c - im[b] * s;
        const ti = re[b] * s + im[b] * c;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }
  if (inverse)
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
}

/**
 * Linear convolution of two real buffers via one packed complex FFT.
 * Returns Float32Array of length x.length + h.length - 1.
 */
export function convolve(x, h) {
  const len = x.length + h.length - 1;
  let n = 1;
  while (n < len) n <<= 1;
  const re = new Float64Array(n),
    im = new Float64Array(n);
  re.set(x);
  im.set(h);
  fft(re, im);
  const yr = new Float64Array(n),
    yi = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const m = (n - k) & (n - 1);
    const a = re[k],
      b = im[k],
      c = re[m],
      d = im[m];
    const xr = (a + c) / 2,
      xi = (b - d) / 2; // X[k]
    const hr = (b + d) / 2,
      hi = (c - a) / 2; // H[k]
    yr[k] = xr * hr - xi * hi;
    yi[k] = xr * hi + xi * hr;
  }
  fft(yr, yi, true);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) out[i] = yr[i];
  return out;
}

// ---------------------------------------------------------------- reverb

/**
 * Synthetic stereo impulse response for an outdoor/large space:
 * sparse early reflections + exponentially decaying noise tail whose
 * brightness falls over time (air/ground absorption). Each channel has
 * unit energy, so a reverb's wet level ~ dry level at mix 1.
 * opts: { dur, t60, preDelay, bright, dark (Hz, tail LP start/end),
 *         hp, early (count), earlySpread (s), earlyGain, stereo, seed, sr }
 */
export function makeIR({
  dur = 2.5,
  t60 = 1.8,
  preDelay = 0.012,
  bright = 9000,
  dark = 1200,
  hp = 70,
  early = 10,
  earlySpread = 0.07,
  earlyGain = 0.8,
  stereo = true,
  seed = 7,
  sr = SR,
} = {}) {
  const n = samples(dur, sr),
    nch = stereo ? 2 : 1,
    out = [];
  const pre = samples(preDelay, sr);
  const tailStart = pre + samples(earlySpread * 0.4, sr);
  const ramp = Math.max(1, samples(earlySpread * 0.6, sr));
  const k = -6.907755 / (t60 * sr);
  for (let c = 0; c < nch; c++) {
    const r = rng(seed * 31 + c * 977 + 1);
    const ir = new Float32Array(n);
    let y = 0;
    for (let i = tailStart; i < n; i++) {
      const t = (i - pre) / n;
      const fc = bright * Math.pow(dark / bright, Math.min(1, t * 1.5));
      const a = Math.exp((-TAU * fc) / sr);
      y = (1 - a) * (r() * 2 - 1) + a * y;
      const on = Math.min(1, (i - tailStart) / ramp);
      ir[i] = y * Math.exp(k * (i - pre)) * on * on;
    }
    // Normalize the tail alone so early/tail balance is stable.
    setRms(ir, 1 / Math.sqrt(n));
    let et = 0;
    for (let i = 0; i < n; i++) et += ir[i] * ir[i];
    const tailRms = Math.sqrt(et);
    for (let e = 0; e < early; e++) {
      const u = (e + r()) / early;
      const idx = pre + Math.floor(u * u * earlySpread * sr);
      if (idx >= n - 2) continue;
      const g =
        earlyGain *
        tailRms *
        (r() < 0.5 ? -1 : 1) *
        Math.exp(-2.5 * u) *
        (0.5 + r());
      ir[idx] += g * 0.6;
      ir[idx + 1] += g * 0.3;
      ir[idx + 2] += g * 0.1;
    }
    const f = hp > 0 ? highpass(ir, hp) : ir;
    setRms(f, 1 / Math.sqrt(n)); // unit energy
    out.push(f);
  }
  return out;
}

/**
 * Convolution reverb. Input mono or stereo; output stereo when the IR is
 * stereo. Output length = input + IR. mix = wet level, dry = dry level.
 * Pass `ir` (from makeIR) to reuse one IR, else opts go to makeIR.
 */
export function reverb(s, { mix = 0.3, dry = 1, ir, ...irOpts } = {}) {
  const x = chans(s);
  const IR = ir ?? makeIR(irOpts);
  const nch = Math.max(x.length, IR.length);
  const outs = [];
  for (let c = 0; c < nch; c++) {
    const xi = x[Math.min(c, x.length - 1)],
      hi = IR[Math.min(c, IR.length - 1)];
    const wet = convolve(xi, hi);
    for (let i = 0; i < wet.length; i++)
      wet[i] = wet[i] * mix + (i < xi.length ? xi[i] * dry : 0);
    outs.push(wet);
  }
  return outs;
}

// ---------------------------------------------------------------- stereo

/** Equal-power pan of a mono buffer to stereo. p in [-1, 1] (param). */
export function pan(mono, p = 0, sr = SR) {
  const n = mono.length,
    L = new Float32Array(n),
    R = new Float32Array(n);
  const P = at(param(p, n, sr));
  for (let i = 0; i < n; i++) {
    const a = ((clamp(P(i), -1, 1) + 1) * Math.PI) / 4;
    L[i] = mono[i] * Math.cos(a) * Math.SQRT2;
    R[i] = mono[i] * Math.sin(a) * Math.SQRT2;
  }
  return [L, R];
}

/** Mid/side width: 0 = mono, 1 = unchanged, >1 wider. Returns new stereo. */
export function width([L, R], w = 1) {
  const n = Math.max(L.length, R.length),
    oL = new Float32Array(n),
    oR = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const l = L[i] ?? 0,
      r = R[i] ?? 0,
      m = (l + r) / 2,
      s = ((l - r) / 2) * w;
    oL[i] = m + s;
    oR[i] = m - s;
  }
  return [oL, oR];
}

/**
 * Mono -> stereo decorrelation: each side passes through a different chain of
 * allpass filters (phase smear) blended with the original. amount 0..1.
 */
export function stereoize(mono, { amount = 0.6, seed = 11, sr = SR } = {}) {
  const r = rng(seed),
    out = [];
  for (let c = 0; c < 2; c++) {
    let y = mono;
    for (let k = 0; k < 4; k++)
      y = filter(y, "ap", r.logUniform(200, 6000), {
        q: r.uniform(0.5, 2),
        sr,
      });
    const o = new Float32Array(mono.length);
    for (let i = 0; i < o.length; i++)
      o[i] = (mono[i] + amount * y[i]) / (1 + amount);
    out.push(o);
  }
  return out;
}

/** Haas widening: delay one side by ms (0.1-30). side 'L' or 'R' is delayed. */
export function haas(mono, ms = 12, side = "R", sr = SR) {
  const d = samples(ms / 1000, sr),
    n = mono.length + d;
  const a = new Float32Array(n),
    b = new Float32Array(n);
  a.set(mono);
  b.set(mono, d);
  return side === "R" ? [a, b] : [b, a];
}

export const toMono = (s) => {
  const c = chans(s);
  if (c.length === 1) return c[0];
  const n = lengthOf(c),
    out = new Float32Array(n);
  for (const ch of c)
    for (let i = 0; i < ch.length; i++) out[i] += ch[i] / c.length;
  return out;
};
export const toStereo = (s) => {
  const c = chans(s);
  return c.length >= 2 ? c : [c[0].slice(), c[0].slice()];
};

// ---------------------------------------------------------------- mixing

/**
 * Add src into dst starting at `atSec`, scaled by gainDb. dst/src may be
 * mono or stereo; mono src into stereo dst goes to both sides (or is panned
 * with opts.pan). dst must already be long enough (extra is cropped).
 */
export function mixInto(
  dst,
  src,
  atSec = 0,
  gainDb = 0,
  { pan: p, sr = SR } = {},
) {
  const D = chans(dst);
  let S = chans(src);
  if (S.length === 1 && D.length === 2 && p !== undefined && p !== null)
    S = pan(S[0], p, sr);
  const off = samples(atSec, sr),
    g = dbToAmp(gainDb);
  for (let c = 0; c < D.length; c++) {
    const d = D[c],
      s = S[Math.min(c, S.length - 1)];
    const m = Math.min(s.length, d.length - off);
    for (let i = Math.max(0, -off); i < m; i++) d[off + i] += s[i] * g;
  }
  return dst;
}

/**
 * Build a sound from layers: [{ sig, at = 0, gain = 0 (dB), pan }].
 * Length = longest layer end (or `dur`). Stereo if `stereo` or any layer is
 * stereo or panned.
 */
export function mix(layers, { dur, stereo, sr = SR } = {}) {
  const isSt =
    stereo ??
    layers.some(
      (l) => chans(l.sig).length > 1 || (l.pan !== undefined && l.pan !== null),
    );
  const end =
    dur ?? Math.max(...layers.map((l) => (l.at ?? 0) + lengthOf(l.sig) / sr));
  const out = isSt ? [buffer(end, sr), buffer(end, sr)] : [buffer(end, sr)];
  for (const l of layers)
    mixInto(out, l.sig, l.at ?? 0, l.gain ?? 0, { pan: l.pan, sr });
  return isSt ? out : out[0];
}

/** Concatenate buffers (mono) or sounds with the same channel count. */
export function concat(...parts) {
  const P = parts.map(chans),
    nch = Math.max(...P.map((p) => p.length));
  const out = [];
  for (let c = 0; c < nch; c++) {
    const segs = P.map((p) => p[Math.min(c, p.length - 1)]);
    const o = new Float32Array(segs.reduce((a, s) => a + s.length, 0));
    let k = 0;
    for (const s of segs) {
      o.set(s, k);
      k += s.length;
    }
    out.push(o);
  }
  return parts.every((p) => p instanceof Float32Array) ? out[0] : out;
}

/** Element-wise a * b (ring-mod / envelope) -> new buffer. */
export function mul(a, b) {
  const n = Math.min(a.length, b.length),
    o = new Float32Array(n);
  for (let i = 0; i < n; i++) o[i] = a[i] * b[i];
  return o;
}

export const reverse = (buf) => buf.slice().reverse();

/** Crop trailing samples below thresholdDb (relative to peak), with a short fade. */
export function trimTail(s, thresholdDb = -70, sr = SR) {
  const c = chans(s),
    pk = peakOf(c),
    th = pk * dbToAmp(thresholdDb);
  let last = 0;
  for (const ch of c)
    for (let i = ch.length - 1; i > last; i--)
      if (Math.abs(ch[i]) > th) {
        last = i;
        break;
      }
  const n = Math.min(lengthOf(c), last + samples(0.01, sr));
  const out = c.map((ch) => ch.slice(0, n));
  fade(out, 0, 0.01, sr);
  return s instanceof Float32Array ? out[0] : out;
}

export function peakOf(s) {
  let p = 0;
  for (const c of chans(s))
    for (let i = 0; i < c.length; i++) {
      const a = Math.abs(c[i]);
      if (a > p) p = a;
    }
  return p;
}

export function rmsOf(s) {
  let e = 0,
    n = 0;
  for (const c of chans(s)) {
    for (let i = 0; i < c.length; i++) e += c[i] * c[i];
    n += c.length;
  }
  return Math.sqrt(e / Math.max(1, n));
}

/** Scale so the sample peak hits `db` dBFS, in place. */
export function normalizePeak(s, db = -1) {
  const p = peakOf(s);
  if (p > 0) gain(s, db - ampToDb(p));
  return s;
}

// ---------------------------------------------------------------- modal resonators

/**
 * Modal synthesis: a bank of two-pole resonators. modes: [{ f, t60, amp }]
 * (or [f, t60, amp] tuples). exciter: buffer that drives the bank (an
 * impulse, a noise burst, a scrape); null => unit impulse. Output length =
 * `dur` (default: longest t60 + exciter). Each mode rings as a sine of
 * amplitude `amp` for a unit impulse.
 */
export function modal(exciter, modes, { dur, sr = SR } = {}) {
  const M = modes
    .map((m) =>
      Array.isArray(m)
        ? { f: m[0], t60: m[1], amp: m[2] ?? 1 }
        : { amp: 1, ...m },
    )
    .filter((m) => m.f > 0 && m.f < sr * 0.48);
  const ex = exciter ?? Float32Array.of(1);
  const n = samples(
    dur ?? Math.max(...M.map((m) => m.t60)) + ex.length / sr,
    sr,
  );
  const out = new Float32Array(n);
  for (const m of M) {
    const w = (TAU * m.f) / sr,
      r = Math.exp(-6.907755 / (m.t60 * sr));
    const a1 = 2 * r * Math.cos(w),
      a2 = -r * r,
      g = m.amp * Math.sin(w);
    let y1 = 0,
      y2 = 0;
    for (let i = 0; i < n; i++) {
      const y = (i < ex.length ? ex[i] * g : 0) + a1 * y1 + a2 * y2;
      y2 = y1;
      y1 = y;
      out[i] += y;
    }
  }
  return out;
}

/** Frequency-ratio tables for common struck objects. */
export const MODE_RATIOS = {
  bar: [1, 2.756, 5.404, 8.933, 13.344, 18.64], // free-free metal bar
  plate: [
    1, 1.594, 2.136, 2.296, 2.653, 2.918, 3.156, 3.501, 3.6, 4.06, 4.6, 5.2,
  ], // thin metal plate
  tube: [1, 2.32, 4.25, 6.63, 9.38, 12.5], // hollow pipe / shell casing
  wood: [1, 2.57, 4.2, 6.27], // wooden block
  hull: [1, 1.41, 1.97, 2.43, 3.11, 3.87, 4.52, 5.36], // large riveted hull / container
  bell: [0.5, 1, 1.183, 1.506, 2, 2.514, 2.662, 3.011],
};

/**
 * Build a mode list from a preset: f0, preset name (or ratio array), base
 * t60 (higher modes decay faster by `damping`), random detune via rng.
 */
export function modes(
  f0,
  preset = "plate",
  { t60 = 0.8, damping = 0.6, tilt = 0.7, detune = 0.01, r = rng(5) } = {},
) {
  const ratios = Array.isArray(preset) ? preset : MODE_RATIOS[preset];
  return ratios.map((k, i) => ({
    f: f0 * k * (1 + detune * r.bi()),
    t60: t60 / Math.pow(k, damping),
    amp: Math.pow(tilt, i) * (0.7 + 0.6 * r()),
  }));
}

// ---------------------------------------------------------------- crackle / granular

/**
 * Granular crackle: Poisson-distributed micro-bursts through per-grain
 * bandpass filters (debris, fire, gravel, sparks, gunfire bursts far off).
 * opts:
 *   rate     events per second (param - pass a curve to thin the crackle out)
 *   freq     [lo, hi] Hz, log-uniform per grain (or a single number)
 *   q        bandpass Q (higher = more pitched "tick")
 *   grain    [minSec, maxSec] grain length
 *   power    amplitude spread exponent (>1 = few loud pops, many faint)
 *   stereo   random pan per grain when true (returns [L, R])
 *   spread   pan spread 0..1
 */
export function crackle(
  sec,
  {
    rate = 200,
    freq = [800, 6000],
    q = 1.5,
    grain = [0.002, 0.02],
    power = 3,
    stereo = false,
    spread = 0.8,
    r = rng(9),
    sr = SR,
  } = {},
) {
  const n = samples(sec, sr);
  const L = new Float32Array(n),
    R = stereo ? new Float32Array(n) : null;
  const RATE = at(param(rate, n, sr));
  const [fLo, fHi] = Array.isArray(freq) ? freq : [freq, freq];
  for (let i = 0; i < n; i++) {
    if (r() >= RATE(i) / sr) continue;
    const len = Math.max(8, samples(r.uniform(grain[0], grain[1]), sr));
    const amp = Math.pow(r(), power);
    const bq = new Biquad("bp", r.logUniform(fLo, fHi), q, 0, sr);
    const tau = len / 4;
    const p = stereo ? ((r.bi() * spread + 1) * Math.PI) / 4 : 0;
    const gl = stereo ? Math.cos(p) * Math.SQRT2 : 1,
      gr = stereo ? Math.sin(p) * Math.SQRT2 : 0;
    const sign = r() < 0.5 ? -1 : 1;
    for (let j = 0; j < len && i + j < n; j++) {
      const x = (j === 0 ? sign * 4 : 0) + (r() * 2 - 1) * Math.exp(-j / tau);
      const y = bq.process(x) * amp;
      L[i + j] += y * gl;
      if (R) R[i + j] += y * gr;
    }
    // ring-out of the filter
    for (let j = len; j < len + 64 && i + j < n; j++) {
      const y = bq.process(0) * amp;
      L[i + j] += y * gl;
      if (R) R[i + j] += y * gr;
    }
  }
  return stereo ? [L, R] : L;
}

// ---------------------------------------------------------------- distance

/**
 * Distance cue: level falls as ref/d (min 1x), and high frequencies are
 * absorbed by air (lowpass cutoff falls with distance). meters may be a
 * param (a source moving away). Works on a buffer or a sound (new copy).
 */
export function distance(s, meters, { ref = 50, sr = SR } = {}) {
  return eachChannel(s, (c) => {
    const n = c.length,
      D = at(param(meters, n, sr));
    const fc = new Float32Array(n),
      g = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const d = Math.max(1, D(i));
      g[i] = Math.min(1, ref / d);
      fc[i] = clamp(20000 * Math.pow(ref / Math.max(ref, d), 0.55), 250, 20000);
    }
    const y = filter(onePoleLP(c, fc, sr), "lp", fc, { q: 0.6, sr });
    for (let i = 0; i < n; i++) y[i] *= g[i];
    return y;
  });
}

// ---------------------------------------------------------------- loudness

function kWeight(buf, sr) {
  // ITU-R BS.1770 K-weighting approximated with RBJ sections.
  return filter(
    filter(buf, "highshelf", 1681.97, { q: 0.7071, gain: 4.0, sr }),
    "hp",
    38.13,
    { q: 0.5003, sr },
  );
}

/**
 * Loudness report for a buffer/sound.
 *   lufs        BS.1770-style gated integrated loudness (K-weighted)
 *   momentary   max 400 ms loudness (better for very short hits)
 *   rmsDb       plain RMS, peakDb sample peak, truePeakDb 4x-oversampled peak
 * monoAsStereo: a mono file is played to both speakers in the browser, so by
 * default it is measured as dual-mono (+3.01 dB) to match stereo files.
 */
export function loudness(s, { monoAsStereo = true, sr = SR } = {}) {
  const c = chans(s),
    n = lengthOf(c);
  const kw = c.map((ch) => kWeight(ch, sr));
  const chWeight = c.length === 1 && monoAsStereo ? 2 : 1;
  const blk = samples(0.4, sr),
    hop = samples(0.1, sr);
  const powers = [];
  const blockPower = (s0, len) => {
    let e = 0;
    for (const k of kw)
      for (let i = s0; i < s0 + len && i < k.length; i++) e += k[i] * k[i];
    return (chWeight * e) / Math.max(1, len);
  };
  if (n <= blk) powers.push(blockPower(0, Math.max(1, n)));
  else
    for (let s0 = 0; s0 + blk <= n; s0 += hop) powers.push(blockPower(s0, blk));
  const toL = (p) => (p > 0 ? -0.691 + 10 * Math.log10(p) : -Infinity);
  const abs = powers.filter((p) => toL(p) > -70);
  let lufs = -Infinity;
  if (abs.length) {
    const rel = toL(abs.reduce((a, b) => a + b, 0) / abs.length) - 10;
    const g = abs.filter((p) => toL(p) > rel);
    lufs = toL(g.reduce((a, b) => a + b, 0) / g.length);
  }
  const momentary = toL(Math.max(0, ...powers));
  const tp = truePeak(c);
  let tpMax = 0;
  for (let i = 0; i < tp.length; i++) if (tp[i] > tpMax) tpMax = tp[i];
  return {
    lufs,
    momentary,
    rmsDb: ampToDb(rmsOf(c)),
    peakDb: ampToDb(peakOf(c)),
    truePeakDb: ampToDb(tpMax),
    duration: n / sr,
    channels: c.length,
  };
}

// 4x oversampling interpolator (Kaiser-ish windowed sinc), 12 taps per phase.
const OS = 4,
  TAPS = 12,
  OSN = OS * TAPS + 1,
  OSC = (OS * TAPS) / 2;
const osH = (() => {
  const h = new Float64Array(OSN);
  for (let k = 0; k < OSN; k++) {
    const x = (k - OSC) / OS;
    const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    const w = 0.5 + 0.5 * Math.cos((Math.PI * (k - OSC)) / (OSC + 1));
    h[k] = sinc * w;
  }
  return h;
})();

/**
 * Per-sample true-peak envelope (linked across channels): for each sample
 * index the max |value| over that sample and the three 4x-interpolated
 * points after it. Returns Float32Array.
 */
export function truePeak(s) {
  const c = chans(s),
    n = lengthOf(c),
    out = new Float32Array(n);
  for (const x of c) {
    for (let i = 0; i < x.length; i++) {
      const a = Math.abs(x[i]);
      if (a > out[i]) out[i] = a;
    }
    const pad = TAPS + 2,
      xp = new Float64Array(x.length + 2 * pad);
    xp.set(x, pad);
    for (let p = 1; p < OS; p++) {
      const dMin = Math.ceil(-(OSC + p) / OS),
        dMax = Math.floor((OSN - 1 - OSC - p) / OS);
      const nt = dMax - dMin + 1,
        taps = new Float64Array(nt);
      for (let t = 0; t < nt; t++) taps[t] = osH[OS * (dMin + t) + OSC + p];
      // acc(i) = sum_t xp[pad + i - dMin - t] * taps[t]
      for (let i = 0; i < x.length; i++) {
        const base = pad + i - dMin;
        let acc = 0;
        for (let t = 0; t < nt; t++) acc += xp[base - t] * taps[t];
        const a = acc < 0 ? -acc : acc;
        if (a > out[i]) out[i] = a;
      }
    }
  }
  return out;
}

/**
 * Look-ahead peak limiter (linked stereo, true-peak aware). Never lets the
 * estimated true peak exceed ceilingDb; release in seconds. Returns new sound
 * in the same shape as the input.
 */
export function limit(
  s,
  { ceilingDb = -1, lookahead = 0.0015, release = 0.08, sr = SR } = {},
) {
  const c = chans(s),
    n = lengthOf(c),
    ceil = dbToAmp(ceilingDb);
  const tp = truePeak(c);
  const req = new Float32Array(n);
  for (let i = 0; i < n; i++) req[i] = tp[i] > ceil ? ceil / tp[i] : 1;
  const L = Math.max(1, samples(lookahead, sr));
  // forward-looking min-hold over [i, i+L-1] (monotonic deque)
  const held = new Float32Array(n),
    dq = new Int32Array(n + L);
  let h = 0,
    t = 0;
  for (let i = n - 1; i >= 0; i--) {
    while (t > h && req[dq[t - 1]] >= req[i]) t--;
    dq[t++] = i;
    while (dq[h] > i + L - 1) h++;
    held[i] = req[dq[h]];
  }
  // backward moving average over L => smooth attack that reaches the
  // required gain exactly at the peak
  const g = new Float32Array(n);
  // before the start, assume the first window's gain (conservative)
  const h0 = n ? held[0] : 1;
  let acc = L * h0;
  for (let i = 0; i < n; i++) {
    acc += held[i] - (i >= L ? held[i - L] : h0);
    g[i] = acc / L;
  }
  // release: gain may only rise slowly
  const a = Math.exp(-1 / (release * sr));
  let y = 1;
  for (let i = 0; i < n; i++) {
    y = g[i] < y ? g[i] : g[i] + a * (y - g[i]);
    g[i] = y;
  }
  const out = c.map((ch) => {
    const o = new Float32Array(ch.length);
    for (let i = 0; i < ch.length; i++) o[i] = ch[i] * g[i];
    return o;
  });
  return s instanceof Float32Array ? out[0] : out;
}

/**
 * Normalize to a loudness target with a true-peak ceiling.
 * mode 'integrated' (default) uses gated LUFS, 'momentary' the max 400 ms.
 * The gain is applied, then a look-ahead limiter enforces the ceiling; this
 * repeats a few times so limiting doesn't leave the file under target.
 * Returns { sound, report } (sound in the input's shape).
 */
export function normalize(
  s,
  {
    target = -16,
    ceilingDb = -1,
    mode = "integrated",
    maxGainDb = 48,
    sr = SR,
  } = {},
) {
  let cur = chans(clone(s));
  for (let iter = 0; iter < 6; iter++) {
    const m = loudness(cur, { sr });
    const L = mode === "momentary" ? m.momentary : m.lufs;
    if (!Number.isFinite(L)) break;
    const g = Math.min(maxGainDb, target - L);
    if (Math.abs(g) < 0.1 && m.truePeakDb <= ceilingDb + 0.05) break;
    gain(cur, g);
    cur = limit(cur, { ceilingDb: ceilingDb - 0.1, sr });
  }
  const report = loudness(cur, { sr });
  return { sound: s instanceof Float32Array ? cur[0] : cur, report };
}

// ---------------------------------------------------------------- I/O

/**
 * Write PCM WAV (16- or 24-bit, mono/stereo). 16-bit gets TPDF dither.
 * Samples are clamped to [-1, 1].
 */
export function writeWav(path, s, { sr = SR, bits = 24, seed = 1 } = {}) {
  const c = chans(s),
    nch = c.length,
    n = lengthOf(c),
    bps = bits / 8;
  const data = n * nch * bps,
    buf = Buffer.alloc(44 + data);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + data, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(nch, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * nch * bps, 28);
  buf.writeUInt16LE(nch * bps, 32);
  buf.writeUInt16LE(bits, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(data, 40);
  const r = rng(seed);
  let o = 44;
  for (let i = 0; i < n; i++) {
    for (let ch = 0; ch < nch; ch++) {
      const v = c[ch][i] ?? 0;
      if (bits === 16) {
        const d = (r() - r()) / 32768;
        buf.writeInt16LE(Math.round(clamp(v + d, -1, 1) * 32767), o);
      } else {
        buf.writeIntLE(Math.round(clamp(v, -1, 1) * 8388607), o, 3);
      }
      o += bps;
    }
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buf);
  return path;
}

/** Read a PCM (16/24-bit) or float32 WAV. Returns { sound, sr }. */
export function readWav(path) {
  const b = readFileSync(path);
  let p = 12,
    fmt,
    sr,
    nch,
    bits,
    sound;
  while (p < b.length - 8) {
    const id = b.toString("ascii", p, p + 4),
      size = b.readUInt32LE(p + 4);
    if (id === "fmt ") {
      fmt = b.readUInt16LE(p + 8);
      nch = b.readUInt16LE(p + 10);
      sr = b.readUInt32LE(p + 12);
      bits = b.readUInt16LE(p + 22);
    }
    if (id === "data") {
      const bps = bits / 8,
        n = Math.floor(size / (bps * nch));
      sound = Array.from({ length: nch }, () => new Float32Array(n));
      let o = p + 8;
      for (let i = 0; i < n; i++)
        for (let c = 0; c < nch; c++, o += bps) {
          sound[c][i] =
            fmt === 3
              ? b.readFloatLE(o)
              : bits === 16
                ? b.readInt16LE(o) / 32768
                : bits === 24
                  ? b.readIntLE(o, 3) / 8388608
                  : b.readInt32LE(o) / 2147483648;
        }
    }
    p += 8 + size + (size & 1);
  }
  return { sound, sr };
}

/**
 * Encode WAV -> AAC in an .m4a container with macOS afconvert.
 * bitrate in bits/s (default 128k mono, 160k stereo per caller's choice).
 */
export function encode(wavPath, m4aPath, { bitrate = 160000 } = {}) {
  mkdirSync(dirname(m4aPath), { recursive: true });
  execFileSync(
    "/usr/bin/afconvert",
    ["-f", "m4af", "-d", "aac", "-b", String(bitrate), wavPath, m4aPath],
    { stdio: "pipe" },
  );
  return m4aPath;
}

/** Decode any afconvert-readable file to 16-bit WAV (for verification). */
export function decode(inPath, wavPath) {
  mkdirSync(dirname(wavPath), { recursive: true });
  execFileSync(
    "/usr/bin/afconvert",
    ["-f", "WAVE", "-d", "LEI16", inPath, wavPath],
    { stdio: "pipe" },
  );
  return readWav(wavPath);
}

/** Print and return a one-line summary: duration, channels, peaks, loudness. */
export function describe(name, s, { sr = SR, log = true } = {}) {
  const m = loudness(s, { sr });
  const f = (x) => (Number.isFinite(x) ? x.toFixed(1) : "-inf");
  const line = `${name.padEnd(28)} ${m.duration.toFixed(2)}s ${m.channels === 2 ? "st" : "mo"}  peak ${f(m.peakDb)} dBFS  TP ${f(m.truePeakDb)} dBTP  ${f(m.lufs)} LUFS  Mmax ${f(m.momentary)}  RMS ${f(m.rmsDb)}`;
  if (log) console.log(line);
  return { line, ...m };
}
