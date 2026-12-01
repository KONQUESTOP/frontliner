// Round 2 locker: the land a party member stands on, and the loadout helpers
// the front-page locker and the Inventory share (src/client/inventory/Loadout.ts).

import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import {
  type CatalogExtra,
  extraFlare,
  extrasOfKind,
} from "@openfront/shared/FrontlinerCosmetics";
import {
  PARTY_LAND_IDS,
  PARTY_SLOT_SHAPES,
  PartyClientFrameSchema,
  partyLandOrNull,
  PartyMemberSchema,
} from "@openfront/shared/party/PartySchemas";
import { describe, expect, it } from "vitest";
import {
  extraSourceLine,
  extraUnlockedFor,
  LAND_CHANGED_EVENT,
  LAND_KEY,
} from "../../../src/client/inventory/Loadout";
import { TERRITORY_SHAPES } from "../../../src/client/inventory/TerritoryShapes";

function userMe(flares: string[] | undefined): UserMeResponse {
  return {
    user: {},
    player: { publicId: "abcDEF123", flares },
  } as unknown as UserMeResponse;
}

function firstOf(
  kind: "flag" | "crown" | "effect",
  pred: (e: CatalogExtra) => boolean,
): CatalogExtra {
  const e = extrasOfKind(kind).find(pred);
  if (e === undefined) throw new Error(`no ${kind} matches`);
  return e;
}

describe("party land ids", () => {
  it("are exactly the TERRITORY_SHAPES ids, in order", () => {
    expect([...PARTY_LAND_IDS]).toEqual(TERRITORY_SHAPES.map((s) => s.id));
  });

  it("every slot default is a known land", () => {
    for (const id of PARTY_SLOT_SHAPES) {
      expect(partyLandOrNull(id)).toBe(id);
    }
  });

  it("partyLandOrNull accepts every id and nothing else", () => {
    for (const id of PARTY_LAND_IDS) expect(partyLandOrNull(id)).toBe(id);
    for (const bad of [
      "",
      null,
      undefined,
      "atlantis",
      "NORTH_ISLAND",
      " iceland",
      "iceland ",
      "constructor",
      "__proto__",
    ]) {
      expect(partyLandOrNull(bad)).toBeNull();
    }
  });

  it("frames carry land as optional, old clients still parse", () => {
    const hello = {
      type: "hello",
      jwt: "x",
      intent: "join",
      username: "a",
      skin: null,
    };
    expect(PartyClientFrameSchema.safeParse(hello).success).toBe(true);
    expect(
      PartyClientFrameSchema.safeParse({ ...hello, land: "hawaii" }).success,
    ).toBe(true);
    expect(
      PartyClientFrameSchema.safeParse({ ...hello, land: null }).success,
    ).toBe(true);
    const profile = PartyClientFrameSchema.safeParse({
      type: "profile",
      land: "australia",
    });
    expect(profile.success && profile.data.type === "profile").toBe(true);
    const member = {
      publicId: "abcDEF123",
      username: "a",
      skin: null,
      ready: false,
      online: true,
      leader: true,
    };
    expect(PartyMemberSchema.parse(member).land ?? null).toBeNull();
    expect(PartyMemberSchema.parse({ ...member, land: "iceland" }).land).toBe(
      "iceland",
    );
  });

  it("the locker and the Inventory share one storage key and event", () => {
    expect(LAND_KEY).toBe("settings.inventoryTerritory");
    expect(LAND_CHANGED_EVENT).toBe("party-land-changed");
  });
});

describe("Loadout.extraUnlockedFor (API ownership, no sandbox)", () => {
  const kinds = ["flag", "crown", "effect"] as const;

  it("free items are unlocked for everyone, signed out too", () => {
    for (const kind of kinds) {
      for (const e of extrasOfKind(kind).filter(
        (x) => x.source.type === "free",
      )) {
        expect(extraUnlockedFor(e, false, false)).toBe(true);
        expect(extraUnlockedFor(e, userMe([]), false)).toBe(true);
        expect(extraUnlockedFor(e, userMe(undefined), false)).toBe(true);
      }
    }
  });

  it("a paid item needs its flare", () => {
    for (const kind of kinds) {
      const e = firstOf(kind, (x) => x.source.type !== "free");
      expect(extraUnlockedFor(e, false, false)).toBe(false);
      expect(extraUnlockedFor(e, userMe([]), false)).toBe(false);
      expect(extraUnlockedFor(e, userMe(undefined), false)).toBe(false);
      expect(extraUnlockedFor(e, userMe(["skin:*"]), false)).toBe(false);
      expect(extraUnlockedFor(e, userMe([extraFlare(e)]), false)).toBe(true);
    }
  });

  it("one item's flare does not unlock another", () => {
    const paid = extrasOfKind("effect").filter((x) => x.source.type !== "free");
    expect(paid.length).toBeGreaterThan(1);
    const [a, b] = paid;
    expect(extraUnlockedFor(b, userMe([extraFlare(a)]), false)).toBe(false);
  });

  it("every item has a how-to-get line", () => {
    for (const kind of kinds) {
      for (const e of extrasOfKind(kind)) {
        expect(extraSourceLine(e).length).toBeGreaterThan(0);
      }
    }
  });
});
