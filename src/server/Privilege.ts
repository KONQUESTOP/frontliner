import countries from "resources/countries.json";

import { GameEnv } from "@openfront/shared/configuration/Env";
import {
  Cosmetics,
  effectTypeForSlot,
  findEffectForSlot,
  cardTrackerNamedByStat,
  ownsPlayerCard,
} from "@openfront/shared/CosmeticSchemas";
import {
  catalogExtra,
  isFreeExtra,
} from "@openfront/shared/FrontlinerCosmetics";
import { decodePatternData } from "@openfront/shared/PatternDecoder";
import {
  MAX_CARD_TRACKERS,
  PlayerCard,
  PlayerCardRefs,
} from "@openfront/shared/PlayerCardSchemas";
import { isTestSkin, testSkinUrl } from "@openfront/shared/TestSkins";
import {
  PlayerColor,
  PlayerCosmeticRefs,
  PlayerCosmetics,
  PlayerCrown,
  PlayerEffect,
  PlayerPattern,
  PlayerSkin,
} from "@openfront/shared/WireSchemas";
import { ServerEnv } from "./ServerEnv";

/**
 * The Node dev server only (GameEnv.Dev): a battle-pass test skin
 * (packages/shared/TestSkins.ts) is accepted for everyone and resolved to its
 * static texture, with or without the cosmetics catalogue, because the dev
 * client's battle-pass sandbox keeps ownership in memory where no server can
 * check it. Undefined for any other name, always outside dev, and always when
 * `enabled` is false (the edge passes false: it has D1 and checks flares).
 */
function devTestSkin(name: string, enabled = true): PlayerSkin | undefined {
  if (!enabled || ServerEnv.env() !== GameEnv.Dev || !isTestSkin(name))
    return undefined;
  return { name, url: testSkinUrl(name) };
}

/**
 * Dev builds only: Frontliner's prototype flags and crowns
 * (FrontlinerCosmetics.ts) need no catalogue, like the test skins.
 */
function devExtraUrl(kind: "flag" | "crown", id: string): string | undefined {
  if (ServerEnv.env() !== GameEnv.Dev) return undefined;
  return catalogExtra(kind, id)?.url;
}

const countryCodes = countries.filter((c) => !c.restricted).map((c) => c.code);

export type ClanTagResolution = {
  tag: string | null;
  dropped: boolean;
};

/**
 * The clan-tag ownership rule:
 *   - member of the clan             -> keep the tag
 *   - not a member, tag not reserved -> fictional tag, keep it
 *   - otherwise                      -> drop it (impersonation)
 * `reservedTags` is every registered tag (uppercase).
 */
function decideClanTag(
  censoredTag: string | null,
  ownedClanTags: string[],
  reservedTags: Set<string>,
): ClanTagResolution {
  if (censoredTag === null) return { tag: null, dropped: false };
  const tag = censoredTag.toUpperCase();
  const isMember = ownedClanTags.some((t) => t.toUpperCase() === tag);
  if (isMember || !reservedTags.has(tag)) {
    return { tag: censoredTag, dropped: false };
  }
  return { tag: null, dropped: true };
}

type CosmeticResult =
  | { type: "allowed"; cosmetics: PlayerCosmetics }
  | { type: "forbidden"; reason: string };

export interface PrivilegeChecker {
  isAllowed(flares: string[], refs: PlayerCosmeticRefs): CosmeticResult;
  /**
   * The player's card as other players get it, or undefined when they don't
   * own the card. Each equipped item must be owned and still in the catalogue;
   * one that isn't is dropped on its own, never the whole card.
   */
  resolveCard(
    flares: string[],
    refs: PlayerCardRefs | null | undefined,
    publicId: string | undefined,
  ): PlayerCard | undefined;
  /**
   * Decide whether a player may wear the given clan tag. Members keep their
   * tag; impersonated or unverifiable tags are dropped. `ownedClanTags` are
   * the tags the player belongs to.
   */
  resolveClanTag(
    clanTag: string | null,
    ownedClanTags: string[],
  ): ClanTagResolution;
}

export class PrivilegeCheckerImpl implements PrivilegeChecker {
  constructor(
    private cosmetics: Cosmetics,
    private b64urlDecode: (base64: string) => Uint8Array,
    // Every registered clan tag (uppercase). Polled by PrivilegeRefresher so
    // ownership is resolved in memory — no per-join existence probe.
    private reservedClanTags: Set<string> = new Set(),
    // The dev-only test-skin pass (devTestSkin). Hosts that know ownership
    // (the edge, from D1's owned_skins) turn it off so a client can never
    // wear a skin it doesn't own, whatever GAME_ENV says.
    private readonly devTestSkins: boolean = true,
  ) {}

