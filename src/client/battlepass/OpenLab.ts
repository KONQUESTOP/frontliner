import { assetUrl } from "@openfront/shared/AssetUrls";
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
 * Whether the lab opens with the plain fade instead of the vault doors
 * (BattlePassLab.startIntro decides the same way): reduced motion or low
 * effects. The fade gets the quieter vault-open-soft cue.
 */
function softIntro(): boolean {
  try {
    return (
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ===
        true || isLowEffects()
    );
  } catch {
    return true;
  }
}

/**
 * The vault doors' sound needs an AudioContext made inside the nav click
 * itself (browsers only start audio from a user gesture), so it is made here,
 * before the lab's chunk loads, and handed to the lab (CrateAudio.adopt).
 * None when sound is off.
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
  // The door's file downloads alongside the lab's chunk, so it is there (or
  // nearly) when the doors start moving.
  const vaultSound = audioContext
    ? fetch(
        assetUrl(
          `sounds/effects/${softIntro() ? "vault-open-soft" : "vault-open"}.m4a`,
        ),
      )
        .then((r) => (r.ok ? r.arrayBuffer() : null))
        .catch(() => null)
    : null;
  void import("./BattlePassLab")
    .then((m) => m.openBattlePassLab({ audioContext, vaultSound }))
    .catch(() => void audioContext?.close().catch(() => undefined));
}
