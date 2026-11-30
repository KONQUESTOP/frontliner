import { GameEnv } from "@openfront/shared/configuration/Env";
import { ClientEnv } from "../ClientEnv";
import { isLowEffects } from "../EffectsQuality";
import { isFrontlinerApi } from "../FrontlinerFlag";
import { portalAudioMuted } from "../PortalSettings";
import { UserSettings } from "../UserSettings";

// Small on purpose: the nav bars import this, so the homepage chunk only gets
// these few lines; the lab itself loads on the first click.

function isDevBuild(): boolean {
  try {
    return ClientEnv.env() === GameEnv.Dev;
  } catch {
    return false;
  }
}

/**
 * The battle pass: the dev build's test sandbox, or, with FRONTLINER_API,
 * the real pass backed by the edge API in every build.
 */
export function battlePassLabAvailable(): boolean {
  return isDevBuild() || isFrontlinerApi();
}

/**
 * Dev build only: the debugging hooks of the crate animation and audio
 * (`__crateForceTease`, `__crateTimeline`). Never in a production build.
 */
export function crateDevHooksEnabled(): boolean {
  return isDevBuild();
}

/**
 * The vault doors' sound needs an AudioContext made inside the nav click
 * itself (browsers only start audio from a user gesture), so it is made here,
 * before the lab's chunk loads, and handed to the lab (CrateAudio.adopt).
 * None when sound is off, motion is reduced or effects are low (no doors, so
 * no door sound).
 */
function gestureAudioContext(): AudioContext | null {
  try {
    const settings = new UserSettings();
    if (
      portalAudioMuted() ||
      settings.audioVolume("master") <= 0 ||
      settings.audioVolume("effects") <= 0
    )
      return null;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches)
      return null;
    if (isLowEffects()) return null;
    const Ctor =
      globalThis.AudioContext ??
      (globalThis as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    return Ctor ? new Ctor() : null;
  } catch {
    return null;
  }
}

export function openBattlePassLabLazy(): void {
  if (document.querySelector("bp-test-lab")) return;
  const audioContext = gestureAudioContext();
  void import("./BattlePassLab")
    .then((m) => m.openBattlePassLab({ audioContext }))
    .catch(() => void audioContext?.close().catch(() => undefined));
}
