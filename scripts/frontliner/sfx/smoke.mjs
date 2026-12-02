// Smoke test for dsp.mjs: renders a 1 s test tone + noise burst and a 6 s
// stereo reverb tail into os.tmpdir(), encodes to .m4a, decodes it back,
// checks levels, and prints timings.
//   node scripts/frontliner/sfx/smoke.mjs

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as d from "./dsp.mjs";

const dir = mkdtempSync(join(tmpdir(), "frontliner-sfx-smoke-"));
const time = (label, fn) => {
  const t = performance.now();
  const v = fn();
  console.log(
    `${label.padEnd(34)} ${(performance.now() - t).toFixed(1).padStart(7)} ms`,
  );
  return v;
};
const r = d.rng("smoke");

// 1) 1 s test: 440 Hz tone with pitch drop, then a filtered noise burst.
const tone = time("tone (sine, pitch env)", () =>
  d.applyEnv(
    d.osc(
      "sine",
      [
        [0, 440],
        [0.5, 220, "exp"],
      ],
      0.5,
    ),
    d.adsr({ a: 0.01, d: 0.1, s: 0.7, r: 0.2, dur: 0.5 }),
  ),
);
const burst = time("noise burst (pink, swept LP)", () =>
  d.applyEnv(
    d.lowpass(
      d.pink(0.5, r),
      [
        [0, 8000],
        [0.5, 300, "exp"],
      ],
      { q: 1.2 },
    ),
    d.expDecay(0.4, { dur: 0.5 }),
  ),
);
const test = d.concat(tone, burst);
assert.equal(test.length, d.SR);
const { sound: testN, report } = time("normalize -16 LUFS / -1 dBTP", () =>
  d.normalize(test, { target: -16 }),
);
assert.ok(Math.abs(report.lufs - -16) < 0.6, `lufs ${report.lufs}`);
assert.ok(report.truePeakDb <= -0.9, `tp ${report.truePeakDb}`);
const wav = d.writeWav(join(dir, "test.wav"), testN);
const m4a = time("encode afconvert AAC", () =>
  d.encode(wav, join(dir, "test.m4a"), { bitrate: 128000 }),
);
const back = d.decode(m4a, join(dir, "test.decoded.wav"));
d.describe("test (rendered)", testN);
d.describe("test (decoded m4a)", back.sound, { sr: back.sr });

// 2) Speed: a 6 s stereo explosion-like tail through 5 s convolution reverb.
const big = time("6 s layered body (brown+sub+crackle)", () => {
  const body = d.applyEnv(
    d.lowpass(
      d.brown(6, r),
      [
        [0, 3000],
        [3, 200, "exp"],
      ],
      { stages: 2 },
    ),
    d.expDecay(3.5, { dur: 6 }),
  );
  const sub = d.applyEnv(
    d.osc(
      "sine",
      [
        [0, 70],
        [1.2, 28, "exp"],
      ],
      6,
    ),
    d.expDecay(1.5, { dur: 6 }),
  );
  const deb = d.crackle(6, {
    rate: [
      [0, 600],
      [3, 10, "exp"],
    ],
    stereo: true,
    r,
  });
  return d.mix([
    { sig: body },
    { sig: d.softClip(sub, 3), gain: -3 },
    { sig: deb, gain: -6 },
  ]);
});
const ir = time("makeIR 5 s stereo", () => d.makeIR({ dur: 5, t60: 3.5 }));
const wet = time("reverb (FFT conv 6 s x 5 s, st)", () =>
  d.reverb(big, { ir, mix: 0.5 }),
);
const plate = time("modal plate (12 modes, 1.5 s)", () =>
  d.modal(d.white(0.003, r), d.modes(320, "plate", { t60: 1.2, r }), {
    dur: 1.5,
  }),
);
const far = time("distance 2 km", () => d.distance(wet, 2000));
const lim = time("normalize 11 s stereo", () =>
  d.normalize(far, { target: -16 }),
);
d.describe("big (normalized)", lim.sound);
d.describe("plate (raw)", plate);
assert.ok(Number.isFinite(lim.report.lufs));
assert.ok(lim.report.truePeakDb <= -0.9);
// Determinism: same seed => identical samples.
assert.deepEqual(d.white(0.1, d.rng(42)), d.white(0.1, d.rng(42)));
// Convolution correctness vs. direct sum.
const a = Float32Array.of(1, 2, 3),
  b = Float32Array.of(0, 1, 0.5);
assert.deepEqual(
  Array.from(d.convolve(a, b)).map((x) => Math.round(x * 1e6) / 1e6 + 0),
  [0, 1, 2.5, 4, 1.5],
);
console.log(`OK  files in ${dir}`);
