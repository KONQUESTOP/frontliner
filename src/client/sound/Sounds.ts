import { assetUrl } from "@openfront/shared/AssetUrls";
import { GameEvent } from "@openfront/shared/EventBus";
import { AudioCategory } from "../UserSettings";

export type SoundEffect =
  | "ka-ching"
  | "conquered"
  | "atom-hit"
  | "atom-launch"
  | "hydrogen-hit"
  | "hydrogen-launch"
  | "mirv-launch"
  | "alliance-suggested"
  | "alliance-broken"
  | "build-port"
  | "build-city"
  | "build-defense-post"
  | "build-warship"
  | "sam-built"
  | "silo-built"
  | "message"
  | "click"
  | "click-1"
  | "click-2"
  | "click-3"
  | "slider"
  | "alliance-accepted"
  | "alliance-declined"
  | "build-factory"
  | "build-train-station"
  | "transport-ship"
  | "nuke-warning"
  | "spawn"
  | "game-start"
  | "victory"
  | "defeat"
  | "bomb-whistle"
  | "sam-shoot"
  | "sam-hit"
  | "warship-shot"
  | "warship-lost";

export const soundEffectUrls: ReadonlyMap<SoundEffect, string> = new Map([
  ["ka-ching", assetUrl("sounds/effects/ka-ching.m4a")],
  ["conquered", assetUrl("sounds/effects/conquered.m4a")],
  ["atom-hit", assetUrl("sounds/effects/atom-hit.m4a")],
  ["atom-launch", assetUrl("sounds/effects/atom-launch.m4a")],
  ["hydrogen-hit", assetUrl("sounds/effects/hydrogen-hit.m4a")],
  ["hydrogen-launch", assetUrl("sounds/effects/hydrogen-launch.m4a")],
  ["mirv-launch", assetUrl("sounds/effects/mirv-launch.m4a")],
  ["alliance-suggested", assetUrl("sounds/effects/alliance-suggested.m4a")],
  ["alliance-broken", assetUrl("sounds/effects/alliance-broken.m4a")],
  ["build-port", assetUrl("sounds/effects/build-port.m4a")],
  ["build-city", assetUrl("sounds/effects/build-city.m4a")],
  ["build-defense-post", assetUrl("sounds/effects/build-defense-post.m4a")],
  ["build-warship", assetUrl("sounds/effects/build-warship.m4a")],
  ["sam-built", assetUrl("sounds/effects/sam-built.m4a")],
  ["silo-built", assetUrl("sounds/effects/silo-built.m4a")],
  // Same morse-code cue as the alliance request, per the designer's notes.
  // One asset, two registry entries, rather than two identical files.
  ["message", assetUrl("sounds/effects/alliance-suggested.m4a")],
  ["click", assetUrl("sounds/effects/click.m4a")],
  ["click-1", assetUrl("sounds/effects/click-1.m4a")],
  ["click-2", assetUrl("sounds/effects/click-2.m4a")],
  ["click-3", assetUrl("sounds/effects/click-3.m4a")],
  ["slider", assetUrl("sounds/effects/slider.m4a")],
  ["alliance-accepted", assetUrl("sounds/effects/alliance-accepted.m4a")],
  ["alliance-declined", assetUrl("sounds/effects/alliance-declined.m4a")],
  ["build-factory", assetUrl("sounds/effects/build-factory.m4a")],
  ["build-train-station", assetUrl("sounds/effects/build-train-station.m4a")],
  ["transport-ship", assetUrl("sounds/effects/transport-ship.m4a")],
  ["nuke-warning", assetUrl("sounds/effects/nuke-warning.m4a")],
  ["spawn", assetUrl("sounds/effects/spawn.m4a")],
  ["game-start", assetUrl("sounds/effects/game-start.m4a")],
  ["victory", assetUrl("sounds/effects/victory.m4a")],
  ["defeat", assetUrl("sounds/effects/defeat.m4a")],
  ["bomb-whistle", assetUrl("sounds/effects/bomb-whistle.m4a")],
  ["sam-shoot", assetUrl("sounds/effects/sam-shoot.m4a")],
  ["sam-hit", assetUrl("sounds/effects/sam-hit.m4a")],
  ["warship-shot", assetUrl("sounds/effects/warship-shot.m4a")],
  ["warship-lost", assetUrl("sounds/effects/warship-lost.m4a")],
]);

export type AmbienceTrack = "city" | "factory" | "missile-silo" | "sam-silo";

export const ambienceUrls: ReadonlyMap<AmbienceTrack, string> = new Map([
  ["city", assetUrl("sounds/ambience/city.m4a")],
  ["factory", assetUrl("sounds/ambience/factory.m4a")],
  ["missile-silo", assetUrl("sounds/ambience/missile-silo.m4a")],
  ["sam-silo", assetUrl("sounds/ambience/sam-silo.m4a")],
]);

export class PlaySoundEffectEvent implements GameEvent {
  constructor(public readonly effect: SoundEffect) {}
}

/**
 * Mixer channel a cue plays on. "master" is the global trim and "music" is
 * owned by the two looping tracks, so neither is ever a cue's channel.
 */
export type CueCategory = Exclude<AudioCategory, "master" | "music">;

// Exhaustive by type: adding a SoundEffect without a channel fails to compile.
const CUE_CATEGORY: Record<SoundEffect, Exclude<CueCategory, "ambience">> = {
  // Interface — frequent, information-free, first thing people turn off.
  click: "interface",
  "click-1": "interface",
  "click-2": "interface",
  "click-3": "interface",
  slider: "interface",

  // Alerts — things the player needs to know, which is why they stay audible
  // when the window is unfocused unless that is turned off.
  "nuke-warning": "alerts",
  "alliance-suggested": "alerts",
  "alliance-accepted": "alerts",
  "alliance-declined": "alerts",
  "alliance-broken": "alerts",
  message: "alerts",

  // Effects — the world and the player's own actions.
  "atom-launch": "effects",
  "atom-hit": "effects",
  "hydrogen-launch": "effects",
  "hydrogen-hit": "effects",
  "mirv-launch": "effects",
  "bomb-whistle": "effects",
  "sam-shoot": "effects",
  "sam-hit": "effects",
  "warship-shot": "effects",
  "warship-lost": "effects",
  "ka-ching": "effects",
  conquered: "effects",
  "build-port": "effects",
  "build-city": "effects",
  "build-defense-post": "effects",
  "build-warship": "effects",
  "build-factory": "effects",
  "build-train-station": "effects",
  "sam-built": "effects",
  "silo-built": "effects",
  "transport-ship": "effects",
  spawn: "effects",
  "game-start": "effects",
  victory: "effects",
  defeat: "effects",
};

/** Channel of a cue. A pure function of the name — call sites never choose. */
export function categoryOf(name: SoundEffect | AmbienceTrack): CueCategory {
  return ambienceUrls.has(name as AmbienceTrack)
    ? "ambience"
    : CUE_CATEGORY[name as SoundEffect];
}

export class SetAmbienceEvent implements GameEvent {
  /**
   * @param gain 0-1 zoom envelope from AmbienceController, multiplied by the
   *   ambience channel volume. Aiden's spec is -20 dB under the cues at the
   *   deepest zoom, fading to silence as the player pulls back; see
   *   AMBIENCE_PEAK_GAIN for why that lands at 0.3 rather than 0.1.
   */
  constructor(
    public readonly track: AmbienceTrack | null,
    public readonly gain: number = 1,
  ) {}
}
