// Boot Camp's entry points (docs/BootCamp.md): the first-visit offer's place
// among the boot interrupts, its gate, the device flags, and the text keys
// the offer, the chip, Help and the Field Guide tips use.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BOOTCAMP_DONE_KEY,
  BOOTCAMP_OFFERED_KEY,
  bootcampDone,
  bootcampOffered,
  setBootcampDone,
  setBootcampOffered,
} from "src/client/BootCampFlags";
import {
  bootcampOfferDue,
  bootInterruptsForBoot,
  type BootInterruptInputs,
  MAX_BOOT_INTERRUPTS,
  nextBootInterrupt,
} from "src/client/BootInterrupts";
import {
  fieldGuideTipsFor,
  markFieldGuideTips,
} from "src/client/FieldGuideMode";
import { DONE_KEY, OFFERED_KEY } from "src/client/hud/BootCamp";
import { FIELD_GUIDE_TIPS } from "src/client/hud/FieldGuideTips";
import { afterEach, describe, expect, it, vi } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const en = JSON.parse(
  readFileSync(join(root, "resources/lang/en.json"), "utf8"),
) as Record<string, unknown>;

function lookup(key: string): unknown {
  return key
    .split(".")
    .reduce<unknown>(
      (o, k) =>
        o !== null && typeof o === "object"
          ? (o as Record<string, unknown>)[k]
          : undefined,
      en,
    );
}

/** A clean boot with nothing due. */
const quiet: BootInterruptInputs = {
  cleanHomepage: true,
  usernameStatus: undefined,
  username: "someone",
  usernameBase: "someone",
  grantWelcomeDue: false,
  grantEndedDue: false,
  giftEndingDue: false,
  giftEndingStringsReady: true,
  renewalPushedDue: false,
  renewalPushedStringsReady: true,
  grantStringsReady: true,
  steamNotice: null,
  steamNoticeStringsReady: true,
  rewardCount: 0,
  claimPromptDue: false,
  claimStringsReady: true,
  reportThanksDue: false,
  reportThanksStringsReady: true,
  promotionsPromptDue: false,
  promotionsPromptStringsReady: true,
};

describe("bootcamp-offer boot interrupt", () => {
  it("is the only interrupt on a quiet first boot", () => {
    expect(bootInterruptsForBoot({ ...quiet, bootcampOfferDue: true })).toEqual(
      ["bootcamp-offer"],
    );
  });

  it("never shows when not due, or off a clean homepage", () => {
    expect(bootInterruptsForBoot(quiet)).toEqual([]);
    expect(
      bootInterruptsForBoot({
        ...quiet,
        cleanHomepage: false,
        bootcampOfferDue: true,
      }),
    ).toEqual([]);
  });

  it("ranks after grant-welcome", () => {
    expect(
      bootInterruptsForBoot({
        ...quiet,
        grantWelcomeDue: true,
        bootcampOfferDue: true,
      }),
    ).toEqual(["grant-welcome", "bootcamp-offer"]);
  });

  it("goes ahead of the lower-ranked interrupts, which keep the second slot", () => {
    expect(
      bootInterruptsForBoot({
        ...quiet,
        rewardCount: 2,
        bootcampOfferDue: true,
      }),
    ).toEqual(["bootcamp-offer", "rewards"]);
  });

  it("caps a boot at MAX_BOOT_INTERRUPTS and leaves nextBootInterrupt alone", () => {
    const busy = {
      ...quiet,
      grantWelcomeDue: true,
      rewardCount: 3,
      reportThanksDue: true,
      bootcampOfferDue: true,
    };
    const all = bootInterruptsForBoot(busy);
    expect(all.length).toBeLessThanOrEqual(MAX_BOOT_INTERRUPTS);
    expect(MAX_BOOT_INTERRUPTS).toBe(2);
    // The old one-per-boot ranking never picks the offer.
    expect(nextBootInterrupt(busy)).toBe("grant-welcome");
    expect(nextBootInterrupt({ ...quiet, bootcampOfferDue: true })).toBeNull();
  });

  it("is due only for a brand-new player who was never offered it", () => {
    const fresh = {
      gamesPlayed: 0,
      done: false,
      offered: false,
      portalAutostart: false,
    };
    expect(bootcampOfferDue(fresh)).toBe(true);
    expect(bootcampOfferDue({ ...fresh, gamesPlayed: 1 })).toBe(false);
    expect(bootcampOfferDue({ ...fresh, done: true })).toBe(false);
    expect(bootcampOfferDue({ ...fresh, offered: true })).toBe(false);
    expect(bootcampOfferDue({ ...fresh, portalAutostart: true })).toBe(false);
  });
});

describe("Boot Camp device flags", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("use the keys the step machine names", () => {
    expect(BOOTCAMP_DONE_KEY).toBe(DONE_KEY);
    expect(BOOTCAMP_OFFERED_KEY).toBe(OFFERED_KEY);
  });

  it("round-trip through localStorage", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
    });
    expect(bootcampDone()).toBe(false);
    expect(bootcampOffered()).toBe(false);
    setBootcampDone();
    setBootcampOffered();
    expect(bootcampDone()).toBe(true);
    expect(bootcampOffered()).toBe(true);
    expect(store.get("fl_bootcamp_done")).toBe("1");
    expect(store.get("fl_bootcamp_offered")).toBe("1");
  });

  it("never throw when storage does", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    });
    expect(() => setBootcampDone()).not.toThrow();
    expect(() => setBootcampOffered()).not.toThrow();
    expect(bootcampDone()).toBe(false);
    expect(bootcampOffered()).toBe(false);
  });
});

describe("Field Guide tips mode marker", () => {
  it("applies to the marked game only", () => {
    markFieldGuideTips("abc");
    expect(fieldGuideTipsFor("abc")).toBe(true);
    expect(fieldGuideTipsFor("xyz")).toBe(false);
  });
});

describe("Boot Camp entry text", () => {
  const keys = [
    "ftut.offer.title",
    "ftut.offer.body",
    "ftut.offer.start",
    "ftut.offer.later",
    "ftut.offer.close",
    "ftut.chip_home",
    "help_modal.in_game_tutorial",
    "help_modal.in_game_tutorial_desc",
    "help_modal.in_game_tutorial_start",
    "help_modal.in_game_tutorial_replay",
    "tutorial.title",
    "tutorial.close",
    "tutorial.tips.label",
    "tutorial.tips.coast_touch",
    ...FIELD_GUIDE_TIPS.map((t) => `tutorial.tips.${t}`),
  ];

  it.each(keys)("%s exists in en.json", (key) => {
    expect(typeof lookup(key)).toBe("string");
  });

  it("names the guide Field Guide and the tutorial Boot Camp", () => {
    expect(lookup("tutorial.title")).toBe("Field Guide");
    expect(lookup("help_modal.in_game_tutorial")).toBe("Boot Camp");
    expect(lookup("ftut.chip_home")).toBe("New? Boot Camp · 2 min");
  });

  it("gives the coast tip a Tap twin", () => {
    expect(lookup("tutorial.tips.coast")).toMatch(/Click/);
    expect(lookup("tutorial.tips.coast_touch")).toMatch(/Tap/);
  });
});
