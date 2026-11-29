// The one effects quality tier for every Frontliner screen: "high" plays every
// effect (the Battle Pass's drifting vault grid and doors, the legendary's lava
// lights and trails, the skin cards' molten pulse), "low" keeps the look but
// drops the motion and the extra GPU work, for lower-end devices.
//
// The player picks Auto / High / Low in Settings > Graphics ("Effects"). Auto
// is decided once per device on first run, from what the browser tells us
// (the GPU's renderer string and texture limit, device memory, CPU cores,
// prefers-reduced-motion) and a short frame-time probe, and remembered.
//
// Small and dependency-free on purpose: the homepage imports it.

export type EffectsTier = "high" | "low";
export type EffectsChoice = "auto" | EffectsTier;

/** The player's choice (Settings > Graphics > Effects). */
export const EFFECTS_CHOICE_KEY = "settings.effectsQuality";
/** The auto tier detected for this device, with the detector's version. */
const AUTO_TIER_KEY = "settings.effectsAutoTier";
/** Bumped when the detection rules change, so every device re-detects. */
const DETECT_VERSION = 1;

/** Fired on window (detail: the new tier) when the effective tier changes. */
export const EFFECTS_TIER_CHANGED_EVENT = "frontliner:effects-tier";

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private mode or blocked storage: it re-detects next visit, no harm.
  }
}

function isTier(v: unknown): v is EffectsTier {
  return v === "high" || v === "low";
}

let choice: EffectsChoice | null = null;

/** The player's choice; "auto" when unset or unreadable. */
export function effectsChoice(): EffectsChoice {
  if (choice === null) {
    const v = read(EFFECTS_CHOICE_KEY);
    choice = isTier(v) ? v : "auto";
  }
  return choice;
}

let autoTier: EffectsTier | null = null;

function storedAutoTier(): EffectsTier | null {
  const raw = read(AUTO_TIER_KEY);
  if (raw === null) return null;
  try {
    const v = JSON.parse(raw) as { v?: unknown; tier?: unknown };
    return v.v === DETECT_VERSION && isTier(v.tier) ? v.tier : null;
  } catch {
    return null;
  }
}

