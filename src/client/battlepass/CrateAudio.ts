import { assetUrl } from "@openfront/shared/AssetUrls";
import { portalAudioMuted } from "../PortalSettings";
import { UserSettings } from "../UserSettings";
import { crateDevHooksEnabled } from "./OpenLab";
import type { SkinRarity } from "./Skins";

/**
 * Sound for the crate opening (CrateOpening.ts), the vault doors and the
 * pass's claim / level-up. The cues are recorded-quality files from the
 * synthesized SFX pack (scripts/frontliner/sfx/vault.mjs renders them into
 * resources/sounds/effects), fetched and decoded once per page and played
 * through Web Audio so each one lands on its animation beat.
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
 * handler and calls unlock() there (or, for the claim / level-up cues, in a
 * claim click): an AudioContext is only ever created inside a click, so
 * nothing sounds before the player acts. The vault doors adopt() the one
 * OpenLab made in the nav click. Decoding happens earlier, in an
 * OfflineAudioContext, which needs no gesture and never sounds.
 * dispose() (overlay gone) silences everything at once and closes the
 * context; a disposed instance never plays again.
 *
 * Every entry point is wrapped: missing or broken Web Audio means no sound,
 * never an exception into the animation.
 */

type Ctx = AudioContext;

/** Fastest the reel tick may repeat; faster card changes are dropped. */
const TICK_MIN_GAP_S = 0.04;
/** A cue whose file arrives later than this after its beat is dropped. */
const LATE_LIMIT_S = 0.15;
/** crate-riser.m4a builds to its peak here, then holds it to the end. */
const RISER_PEAK_S = 4.5;
/** How far into the vault intro its file may still start (mid door swing). */
const VAULT_LATE_LIMIT_S = 0.9;
const VAULT_SOFT_LATE_LIMIT_S = 0.3;
const LOG_LIMIT = 200;
const TIMELINE_LIMIT = 2000;

/** The crate opening's cue files, all preloaded before the first open. */
const CRATE_CUES = [
  "crate-ticket-in",
  "crate-ticket-tear",
  "crate-thump",
  "crate-rattle",
  "crate-open",
  "crate-open-rare",
  "crate-tick",
  "crate-glint",
  "crate-riser",
  "crate-land",
  "crate-reveal-empty",
  "crate-reveal-common",
  "crate-reveal-rare",
  "crate-reveal-epic",
  "crate-reveal-legendary",
] as const;
const PASS_CUES = ["bp-claim", "bp-level-up"] as const;
type Cue =
  | (typeof CRATE_CUES)[number]
  | (typeof PASS_CUES)[number]
  | "vault-open"
  | "vault-open-soft";

/** The URL of a cue's file (OpenLab fetches the vault's ahead of the lab). */
export function cueUrl(name: Cue): string {
  return assetUrl(`sounds/effects/${name}.m4a`);
}

/** Decoded cues, shared by every instance (AudioBuffers are context-free). */
const decoded = new Map<Cue, Promise<AudioBuffer | null>>();
const ready = new Map<Cue, AudioBuffer>();
let decoder: BaseAudioContext | null = null;

/**
 * Decoding needs a context but no user gesture: an OfflineAudioContext does
 * it before anything may sound, so the files are ready when a cue fires.
 */
function decoderContext(): BaseAudioContext | null {
  if (decoder) return decoder;
  const Ctor =
    globalThis.OfflineAudioContext ??
    (
      globalThis as unknown as {
        webkitOfflineAudioContext?: typeof OfflineAudioContext;
      }
    ).webkitOfflineAudioContext;
  try {
    decoder = Ctor ? new Ctor(2, 1, 44100) : null;
  } catch {
    decoder = null;
  }
  return decoder;
}

function decode(bytes: ArrayBuffer): Promise<AudioBuffer | null> {
  const ctx = decoderContext();
  if (!ctx) return Promise.resolve(null);
  return new Promise<AudioBuffer | null>((resolve) => {
    try {
      // Callback form too: older WebKit returns no promise.
      const p = ctx.decodeAudioData(bytes, resolve, () => resolve(null));
      void p?.catch(() => resolve(null));
    } catch {
      resolve(null);
    }
  });
}

/**
 * The decoded file for `name`, fetched once per page. `bytes` hands in a
 * download already under way (OpenLab starts the vault's in the nav click).
 */
function load(
  name: Cue,
  bytes?: Promise<ArrayBuffer | null>,
): Promise<AudioBuffer | null> {
  let p = decoded.get(name);
  if (p) return p;
  const source =
    bytes ??
    fetch(cueUrl(name))
      .then((r) => (r.ok ? r.arrayBuffer() : null))
      .catch(() => null);
  p = source
    .then((b) => (b ? decode(b) : null))
    .then((buf) => {
      if (buf) ready.set(name, buf);
      // A failed download may be retried by a later opening.
      else decoded.delete(name);
      return buf;
    })
    .catch(() => {
      decoded.delete(name);
      return null;
    });
  decoded.set(name, p);
  return p;
}

