import { GameEnv } from "@openfront/shared/configuration/Env";
import { ClientEnv } from "../ClientEnv";

// Small on purpose: the nav bars import this, so the homepage chunk only gets
// these few lines; the lab itself loads on the first click.

/** The battle pass test lab and its host tools exist only in the dev build. */
export function battlePassLabAvailable(): boolean {
  return ClientEnv.env() === GameEnv.Dev;
}

export function openBattlePassLabLazy(): void {
  void import("./BattlePassLab").then((m) => m.openBattlePassLab());
}