  resolveClanTag(
    censoredTag: string | null,
    ownedClanTags: string[],
  ): ClanTagResolution {
    return decideClanTag(censoredTag, ownedClanTags, this.reservedClanTags);
  }

  isAllowed(flares: string[], refs: PlayerCosmeticRefs): CosmeticResult {
    const cosmetics: PlayerCosmetics = {};
    if (refs.patternName) {
      try {
        cosmetics.pattern = this.isPatternAllowed(
          flares,
          refs.patternName,
          refs.patternColorPaletteName ?? null,
        );
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return { type: "forbidden", reason: "invalid pattern: " + message };
      }
    }
    if (refs.color) {
      try {
        cosmetics.color = this.isColorAllowed(flares, refs.color);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return { type: "forbidden", reason: "invalid color: " + message };
      }
    }
    if (refs.flag) {
      try {
        cosmetics.flag = this.isFlagAllowed(flares, refs.flag);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return { type: "forbidden", reason: "invalid flag: " + message };
      }
    }
    if (refs.skinName) {
      try {
        cosmetics.skin = this.isSkinAllowed(flares, refs.skinName);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return { type: "forbidden", reason: "invalid skin: " + message };
      }
    }
    if (refs.crownName) {
      try {
        cosmetics.crown = this.isCrownAllowed(flares, refs.crownName);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return { type: "forbidden", reason: "invalid crown: " + message };
      }
    }
    if (refs.effects) {
      for (const [slot, name] of Object.entries(refs.effects)) {
        try {
          cosmetics.effects ??= {};
          cosmetics.effects[slot] = this.isEffectAllowed(flares, slot, name);
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          return { type: "forbidden", reason: "invalid effect: " + message };
        }
      }
    }
    return { type: "allowed", cosmetics };
  }

  resolveCard(
    flares: string[],
    refs: PlayerCardRefs | null | undefined,
    publicId: string | undefined,
  ): PlayerCard | undefined {
    if (!ownsPlayerCard(flares)) return undefined;
    const card: PlayerCard = { trackers: [] };
    const owned = (flare: string) => flares.includes(flare);
    const background = refs?.background;
    if (
      background !== undefined &&
      this.cosmetics.cardBackgrounds?.[background] !== undefined &&
      owned(`cardBackground:${background}`)
    ) {
      card.background = background;
    }
    const title = refs?.title;
    if (
      title !== undefined &&
      this.cosmetics.cardTitles?.[title] !== undefined &&
      owned(`cardTitle:${title}`)
    ) {
      card.title = title;
    }
    const taunt = refs?.taunt;
    if (
      taunt !== undefined &&
      this.cosmetics.taunts?.[taunt] !== undefined &&
      owned(`taunt:${taunt}`)
    ) {
      card.taunt = taunt;
    }
    // Like every other slot: owned AND still in the catalogue, under the one
    // tracker rule (named by its stat, so the flare cardTracker:<name> is
    // cardTracker:<stat>).
    const inCatalogue = (stat: string) => {
      const entry = this.cosmetics.cardTrackers?.[stat];
      return entry !== undefined && cardTrackerNamedByStat(entry);
    };
    card.trackers = (refs?.trackers ?? [])
      .filter((t) => inCatalogue(t.stat) && owned(`cardTracker:${t.stat}`))
      .slice(0, MAX_CARD_TRACKERS);
    if (publicId !== undefined) card.publicId = publicId;
    return card;
  }

  // slot = effectType (trails) or nukeType (nuke explosions); see effectTypeForSlot.
  isEffectAllowed(flares: string[], slot: string, name: string): PlayerEffect {
    const found = findEffectForSlot(this.cosmetics, slot, name);
    if (!found) {
      throw new Error(`Effect ${name} not found for slot ${slot}`);
    }
    if (
      flares.includes("effect:*") ||
      flares.includes(`effect:${found.name}`) ||
      isFreeExtra("effect", found.name)
    ) {
      return {
        name: found.name,
        effectType: found.effectType,
      };
    }
    throw new Error(`No flares for effect ${name}`);
  }

  isSkinAllowed(flares: string[], name: string): PlayerSkin {
    const testSkin = devTestSkin(name, this.devTestSkins);
    if (testSkin) return testSkin;
    const found = this.cosmetics.skins?.[name];
    if (!found) throw new Error(`Skin ${name} not found`);
    if (flares.includes("skin:*") || flares.includes(`skin:${found.name}`)) {
      return { name: found.name, url: found.url };
    }
    throw new Error(`No flares for skin ${name}`);
  }

  isCrownAllowed(flares: string[], name: string): PlayerCrown {
    const found = this.cosmetics.crowns?.[name];
    if (!found) throw new Error(`Crown ${name} not found`);
    if (
      flares.includes("crown:*") ||
      flares.includes(`crown:${found.name}`) ||
      isFreeExtra("crown", found.name)
    ) {
      return { name: found.name, url: found.url };
    }
    throw new Error(`No flares for crown ${name}`);
  }

