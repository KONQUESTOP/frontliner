import type { GameEvent } from "@openfront/shared/EventBus";

/**
 * Which parts of the bottom HUD Boot Camp shows (BootCamp.hudFor), and
 * what it points at there. The control panel and the build bar follow it.
 */
export interface BootCampHud {
  /** The gold counter. */
  gold: boolean;
  /** The attack ratio slider (and its label / phone button). */
  slider: boolean;
  /** The build bar. */
  buildBar: boolean;
  /** Dim every build slot but the highlighted one, and hide its hotkey. */
  dimBuild: boolean;
  /** Show the "Suggested 40%" bubble on the slider at this ratio (0..1). */
  suggestRatio: number | null;
}

/** Emitted by the Boot Camp overlay when the HUD locks change; null clears them. */
export class BootCampHudEvent implements GameEvent {
  constructor(public readonly hud: BootCampHud | null) {}
}