function prefersReducedMotion(): boolean {
  try {
    return matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

/**
 * The tier Auto picks on this device: low while the system asks for reduced
 * motion (read live, never stored), else the detected tier.
 */
export function autoEffectsTier(): EffectsTier {
  if (prefersReducedMotion()) return "low";
  autoTier ??= storedAutoTier() ?? staticTier();
  return autoTier;
}

/** The tier in effect: the player's choice, or the auto tier. */
export function effectsTier(): EffectsTier {
  const c = effectsChoice();
  return c === "auto" ? autoEffectsTier() : c;
}

export function isLowEffects(): boolean {
  return effectsTier() === "low";
}

function announce(before: EffectsTier): void {
  const now = effectsTier();
  applyDocumentTier(now);
  if (now === before) return;
  try {
    globalThis.dispatchEvent?.(
      new CustomEvent(EFFECTS_TIER_CHANGED_EVENT, { detail: now }),
    );
  } catch {
    // No window (tests): nothing listens.
  }
}

export function setEffectsChoice(next: EffectsChoice): void {
  const before = effectsTier();
  choice = next;
  if (next === "auto") {
    try {
      localStorage.removeItem(EFFECTS_CHOICE_KEY);
    } catch {
      // ignore
    }
  } else write(EFFECTS_CHOICE_KEY, next);
  announce(before);
}

/** `<html data-fx="high|low">`, for light-DOM CSS. */
function applyDocumentTier(tier: EffectsTier): void {
  try {
    document.documentElement.dataset.fx = tier;
  } catch {
    // No document (tests).
  }
}

// --- Detection ---------------------------------------------------------------

/** GPUs that cannot afford the full effects: software and old mobile parts. */
const WEAK_GPU =
  /swiftshader|llvmpipe|softpipe|software|microsoft basic render|mali-(4[0-9]{2}|t[0-9]{3})\b|mali-g(31|51|52|57)\b|adreno \(tm\) [2-5][0-9]{2}\b|adreno [2-5][0-9]{2}\b|powervr|sgx|intel\(r\) hd graphics( [2-5][0-9]{3})?(?! ?[0-9])|intel\(r\) (gma|g41|q45)|gma [0-9]/i;

export interface DeviceSignals {
  renderer: string | null;
  maxTextureSize: number | null;
  deviceMemory: number | null;
  cores: number | null;
  reducedMotion: boolean;
}

/** The tier the device's signals call for (no frame probe). Exported for tests. */
export function tierFromSignals(s: DeviceSignals): EffectsTier {
  if (s.reducedMotion) return "low";
  if (s.renderer !== null && WEAK_GPU.test(s.renderer)) return "low";
  if (s.maxTextureSize !== null && s.maxTextureSize < 8192) return "low";
  if (s.deviceMemory !== null && s.deviceMemory <= 2) return "low";
  if (s.cores !== null && s.cores <= 2) return "low";
  // Both modest: a budget phone or an old laptop.
  if (
    s.deviceMemory !== null &&
    s.deviceMemory <= 4 &&
    s.cores !== null &&
    s.cores <= 4
  )
    return "low";
  return "high";
}

function gpuInfo(): { renderer: string | null; maxTextureSize: number | null } {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
    if (!gl) return { renderer: null, maxTextureSize: null };
    const dbg = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = String(
      gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? "",
    );
    const maxTextureSize = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || null;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return { renderer, maxTextureSize };
  } catch {
    return { renderer: null, maxTextureSize: null };
  }
}

export function deviceSignals(): DeviceSignals {
  const nav = (globalThis.navigator ?? {}) as Navigator & {
    deviceMemory?: number;
  };
  const reducedMotion = prefersReducedMotion();
  return {
    ...gpuInfo(),
    deviceMemory:
      typeof nav.deviceMemory === "number" ? nav.deviceMemory : null,
    cores:
      typeof nav.hardwareConcurrency === "number"
        ? nav.hardwareConcurrency
        : null,
    reducedMotion,
  };
}

/** The device's tier from its signals; reduced motion is applied live instead. */
function staticTier(): EffectsTier {
  return tierFromSignals({ ...deviceSignals(), reducedMotion: false });
}

/**
 * Median frame time (ms) over `frames` animation frames, or null when rAF does
 * not run (a hidden tab). Exported for tests.
 */
export function probeFrameTime(frames = 40): Promise<number | null> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame !== "function" || document.hidden) {
      resolve(null);
      return;
    }
    const deltas: number[] = [];
    let last = -1;
    const give = setTimeout(() => resolve(null), 4000);
    const step = (t: number) => {
      if (last >= 0) deltas.push(t - last);
      last = t;
      if (deltas.length < frames) {
        requestAnimationFrame(step);
        return;
      }
      clearTimeout(give);
      deltas.sort((a, b) => a - b);
      resolve(deltas[deltas.length >> 1]);
    };
    requestAnimationFrame(step);
  });
}

/** A median frame slower than this (~40 fps) on an idle page means low. */
const SLOW_FRAME_MS = 24;

let started = false;

/**
 * Called once from Main: sets `<html data-fx>`, and on a device's first run
 * decides the auto tier (signals now, then a frame probe once the page is
 * idle) and stores it.
 */
export function initEffectsQuality(): void {
  if (started) return;
  started = true;
  applyDocumentTier(effectsTier());
  if (storedAutoTier() !== null) return;
  const before = effectsTier();
  autoTier = staticTier();
  if (autoTier === "low") {
    write(AUTO_TIER_KEY, JSON.stringify({ v: DETECT_VERSION, tier: "low" }));
    announce(before);
    return;
  }
  // The signals say high: confirm with a frame probe once the page settles
  // (the first seconds of a load are busy on every device).
  const probe = () =>
    void probeFrameTime().then((ms) => {
      if (ms === null) return; // hidden tab: try again next visit
      const b = effectsTier();
      autoTier = ms > SLOW_FRAME_MS ? "low" : "high";
      write(
        AUTO_TIER_KEY,
        JSON.stringify({ v: DETECT_VERSION, tier: autoTier }),
      );
      announce(b);
    });
  const idle = (
    globalThis as { requestIdleCallback?: (cb: () => void, o?: object) => void }
  ).requestIdleCallback;
  setTimeout(() => {
    if (idle) idle(probe, { timeout: 4000 });
    else probe();
  }, 3000);
}

/** Tests only: forget the cached choice and auto tier. */
export function resetEffectsQualityForTests(): void {
  choice = null;
  autoTier = null;
  started = false;
}