  isPatternAllowed(
    flares: readonly string[],
    name: string,
    colorPaletteName: string | null,
  ): PlayerPattern {
    // Look for the pattern in the cosmetics.json config
    const found = this.cosmetics.patterns[name];
    if (!found) throw new Error(`Pattern ${name} not found`);

    try {
      decodePatternData(found.pattern, this.b64urlDecode);
    } catch (e) {
      // can be enabled once we can use {cause: error} in Error constructor starting with ES2022
      // eslint-disable-next-line preserve-caught-error
      throw new Error(`Invalid pattern ${name}`);
    }

    const colorPalette = this.cosmetics.colorPalettes?.[colorPaletteName ?? ""];

    if (flares.includes("pattern:*")) {
      return {
        name: found.name,
        patternData: found.pattern,
        colorPalette,
      } satisfies PlayerPattern;
    }

    const flareName =
      `pattern:${found.name}` +
      (colorPaletteName ? `:${colorPaletteName}` : "");

    if (flares.includes(flareName)) {
      // Player has a flare for this pattern
      return {
        name: found.name,
        patternData: found.pattern,
        colorPalette,
      } satisfies PlayerPattern;
    } else {
      throw new Error(`No flares for pattern ${name}`);
    }
  }

  isFlagAllowed(flares: string[], flagRef: string): string {
    if (flagRef.startsWith("flag:")) {
      const key = flagRef.slice("flag:".length);
      const found = this.cosmetics.flags[key];
      if (!found) throw new Error(`Flag ${key} not found`);

      if (
        flares.includes("flag:*") ||
        flares.includes(`flag:${found.name}`) ||
        isFreeExtra("flag", found.name)
      ) {
        return found.url;
      }

      throw new Error(`No flares for flag ${key}`);
    } else if (flagRef.startsWith("country:")) {
      const code = flagRef.slice("country:".length);
      if (!countryCodes.includes(code)) {
        throw new Error(`invalid country code`);
      }
      return `/flags/${code}.svg`;
    } else {
      throw new Error(`invalid flag prefix`);
    }
  }

  isColorAllowed(flares: string[], color: string): PlayerColor {
    const allowedColors = flares
      .filter((flare) => flare.startsWith("color:"))
      .map((flare) => flare.split(":")[1]);
    if (!allowedColors.includes(color)) {
      throw new Error(`Color ${color} not allowed`);
    }
    return { color };
  }
}

export class FailOpenPrivilegeChecker implements PrivilegeChecker {
  // Without the catalogue no equipped item can be checked, so an owner's card
  // shows bare (name, flag and badge) rather than unverified items.
  resolveCard(
    flares: string[],
    _refs: PlayerCardRefs | null | undefined,
    publicId: string | undefined,
  ): PlayerCard | undefined {
    if (!ownsPlayerCard(flares)) return undefined;
    return publicId === undefined
      ? { trackers: [] }
      : { trackers: [], publicId };
  }

  isAllowed(flares: string[], refs: PlayerCosmeticRefs): CosmeticResult {
    // Catalog cosmetics can't be resolved without the cosmetics data.
    const cosmetics: PlayerCosmetics = {};
    // Dev only: the battle-pass test skins need no catalogue.
    const testSkin = refs.skinName ? devTestSkin(refs.skinName) : undefined;
    if (testSkin) cosmetics.skin = testSkin;
    // Dev only: the prototype flags and crowns too.
    const flagUrl = refs.flag?.startsWith("flag:")
      ? devExtraUrl("flag", refs.flag.slice("flag:".length))
      : undefined;
    if (flagUrl) cosmetics.flag = flagUrl;
    const crownUrl = refs.crownName
      ? devExtraUrl("crown", refs.crownName)
      : undefined;
    if (crownUrl && refs.crownName)
      cosmetics.crown = { name: refs.crownName, url: crownUrl };
    // And the prototype bomb effects (one name fills every bomb slot).
    if (refs.effects && ServerEnv.env() === GameEnv.Dev) {
      for (const [slot, name] of Object.entries(refs.effects)) {
        if (effectTypeForSlot(slot) !== "nukeExplosion") continue;
        if (catalogExtra("effect", name) === undefined) continue;
        cosmetics.effects ??= {};
        cosmetics.effects[slot] = { name, effectType: "nukeExplosion" };
      }
    }
    return { type: "allowed", cosmetics };
  }

  // No reserved-tag list while cosmetics infra is unavailable (e.g. during
  // development), so ownership can't be verified. Fail open and keep the tag
  // rather than blocking everyone whenever the API service is down.
  resolveClanTag(
    censoredTag: string | null,
    ownedClanTags: string[],
  ): ClanTagResolution {
    return { tag: censoredTag, dropped: false };
  }
}
