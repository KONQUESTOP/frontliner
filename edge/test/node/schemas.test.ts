// WP1: the shared schema additions parse what the edge will send.

import { UserMeResponseSchema } from "@openfront/shared/ApiSchemas";
import {
  CrateOpenRequestSchema,
  CrateOutcomeSchema,
  FrontlinerUserMeSchema,
} from "@openfront/shared/FrontlinerApiSchemas";
import { describe, expect, it } from "vitest";

const baseUserMe = {
  user: {
    discord: {
      id: "1",
      avatar: null,
      username: "a",
      global_name: "A",
      discriminator: "0",
    },
  },
  player: {
    publicId: "abcdEFGH12",
    adfree: true,
    canCreatePublicLobbies: false,
    achievements: { singleplayerMap: [] },
    friends: [],
    subscription: null,
    flares: ["skin:field_olive"],
    currency: { soft: "150", hard: "0" },
  },
};

const frontliner = {
  season: 1,
  bp: { level: 1, xp: 0, premium: false },
  tickets: { common: 1, rare: 0 },
  ranked: { level: 3, xp: 250 },
};

describe("UserMeResponse.player.frontliner", () => {
  it("parses with and without the block", () => {
    const without = UserMeResponseSchema.safeParse(baseUserMe);
    expect(without.success, JSON.stringify(without.error?.issues)).toBe(true);
    expect(without.data?.player.frontliner).toBeUndefined();
    const withBlock = UserMeResponseSchema.parse({
      ...baseUserMe,
      player: { ...baseUserMe.player, frontliner },
    });
    expect(withBlock.player.frontliner).toEqual(frontliner);
    expect(withBlock.player.currency).toEqual({ soft: 150, hard: 0 });
  });

  it("a malformed block reads as absent instead of failing the parse", () => {
    const r = UserMeResponseSchema.parse({
      ...baseUserMe,
      player: { ...baseUserMe.player, frontliner: { season: "x" } },
    });
    expect(r.player.frontliner).toBeUndefined();
    expect(
      FrontlinerUserMeSchema.safeParse({ ...frontliner, bp: { level: 0 } })
        .success,
    ).toBe(false);
  });
});

describe("crate schemas", () => {
  it("require a uuid requestId and a known kind", () => {
    expect(
      CrateOpenRequestSchema.safeParse({
        kind: "rare",
        requestId: crypto.randomUUID(),
      }).success,
    ).toBe(true);
    expect(
      CrateOpenRequestSchema.safeParse({ kind: "rare", requestId: "nope" })
        .success,
    ).toBe(false);
    expect(
      CrateOpenRequestSchema.safeParse({
        kind: "epic",
        requestId: crypto.randomUUID(),
      }).success,
    ).toBe(false);
    expect(
      CrateOutcomeSchema.parse({
        kind: "skin",
        skinId: "plasma_rift",
        rarity: "rare",
        duplicate: true,
        refundCaps: 100,
      }),
    ).toMatchObject({ duplicate: true });
  });
});
