import { portalAudioMuted } from "../PortalSettings";
import { UserSettings } from "../UserSettings";
import { crateDevHooksEnabled } from "./OpenLab";
import type { SkinRarity } from "./Skins";

/**
 * Procedural sound for the crate opening (CrateOpening.ts). Everything is
 * synthesised with Web Audio at play time: no files, nothing to download.
 *
 * Loudness follows the player's sound settings: the master slider times the
 * effects slider, each squared like the mixer's perceptual taper
 * (AudioMixer.perceptualGain). Either at 0 means silent, and no AudioContext
 * is ever created. The levels are read on every sound, so moving a slider
 * applies to the next one.
 *
 * Deliberately its own small AudioContext rather than Howler's, so the lab
 * does not pull howler into its import graph (see CuePlayer.ts) and nothing
 * here can disturb the mixer's limiter splice.
 *
 * One instance is one opening. The lab makes it inside the "Open" click
 * handler and calls unlock() there: that is the only place an AudioContext
 * is ever created, so nothing can sound unless the player opened a crate.
 * dispose() (overlay gone) silences everything at once and closes the
 * context; a disposed instance never plays again.
 *
 * Every entry point is wrapped: missing or broken Web Audio means no sound,
 * never an exception into the animation.
 */

type Ctx = AudioContext;

/** Headroom under the player's volume, before the compressor. */
const BUS_LEVEL = 0.8;
/** Fastest the reel tick may repeat; faster card changes are dropped. */
const TICK_MIN_GAP_S = 0.04;
const LOG_LIMIT = 200;
const TIMELINE_LIMIT = 2000;

export interface CrateAudioStats {
  /** Sounds scheduled since this instance was made. */
  count: number;
  /** Most recent sound names, oldest first (bounded). */
  log: string[];
  /** Whether an AudioContext exists. */
  hasContext: boolean;
  state: string;
}

/** One line of the dev-only timeline (`window.__crateTimeline`). */
export interface CrateTimelineEntry {
  /** "cue" for a sound, "visual" for the animation moment it follows. */
  kind: "cue" | "visual";
  name: string;
  /** performance.now() when logged. */
  perf: number;
  /** For a cue: when it sounds, on the performance clock. */
  perfAt?: number;
  /** For a cue: AudioContext time now and when it sounds. */
  ctxNow?: number;
  ctxAt?: number;
  /** Which opening (CrateAudio instance) it belongs to. */
  session?: number;
  [extra: string]: unknown;
}

let sessions = 0;

/**
 * The dev build's timeline sink, or null. Only the dev build gets one: it is
 * how the crate audio is checked against the animation.
 */
function timeline(): CrateTimelineEntry[] | null {
  if (!crateDevHooksEnabled()) return null;
  const g = globalThis as { __crateTimeline?: CrateTimelineEntry[] };
  g.__crateTimeline ??= [];
  return g.__crateTimeline;
}

/** Logs an animation moment next to the cues (dev build only). */
export function logCrateVisual(
  name: string,
  extra: Record<string, unknown> = {},
): void {
  try {
    const log = timeline();
    if (!log) return;
    log.push({ kind: "visual", name, perf: performance.now(), ...extra });
    if (log.length > TIMELINE_LIMIT) log.shift();
  } catch {
    // Diagnostics only.
  }
}

export class CrateAudio {
  /** Extra state for the timeline (phase, reel position...), dev only. */
  describe: (() => Record<string, unknown>) | null = null;
  readonly session = ++sessions;
  private ctx: Ctx | null = null;
  private bus: GainNode | null = null;
  private reverb: ConvolverNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private riserGain: GainNode | null = null;
  private riserNodes: AudioScheduledSourceNode[] = [];
  /** Sources not yet finished, so a skip can cut what is still queued. */
  private live = new Set<AudioScheduledSourceNode>();
  private lastTick = 0;
  private disposed = false;
  /** A context made inside another click (adopt()), used instead of a new one. */
  private adopted: Ctx | null = null;
  private count = 0;
  private log: string[] = [];

  constructor(private readonly settings: UserSettings = new UserSettings()) {}

  /**
   * Call ONLY from the click that opens a crate: builds the context if sound
   * is on. Without it this instance stays silent for good.
   */
  unlock(): void {
    if (this.disposed) return;
    this.safely(() => {
      if (this.volume() > 0) this.ensure();
      this.resume();
    });
  }

