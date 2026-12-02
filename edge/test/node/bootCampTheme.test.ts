// Boot Camp pins three territory colours (ThemeProvider.tutorialColor) only
// in the tutorial game. The replay palette hands the theme a bare stub, not
// a PlayerView: the tutorial check must not throw on it.

import { PlayerType } from "@openfront/engine-api/game/GameTypes";
import { PINNED_COLORS } from "src/client/hud/BootCamp";
import { createThemeSettings } from "src/client/render/gl/RenderSettings";
import { SettingsTheme } from "src/client/theme/ThemeProvider";
import type { PlayerView } from "src/client/view";
import { describe, expect, it } from "vitest";

function stub(tutorial: boolean | undefined): PlayerView {
  return {
    id: () => "p1",
    type: () => PlayerType.Human,
    team: () => null,
    ...(tutorial === undefined ? {} : { inTutorialGame: () => tutorial }),
  } as unknown as PlayerView;
}

describe("Boot Camp pinned colours", () => {
  it("pins the player's colour in the tutorial game", () => {
    const theme = new SettingsTheme(createThemeSettings("default"));
    expect(theme.territoryColor(stub(true)).toHex()).toBe(PINNED_COLORS.player);
  });

  it("leaves other games and bare replay stubs to the usual pools", () => {
    const theme = new SettingsTheme(createThemeSettings("default"));
    expect(() => theme.territoryColor(stub(undefined))).not.toThrow();
    expect(theme.territoryColor(stub(false)).toHex()).not.toBe(
      PINNED_COLORS.player,
    );
  });
});
