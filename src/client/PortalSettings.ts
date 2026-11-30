// CrazyGames' player settings (SDK game.settings): "disable chat" and "mute
// audio". muteAudio outranks the game's own volume settings; a reward ad the
// player chose to watch also mutes the game while it plays.

import { crazyGamesSDK, type CrazyGamesSettings } from "./CrazyGamesSDK";
import { gamePortal } from "./GamePortal";

/** Fired when CrazyGames' "disable chat" turns on (an open chat closes). */
export const PORTAL_CHAT_DISABLED_EVENT = "portal-chat-disabled";

let chatDisabled = false;
let portalMuted = false;
let adPlaying = false;
let installed = false;

/** Whether quick chat is off (CrazyGames' disableChat setting). */
export function portalChatDisabled(): boolean {
  return chatDisabled;
}

async function applyMute(): Promise<void> {
  try {
    const { Howler } = await import("howler");
    Howler.mute(portalMuted || adPlaying);
  } catch {
    // No audio engine: nothing to mute.
  }
}

/** Game sound off: CrazyGames' muteAudio, or a reward ad playing. */
export function portalAudioMuted(): boolean {
  return portalMuted || adPlaying;
}

/** A reward ad started (true) or ended (false). */
export function setAdPlaying(playing: boolean): void {
  adPlaying = playing;
  void applyMute();
}

function apply(settings: CrazyGamesSettings): void {
  const was = chatDisabled;
  chatDisabled = settings.disableChat === true;
  if (chatDisabled && !was) {
    window.dispatchEvent(new Event(PORTAL_CHAT_DISABLED_EVENT));
  }
  const muted = settings.muteAudio === true;
  if (muted !== portalMuted) {
    portalMuted = muted;
    void applyMute();
  }
}

/** Follows CrazyGames' settings (call once at startup; no-op elsewhere). */
export function installPortalSettings(): void {
  if (installed || gamePortal.name() !== "crazygames") return;
  installed = true;
  void crazyGamesSDK.addSettingsListener(apply);
}