  /**
   * The one exception to "only the Open click": the Battle Pass nav click
   * makes an AudioContext inside its own gesture (OpenLab.ts, before the lab's
   * chunk loads) and the lab hands it here for the vault doors' cue. Same
   * volume rules as every crate cue: muted, it is closed at once.
   */
  adopt(ctx: Ctx): void {
    if (this.disposed || this.ctx) {
      void ctx.close().catch(() => undefined);
      return;
    }
    this.safely(() => {
      if (this.volume() <= 0) {
        void ctx.close().catch(() => undefined);
        return;
      }
      this.adopted = ctx;
      this.ensure();
      this.resume();
    });
  }

  /** Resumes a context the browser suspended (from a later click). */
  resume(): void {
    this.safely(() => {
      if (this.ctx?.state === "suspended") {
        void this.ctx.resume().catch(() => undefined);
      }
    });
  }

  /** AudioContext time and performance.now() read together, or null. */
  clock(): { ctx: number; perf: number } | null {
    const ctx = this.ctx;
    if (!ctx || this.disposed) return null;
    return { ctx: ctx.currentTime, perf: performance.now() };
  }

  stats(): CrateAudioStats {
    return {
      count: this.count,
      log: [...this.log],
      hasContext: this.ctx !== null,
      state: this.ctx?.state ?? "none",
    };
  }

  // --- Cues ---------------------------------------------------------------------

  /**
   * The Battle Pass vault doors: a latch thud, a short metal clank, then the
   * doors' pneumatic hiss and a faint shimmer as they part, `partIn` seconds
   * from now. Only on a running context: a suspended one would sound late.
   */
  vaultOpen(partIn: number): void {
    if (this.ctx?.state !== "running") return;
    const latchLead = 0.12;
    this.play(
      "vault-open",
      (_ctx, t) => {
        const part = t + latchLead;
        this.tone("sine", 120, t, 0.24, 0.3, { to: 45, attack: 0.003 });
        this.noise(t, 0.1, 0.1, "lowpass", 600, 150, 0.8);
        [262, 593, 957, 1371].forEach((f, i) =>
          this.tone(
            i % 2 ? "triangle" : "square",
            f,
            t + 0.02,
            0.26 - i * 0.04,
            0.022,
            {
              attack: 0.002,
              lowpass: 3500,
              send: 0.3,
            },
          ),
        );
        this.noise(part, 0.55, 0.07, "bandpass", 400, 2400, 0.7);
        this.noise(part, 0.4, 0.022, "highpass", 5200, 2600, 0.7);
        this.chime(part + 0.04, 1568, 0.022);
        this.chime(part + 0.1, 2093, 0.014);
      },
      Math.max(0, partIn - latchLead),
    );
  }

  /** The ticket slides in (a paper swish). */
  ticketIn(): void {
    this.play("ticket-in", (_ctx, t) => {
      this.noise(t, 0.28, 0.06, "bandpass", 500, 1400, 0.9);
    });
  }

  /** The ticket tears: call as the halves start to fly apart. */
  tear(): void {
    this.play("ticket-tear", (_ctx, tear) => {
      // A few paper fibres giving way, then the rip itself.
      for (let i = 0; i < 4; i++) {
        this.noise(tear + i * 0.018, 0.02, 0.12, "highpass", 3000, 3000, 0.7);
      }
      this.noise(tear + 0.03, 0.24, 0.3, "bandpass", 3200, 700, 1.4);
      this.noise(tear + 0.03, 0.12, 0.08, "lowpass", 900, 300, 0.7);
    });
  }

  /** The crate lands, `delay` seconds from now (its drop-in settling). */
  thump(delay: number): void {
    this.play(
      "crate-thump",
      (_ctx, thump) => {
        this.tone("sine", 150, thump, 0.32, 0.55, { to: 46, attack: 0.004 });
        this.noise(thump, 0.12, 0.18, "lowpass", 400, 120, 0.8);
      },
      delay,
    );
  }

