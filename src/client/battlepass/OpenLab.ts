import { GameEnv } from "@openfront/shared/configuration/Env";
import { ClientEnv } from "../ClientEnv";
import { isFrontlinerApi } from "../FrontlinerFlag";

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

export function openBattlePassLabLazy(): void {
  void import("./BattlePassLab").then((m) => m.openBattlePassLab());
}