interface PlayOpts {
  /** Seconds into the file to start from (a cue joining late). */
  offset?: number;
  /** Playback rate (the reel tick rises in pitch as it slows). */
  rate?: number;
  /** Linear gain on top of the player's volume. */
  gain?: number;
  /** Extra fields for the dev timeline. */
  extra?: Record<string, unknown>;
}

/** Player volume for these cues, 0 when muted (shared with the instances). */
function cueVolume(settings: UserSettings): number {
  // Its own AudioContext, so Howler's mute does not reach it.
  if (portalAudioMuted()) return 0;
  const taper = (v: number) => {
    const c = Math.max(0, Math.min(1, v));
    return c * c;
  };
  return (
    taper(settings.audioVolume("master")) *
    taper(settings.audioVolume("effects"))
  );
}

/**
 * Downloads and decodes the crate and pass cues (the lab calls it as it
 * opens, so the first crate has its sounds). Nothing when sound is off.
 */
export function preloadCrateSounds(
  settings: UserSettings = new UserSettings(),
): void {
  try {
    if (cueVolume(settings) <= 0) return;
    for (const name of [...CRATE_CUES, ...PASS_CUES]) void load(name);
  } catch {
    // No sound is fine.
  }
}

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
  private riserGain: GainNode | null = null;
  private riserNodes: AudioScheduledSourceNode[] = [];
  /** Sources not yet finished, so a skip can cut what is still queued. */
  private live = new Set<AudioScheduledSourceNode>();
  /** Bumped by a skip or dispose: cues still waiting for a file give up. */
  private generation = 0;
  private lastTick = 0;
  private disposed = false;
  /** A context made inside another click (adopt()), used instead of a new one. */
  private adopted: Ctx | null = null;
  private count = 0;
  private log: string[] = [];

  constructor(private readonly settings: UserSettings = new UserSettings()) {}

  /**
   * Call ONLY from a click (the one that opens a crate, or a claim): builds
   * the context if sound is on. Without it this instance stays silent for
   * good.
   */
  unlock(): void {
    if (this.disposed) return;
    this.safely(() => {
      if (this.volume() > 0) {
        this.ensure();
        preloadCrateSounds(this.settings);
      }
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
   * The Battle Pass vault door: vault-open.m4a is laid on VaultFx's timeline
   * (its 0 is the intro mounting: wheel, bolts, seal hiss at partAt, the
   * door swing, the lights at openAt). `started` is performance.now() at the
   * mount; a file that arrives late starts part-way in so it stays in step,
   * and one too late for the door stays silent. `soft` is the reduced-motion
   * fade: one muffled latch and a hum, quieter. `bytes` is the download
   * OpenLab began in the nav click.
   */
  vaultOpen(
    started: number,
    soft: boolean,
    bytes?: Promise<ArrayBuffer | null>,
  ): void {
    const name: Cue = soft ? "vault-open-soft" : "vault-open";
    const limit = soft ? VAULT_SOFT_LATE_LIMIT_S : VAULT_LATE_LIMIT_S;
    const gen = this.generation;
    this.safely(() => {
      void load(name, bytes).then((buf) => {
        if (!buf || gen !== this.generation) return;
        const elapsed = (performance.now() - started) / 1000;
        if (elapsed > limit) return;
        // Only on a running context: a suspended one would sound late.
        if (this.ctx?.state !== "running") return;
        this.play(name, 0, { offset: Math.max(0, elapsed) });
      });
    });
  }

  /** The ticket slides in (a card swish over steel). */
  ticketIn(): void {
    this.play("crate-ticket-in");
  }

  /** The ticket tears: call as the halves start to fly apart. */
  tear(): void {
    this.play("crate-ticket-tear");
  }

  /** The crate lands, `delay` seconds from now (its drop-in settling). */
  thump(delay: number): void {
    this.play("crate-thump", delay);
  }

  /** The crate shakes as its light builds: call as the shake starts. */
  rattle(): void {
    this.play("crate-rattle");
  }

  /** Latches pop and the lid blasts off: call as it starts moving. */
  lid(rare: boolean): void {
    this.play(rare ? "crate-open-rare" : "crate-open");
  }

  /** A pass reward claimed. */
  claim(): void {
    this.play("bp-claim");
  }

  /** A pass level gained. */
  levelUp(): void {
    this.play("bp-level-up");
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
    // Ticks only ever play from a decoded file: a late tick is no tick.
    if (!ready.has("crate-tick")) return false;
    const played = this.play("crate-tick", 0, {
      rate: 0.9 + 0.35 * s,
      gain: 0.5 + 0.5 * s,
      extra,
    });
    if (played && legendary && s > 0.3) {
      this.play("crate-glint", 0.01, { gain: s, extra });
    }
    return played;
  }

  /**
   * Tension builds from `start` to `end`, both AudioContext times (from
   * clock()), so it lines up with the reel scheduled off the same reading.
   * It holds at its peak until stopRiser() (the landing) cuts it.
   */
  riser(start: number, end: number): void {
    const gen = this.generation;
    const go = (buf: AudioBuffer) => {
      const ctx = this.ctx;
      if (!ctx || !this.bus || this.disposed || gen !== this.generation) return;
      const now = ctx.currentTime;
      if (now >= end) return;
      if (this.applyVolume() <= 0) return;
      this.stopRiser();
      // The file peaks at RISER_PEAK_S: start it so that moment is `end`,
      // part-way in when the build is shorter than the file's.
      const at = Math.max(start, now + 0.005, end - RISER_PEAK_S);
      const offset = Math.max(0, RISER_PEAK_S - (end - at));
      const g = ctx.createGain();
      g.gain.value = 1;
      g.connect(this.bus);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(g);
      src.start(at, offset);
      this.track(src, at);
      this.riserGain = g;
      this.riserNodes = [src];
      this.count++;
      this.log.push("crate-riser");
      if (this.log.length > LOG_LIMIT) this.log.shift();
      this.record("crate-riser", at - now, { endIn: end - now, offset });
    };
    this.safely(() => {
      const buf = ready.get("crate-riser");
      if (buf) go(buf);
      else
        void load("crate-riser").then((b) => {
          if (b) this.safely(() => go(b));
        });
    });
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
    this.play("crate-land");
  }

  /** Result stinger: a rarity, or null for an empty crate. */
  reveal(rarity: SkinRarity | null): void {
    this.play(`crate-reveal-${rarity ?? "empty"}`);
  }

  /** Stops anything queued to start later (a skip jumps past it). */
  cancelPending(): void {
    // Cues still waiting for their file belong to the skipped part too.
    this.generation++;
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
    this.generation++;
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
    return cueVolume(this.settings);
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
    // The files are mastered already: this only catches overlaps (ticks on
    // the riser, a reveal on the landing's tail) before they could clip.
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -3;
    limiter.knee.value = 2;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.15;
    limiter.connect(ctx.destination);
    const bus = ctx.createGain();
    bus.gain.value = 0;
    bus.connect(limiter);
    this.ctx = ctx;
    this.bus = bus;
    return ctx;
  }

  /**
   * Sets the bus to the player's volume (read fresh, so a slider moved since
   * the last cue applies) and returns it. Straight to it from silence, so the
   * first cue's attack is not ramped away; smoothly otherwise.
   */
  private applyVolume(): number {
    const ctx = this.ctx;
    const bus = this.bus;
    if (!ctx || !bus) return 0;
    const vol = this.volume();
    const now = ctx.currentTime;
    if (bus.gain.value <= 0.0001) {
      bus.gain.cancelScheduledValues(now);
      bus.gain.setValueAtTime(vol, now);
    } else {
      bus.gain.setTargetAtTime(vol, now, 0.01);
    }
    return vol;
  }

  /**
   * Plays one cue's file `delay` seconds from now, if this opening has a
   * context and sound is on. Never creates a context (only unlock() does)
   * and never throws. A file still downloading is played when it arrives if
   * that is within LATE_LIMIT_S of its beat, else dropped. Returns whether
   * it was scheduled (or is waiting for its file).
   */
  private play(name: Cue, delay = 0, opts: PlayOpts = {}): boolean {
    if (this.disposed) return false;
    let scheduled = false;
    this.safely(() => {
      const ctx = this.ctx;
      if (!ctx || !this.bus || ctx.state === "closed") return;
      if (this.volume() <= 0) return;
      if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);
      const buf = ready.get(name);
      if (buf) {
        scheduled = this.start(
          name,
          buf,
          ctx.currentTime + 0.005 + Math.max(0, delay),
          opts,
        );
        return;
      }
      const due = ctx.currentTime + Math.max(0, delay);
      const gen = this.generation;
      scheduled = true;
      void load(name).then((b) => {
        if (!b || gen !== this.generation || this.ctx !== ctx) return;
        const late = ctx.currentTime - due;
        if (late > LATE_LIMIT_S) {
          this.record(`${name} (dropped: late)`, 0, { late });
          return;
        }
        this.safely(() =>
          this.start(name, b, Math.max(due, ctx.currentTime + 0.005), opts),
        );
      });
    });
    return scheduled;
  }

  /** Starts `buf` at context time `at` through the bus. */
  private start(
    name: Cue,
    buf: AudioBuffer,
    at: number,
    { offset = 0, rate = 1, gain = 1, extra = {} }: PlayOpts,
  ): boolean {
    const ctx = this.ctx;
    const bus = this.bus;
    if (!ctx || !bus || this.disposed || offset >= buf.duration) return false;
    if (this.applyVolume() <= 0) return false;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    if (gain !== 1) {
      const g = ctx.createGain();
      g.gain.value = gain;
      src.connect(g).connect(bus);
    } else {
      src.connect(bus);
    }
    src.start(at, offset);
    this.track(src, at);
    this.count++;
    this.log.push(name);
    if (this.log.length > LOG_LIMIT) this.log.shift();
    this.record(
      name,
      at - ctx.currentTime,
      offset ? { offset, ...extra } : extra,
    );
    return true;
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

  private safely(fn: () => void): void {
    try {
      fn();
    } catch (err) {
      console.warn("CrateAudio:", err);
    }
  }
}