  /** The lid pops off (clank) and lifts (whoosh): call as it starts moving. */
  lid(rare: boolean): void {
    this.play("crate-lid", (_ctx, lid) => {
      // Inharmonic partials read as metal rather than a note.
      const partials = rare
        ? [587, 1321, 2113, 2969, 3870]
        : [523, 1187, 1913, 2741];
      partials.forEach((f, i) =>
        this.tone(
          i % 2 ? "triangle" : "square",
          f,
          lid,
          0.38 - i * 0.05,
          0.05,
          {
            attack: 0.002,
            lowpass: 5000,
            send: 0.25,
          },
        ),
      );
      this.noise(lid, 0.05, 0.14, "highpass", 2500, 2500, 0.7);
      this.noise(lid + 0.04, 0.55, 0.16, "bandpass", 300, 3200, 0.8);
      if (rare) {
        this.tone("sine", 1760, lid + 0.12, 0.7, 0.04, { send: 0.5 });
        this.tone("sine", 2637, lid + 0.2, 0.6, 0.03, { send: 0.5 });
      }
    });
  }

  /**
   * One reel card passing the marker. `slowness` 0..1 (0 = flying past, 1 =
   * crawling) raises pitch and level as the reel slows. `legendary` adds a
   * faint glint when the gold card is the one passing.
   */
  tick(
    slowness: number,
    legendary: boolean,
    extra: Record<string, unknown> = {},
  ): boolean {
    const ctx = this.ctx;
    if (!ctx || this.disposed) return false;
    const now = ctx.currentTime;
    if (now - this.lastTick < TICK_MIN_GAP_S) return false;
    this.lastTick = now;
    const s = Math.max(0, Math.min(1, slowness));
    return this.play(
      "tick",
      (_ctx, t) => {
        this.noise(t, 0.008, 0.06 + 0.06 * s, "highpass", 2200, 2200, 0.7);
        this.tone(
          "triangle",
          1300 + 700 * s,
          t,
          0.035 + 0.03 * s,
          0.07 + 0.07 * s,
          {
            to: 900 + 500 * s,
            attack: 0.001,
          },
        );
        if (legendary && s > 0.3) {
          this.tone("sine", 2793, t + 0.01, 0.35, 0.03 * s, { send: 0.6 });
        }
      },
      0,
      extra,
    );
  }

  /**
   * Tension builds from `start` to `end`, both AudioContext times (from
   * clock()), so it lines up with the reel scheduled off the same reading.
   * It holds at its peak until stopRiser() (the landing) cuts it.
   */
  riser(start: number, end: number): void {
    const now = this.ctx?.currentTime ?? 0;
    this.play(
      "riser",
      (ctx) => {
        this.stopRiser();
        start = Math.max(start, ctx.currentTime);
        end = Math.max(end, start + 0.3);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, start);
        g.gain.exponentialRampToValueAtTime(0.06, end);
        g.connect(this.bus!);
        const lp = ctx.createBiquadFilter();
        lp.type = "lowpass";
        lp.Q.value = 4;
        lp.frequency.setValueAtTime(300, start);
        lp.frequency.exponentialRampToValueAtTime(2600, end);
        lp.connect(g);
        const nodes: AudioScheduledSourceNode[] = [];
        for (const detune of [-8, 7]) {
          const osc = ctx.createOscillator();
          osc.type = "sawtooth";
          osc.detune.value = detune;
          osc.frequency.setValueAtTime(110, start);
          osc.frequency.exponentialRampToValueAtTime(330, end);
          osc.connect(lp);
          nodes.push(osc);
        }
        const air = this.noiseSource(ctx);
        if (air) {
          const hp = ctx.createBiquadFilter();
          hp.type = "highpass";
          hp.frequency.setValueAtTime(1500, start);
          hp.frequency.exponentialRampToValueAtTime(6000, end);
          const ag = ctx.createGain();
          ag.gain.value = 0.35;
          air.connect(hp).connect(ag).connect(g);
          nodes.push(air);
        }
        for (const n of nodes) {
          n.start(start);
          // Safety net only: the landing stops it far sooner.
          n.stop(end + 3);
          this.track(n, start);
        }
        this.riserGain = g;
        this.riserNodes = nodes;
      },
      start - now,
      { endIn: end - now },
    );
  }

  /** Fades the riser out quickly (landing, skip). */
  stopRiser(): void {
    this.safely(() => {
      const ctx = this.ctx;
      const g = this.riserGain;
      if (!ctx || !g) return;
      const now = ctx.currentTime;
      g.gain.cancelScheduledValues(now);
      g.gain.setValueAtTime(Math.max(0.0001, g.gain.value), now);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.08);
      for (const n of this.riserNodes) {
        try {
          n.stop(now + 0.1);
        } catch {
          // Not started yet: stopping before start is allowed; anything else
          // means it already ended.
        }
      }
      this.riserGain = null;
      this.riserNodes = [];
    });
  }

  /** The reel stops on the winning card. */
  land(): void {
    this.stopRiser();
    this.play("land", (_ctx, t) => {
      this.tone("sine", 190, t, 0.22, 0.45, { to: 58, attack: 0.003 });
      this.noise(t, 0.015, 0.2, "highpass", 1800, 1800, 0.7);
      this.noise(t, 0.1, 0.12, "lowpass", 600, 150, 0.7);
      this.tone("triangle", 2100, t, 0.08, 0.08, { to: 1500 });
    });
  }

  /** Result stinger: a rarity, or null for an empty crate. */
  reveal(rarity: SkinRarity | null): void {
    this.play(`reveal-${rarity ?? "empty"}`, (_ctx, t) => {
      switch (rarity) {
        case null:
          // Soft descending "bonk", two drops.
          this.tone("sine", 330, t, 0.3, 0.2, {
            to: 165,
            attack: 0.01,
            lowpass: 900,
          });
          this.tone("sine", 247, t + 0.2, 0.4, 0.17, {
            to: 118,
            attack: 0.01,
            lowpass: 700,
          });
          this.noise(t, 0.05, 0.05, "lowpass", 500, 200, 0.7);
          break;
        case "common":
          this.chime(t, 1046.5, 0.16);
          this.chime(t + 0.12, 1568, 0.15);
          break;
        case "rare":
          [659.25, 830.61, 987.77, 1318.51].forEach((f, i) =>
            this.chime(t + i * 0.075, f, 0.12),
          );
          this.sparkle(t + 0.25, 0.9, 8, 0.025);
          break;
        case "epic":
          this.tone("sine", 55, t, 1.2, 0.3, { attack: 0.01, to: 45 });
          [220, 329.63, 440, 554.37, 659.25].forEach((f) =>
            this.pad(t, f, 1.8, 0.05),
          );
          this.chime(t + 0.05, 1318.51, 0.08);
          this.sparkle(t + 0.15, 1.2, 12, 0.025);
          break;
        case "legendary": {
          this.tone("sine", 50, t, 1.6, 0.32, { attack: 0.01, to: 42 });
          const notes = [392, 523.25, 659.25, 783.99];
          notes.forEach((f, i) => {
            const last = i === notes.length - 1;
            this.brass(t + i * 0.13, f, last ? 1.6 : 0.16, 0.07);
          });
          const chordAt = t + 0.39;
          [523.25, 659.25, 1046.5].forEach((f) =>
            this.brass(chordAt, f, 1.6, 0.045),
          );
          this.chime(chordAt, 2093, 0.06);
          this.sparkle(chordAt, 1.8, 22, 0.03);
          break;
        }
      }
    });
  }

  /** Stops anything queued to start later (a skip jumps past it). */
  cancelPending(): void {
    this.safely(() => {
      const ctx = this.ctx;
      if (!ctx) return;
      const now = ctx.currentTime;
      let cut = 0;
      for (const n of this.live) {
        const at = (n as AudioScheduledSourceNode & { startAt?: number })
          .startAt;
        if (at !== undefined && at > now + 0.01) {
          try {
            n.stop();
          } catch {
            // Already stopped.
          }
          this.live.delete(n);
          cut++;
        }
      }
      this.record("cancel-pending", 0, { cut });
    });
  }

  /**
   * The overlay is gone: silence everything now (queued ticks, the riser,
   * ringing tails) and close the context. Nothing plays after this.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.record("dispose", 0);
    const ctx = this.ctx;
    this.ctx = null;
    this.riserGain = null;
    this.riserNodes = [];
    if (this.adopted) void this.adopted.close().catch(() => undefined);
    this.adopted = null;
    if (!ctx) return;
    this.safely(() => {
      const now = ctx.currentTime;
      if (this.bus) {
        this.bus.gain.cancelScheduledValues(now);
        this.bus.gain.setValueAtTime(0, now);
      }
      for (const n of this.live) {
        try {
          n.stop();
        } catch {
          // Already stopped.
        }
      }
      this.live.clear();
      void ctx.close().catch(() => undefined);
    });
  }

  // --- Plumbing -----------------------------------------------------------------

  /** Player volume for these cues, 0 when muted. */
  private volume(): number {
    // Its own AudioContext, so Howler's mute does not reach it.
    if (portalAudioMuted()) return 0;
    const taper = (v: number) => {
      const c = Math.max(0, Math.min(1, v));
      return c * c;
    };
    return (
      taper(this.settings.audioVolume("master")) *
      taper(this.settings.audioVolume("effects"))
    );
  }

  private ensure(): Ctx | null {
    if (this.ctx) return this.ctx;
    const Ctor =
      globalThis.AudioContext ??
      (globalThis as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    const ctx = this.adopted ?? (Ctor ? new Ctor() : null);
    this.adopted = null;
    if (!ctx) return null;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 8;
    comp.ratio.value = 8;
    comp.attack.value = 0.003;
    comp.release.value = 0.2;
    comp.connect(ctx.destination);
    const bus = ctx.createGain();
    bus.gain.value = 0;
    bus.connect(comp);
    // A short, generated room so the stingers have a tail.
    const reverb = ctx.createConvolver();
    reverb.buffer = this.impulse(ctx, 1.4);
    const wet = ctx.createGain();
    wet.gain.value = 0.5;
    reverb.connect(wet).connect(bus);
    const noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    this.ctx = ctx;
    this.bus = bus;
    this.reverb = reverb;
    this.noiseBuffer = noise;
    return ctx;
  }

  private impulse(ctx: Ctx, seconds: number): AudioBuffer {
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        const k = 1 - i / len;
        d[i] = (Math.random() * 2 - 1) * k * k * k;
      }
    }
    return buf;
  }

  /**
   * Runs one cue `delay` seconds from now, if this opening has a context and
   * sound is on. Never creates a context (only unlock() does) and never
   * throws. Returns whether it was scheduled.
   */
  private play(
    name: string,
    build: (ctx: Ctx, t: number) => void,
    delay = 0,
    extra: Record<string, unknown> = {},
  ): boolean {
    if (this.disposed) return false;
    let played = false;
    this.safely(() => {
      const ctx = this.ctx;
      if (!ctx || !this.bus || ctx.state === "closed") return;
      const vol = this.volume();
      if (vol <= 0) return;
      if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);
      const now = ctx.currentTime;
      this.bus.gain.setTargetAtTime(vol * BUS_LEVEL, now, 0.01);
      const at = now + 0.005 + Math.max(0, delay);
      build(ctx, at);
      played = true;
      this.count++;
      this.log.push(name);
      if (this.log.length > LOG_LIMIT) this.log.shift();
      this.record(name, at - now, extra);
    });
    return played;
  }

  /** Dev timeline line for a cue `inS` seconds from now. */
  private record(
    name: string,
    inS: number,
    extra: Record<string, unknown> = {},
  ): void {
    try {
      const log = timeline();
      if (!log) return;
      const perf = performance.now();
      const ctxNow = this.ctx?.currentTime;
      log.push({
        kind: "cue",
        name,
        perf,
        perfAt: perf + inS * 1000,
        ctxNow,
        ctxAt: ctxNow === undefined ? undefined : ctxNow + inS,
        session: this.session,
        ...this.describe?.(),
        ...extra,
      });
      if (log.length > TIMELINE_LIMIT) log.shift();
    } catch {
      // Diagnostics only.
    }
  }

  private track(n: AudioScheduledSourceNode, startAt?: number): void {
    (n as AudioScheduledSourceNode & { startAt?: number }).startAt = startAt;
    this.live.add(n);
    n.onended = () => this.live.delete(n);
  }

  /** Gain envelope: quick attack to `peak`, exponential decay over `dur`. */
  private envelope(
    g: GainNode,
    t: number,
    attack: number,
    dur: number,
    peak: number,
  ) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(
      0.0001,
      t + Math.max(attack + 0.01, dur),
    );
  }

  private output(gain: GainNode, send: number): void {
    gain.connect(this.bus!);
    if (send > 0 && this.reverb && this.ctx) {
      const s = this.ctx.createGain();
      s.gain.value = send;
      gain.connect(s).connect(this.reverb);
    }
  }

  private tone(
    type: OscillatorType,
    freq: number,
    t: number,
    dur: number,
    peak: number,
    opts: {
      to?: number;
      attack?: number;
      lowpass?: number;
      send?: number;
      detune?: number;
    } = {},
  ): void {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (opts.to !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(opts.to, t + dur);
    }
    if (opts.detune) osc.detune.value = opts.detune;
    const g = ctx.createGain();
    this.envelope(g, t, opts.attack ?? 0.005, dur, peak);
    if (opts.lowpass) {
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = opts.lowpass;
      osc.connect(lp).connect(g);
    } else {
      osc.connect(g);
    }
    this.output(g, opts.send ?? 0);
    osc.start(t);
    osc.stop(t + dur + 0.05);
    this.track(osc, t);
  }

  private noiseSource(ctx: Ctx): AudioBufferSourceNode | null {
    if (!this.noiseBuffer) return null;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    return src;
  }

  private noise(
    t: number,
    dur: number,
    peak: number,
    filter: BiquadFilterType,
    from: number,
    to: number,
    q: number,
  ): void {
    const ctx = this.ctx!;
    const src = this.noiseSource(ctx);
    if (!src) return;
    const f = ctx.createBiquadFilter();
    f.type = filter;
    f.Q.value = q;
    f.frequency.setValueAtTime(from, t);
    if (to !== from) f.frequency.exponentialRampToValueAtTime(to, t + dur);
    const g = ctx.createGain();
    this.envelope(g, t, Math.min(0.005, dur / 3), dur, peak);
    src.connect(f).connect(g);
    this.output(g, 0);
    // Random offset so repeated bursts are not the same sample.
    src.start(t, Math.random() * 0.8);
    src.stop(t + dur + 0.05);
    this.track(src, t);
  }

  /** Bell-ish note: sine plus a quiet octave-and-a-fifth partial. */
  private chime(t: number, freq: number, peak: number): void {
    this.tone("sine", freq, t, 0.9, peak, { attack: 0.003, send: 0.45 });
    this.tone("triangle", freq * 2, t, 0.35, peak * 0.25, {
      attack: 0.002,
      send: 0.3,
    });
    this.tone("sine", freq * 3, t, 0.2, peak * 0.12, { attack: 0.002 });
  }

  /** Soft detuned saw chord tone through a lowpass. */
  private pad(t: number, freq: number, dur: number, peak: number): void {
    for (const detune of [-7, 6]) {
      this.tone("sawtooth", freq, t, dur, peak, {
        attack: 0.04,
        lowpass: 2200,
        send: 0.35,
        detune,
      });
    }
  }

  /** Brassy note: a saw whose filter opens on the attack. */
  private brass(t: number, freq: number, dur: number, peak: number): void {
    const ctx = this.ctx!;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + 0.03);
    g.gain.setValueAtTime(peak * 0.85, t + Math.max(0.05, dur * 0.6));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.25);
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.Q.value = 2;
    lp.frequency.setValueAtTime(600, t);
    lp.frequency.exponentialRampToValueAtTime(3200, t + 0.06);
    lp.frequency.exponentialRampToValueAtTime(1600, t + 0.4);
    lp.connect(g);
    this.output(g, 0.3);
    for (const detune of [-6, 5]) {
      const osc = ctx.createOscillator();
      osc.type = "sawtooth";
      osc.frequency.value = freq;
      osc.detune.value = detune;
      osc.connect(lp);
      osc.start(t);
      osc.stop(t + dur + 0.3);
      this.track(osc, t);
    }
  }

  /** Scattered high glints. */
  private sparkle(t: number, spread: number, n: number, peak: number): void {
    for (let i = 0; i < n; i++) {
      const at = t + Math.random() * spread;
      const f = 2400 + Math.random() * 3200;
      this.tone("sine", f, at, 0.18 + Math.random() * 0.2, peak, {
        attack: 0.002,
        send: 0.6,
      });
    }
  }

  private safely(fn: () => void): void {
    try {
      fn();
    } catch (err) {
      console.warn("CrateAudio:", err);
    }
  }
}
