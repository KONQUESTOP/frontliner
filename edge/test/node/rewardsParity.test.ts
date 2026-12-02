// WP1 acceptance: the server reward tables match the client sandboxes they
// were ported from at levels 1..100, the catalog matches the client's skin
// lists, the crate odds hold over 10^6 seeded rolls, and the seed file is
// current. Runs in plain Node (the client modules import lit).

import {
  catalogSkin,
  cratePoolSkins,
  EPIC_SKIN_ID,
  FRONTLINER_SKINS,
  LEGENDARY_SKIN_ID,
} from "@openfront/shared/FrontlinerCatalog";
import {
  BONUS_PPM,
  BP_MAX_LEVEL,
  BP_XP_PER_LEVEL,
  CRATE_BONUS,
  CRATE_ODDS,
  drawCrateRandoms,
  gameBattlePassXp,
  gameRankedXp,
  levelForXp,
  NOTHING_PPM,
  passReward,
  RANKED_COMMON_SKINS,
  RANKED_MAX_LEVEL,
  RANKED_XP_PER_LEVEL,
  rankedLevelForXp,
  rankedReward,
  ROLL_RANGE,
  rollCrateOutcome,
  uniformInt,
  xpIntoLevel,
  type RandomWords,
} from "@openfront/shared/FrontlinerRewards";
import { TEST_SKIN_RARITIES } from "@openfront/shared/TestSkins";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { renderSeed } from "../../../scripts/frontliner/genSeed";
import {
  skinById,
  skinPool,
  TEST_SKINS,
} from "../../../src/client/battlepass/Skins";
import {
  BattlePassTestState,
  MAX_LEVEL as CLIENT_BP_MAX,
  passReward as clientPassReward,
  rollCrateOutcome as clientRoll,
  XP_PER_LEVEL as CLIENT_BP_XP,
} from "../../../src/client/battlepass/TestState";
import {
  RANKED_COMMON_SKINS as CLIENT_RANKED_SKINS,
  RANKED_EPIC_SKIN as CLIENT_RANKED_EPIC,
  RANKED_MAX_LEVEL as CLIENT_RANKED_MAX,
  RANKED_XP_PER_LEVEL as CLIENT_RANKED_XP,
  rankedReward as clientRankedReward,
  RankedTrackProgress,
} from "../../../src/client/ranked/RankedProgress";

const here = dirname(fileURLToPath(import.meta.url));

/** xorshift128: a seeded stream of 32-bit words. */
function seededWords(seed: number): RandomWords {
  let x = seed | 0 || 1;
  let y = 362436069;
  let z = 521288629;
  let w = 88675123;
  return (buf) => {
    for (let i = 0; i < buf.length; i++) {
      const t = x ^ (x << 11);
      x = y;
      y = z;
      z = w;
      w = (w ^ (w >>> 19) ^ (t ^ (t >>> 8))) >>> 0;
      buf[i] = w;
    }
  };
}

describe("reward tables match the client", () => {
  it("battle pass, both tracks, levels 1..50", () => {
    expect(BP_MAX_LEVEL).toBe(CLIENT_BP_MAX);
    expect(BP_MAX_LEVEL).toBe(50);
    expect(BP_XP_PER_LEVEL).toBe(CLIENT_BP_XP);
    for (let level = 1; level <= BP_MAX_LEVEL; level++) {
      for (const track of ["free", "premium"] as const) {
        expect(passReward(track, level), `${track} ${level}`).toEqual(
          clientPassReward(track, level),
        );
      }
    }
  });

  it("ranked, levels 1..100", () => {
    expect(RANKED_MAX_LEVEL).toBe(CLIENT_RANKED_MAX);
    expect(RANKED_XP_PER_LEVEL).toBe(CLIENT_RANKED_XP);
    expect([...RANKED_COMMON_SKINS]).toEqual([...CLIENT_RANKED_SKINS]);
    for (let level = 1; level <= 100; level++) {
      expect(rankedReward(level), `level ${level}`).toEqual(
        clientRankedReward(level),
      );
    }
    for (const s of RANKED_COMMON_SKINS)
      expect(catalogSkin(s)?.rarity).toBe("common");
  });

  it("levels follow total XP exactly as the client's addXp does", () => {
    const xps = [
      0, 1, 999, 1000, 1001, 5_500, 48_999, 49_000, 60_000, 99_000, 250_000,
    ];
    for (const xp of xps) {
      const bp = new BattlePassTestState();
      bp.addXp(xp);
      expect(levelForXp(xp, BP_XP_PER_LEVEL, BP_MAX_LEVEL), `bp ${xp}`).toBe(
        bp.level,
      );
      expect(
        xpIntoLevel(xp, BP_XP_PER_LEVEL, BP_MAX_LEVEL),
        `bp xp ${xp}`,
      ).toBe(bp.xp);
      const rk = new RankedTrackProgress();
      rk.addXp(xp);
      expect(rankedLevelForXp(xp), `ranked ${xp}`).toBe(rk.level);
    }
  });

  it("game XP rules (§6.1)", () => {
    expect(
      gameBattlePassXp({ won: false, durationS: 0, privateLobby: false }),
    ).toBe(300);
    expect(
      gameBattlePassXp({ won: true, durationS: 59, privateLobby: false }),
    ).toBe(500);
    expect(
      gameBattlePassXp({ won: true, durationS: 3600, privateLobby: false }),
    ).toBe(500);
    expect(
      gameBattlePassXp({ won: true, durationS: 3600, privateLobby: true }),
    ).toBe(250);
    expect(
      gameBattlePassXp({ won: false, durationS: 3600, privateLobby: true }),
    ).toBe(150);
    expect(
      gameBattlePassXp({ won: false, durationS: 3600, privateLobby: false }),
    ).toBe(300);
    expect(gameRankedXp({ won: true, durationS: 299 })).toBe(300);
    expect(gameRankedXp({ won: false, durationS: 300 })).toBe(150);
  });
});

describe("catalog matches the client", () => {
  it("has the same skins and rarities as TestSkins.ts and Skins.ts", () => {
    const ids = FRONTLINER_SKINS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(Object.keys(TEST_SKIN_RARITIES).sort());
    expect([...ids].sort()).toEqual(TEST_SKINS.map((s) => s.id).sort());
    for (const s of FRONTLINER_SKINS) {
      expect(s.rarity, s.id).toBe(
        TEST_SKIN_RARITIES[s.id as keyof typeof TEST_SKIN_RARITIES],
      );
      const client = TEST_SKINS.find((t) => t.id === s.id)!;
      expect(s.rankedOnly, s.id).toBe(client.rankedOnly === true);
      expect(s.url).toBe(`/images/skins/test/${s.id}.png`);
    }
  });

  it("crate pools are the client's pools (own rarity, no ranked-only)", () => {
    for (const kind of ["common", "rare"] as const) {
      expect(cratePoolSkins(kind).map((s) => s.id)).toEqual(
        skinPool(kind).map((s) => s.id),
      );
      for (const s of cratePoolSkins(kind)) {
        expect(s.rankedOnly).toBe(false);
        expect(s.rarity).toBe(kind);
      }
    }
    expect(catalogSkin(LEGENDARY_SKIN_ID)?.rarity).toBe("legendary");
    expect(catalogSkin(EPIC_SKIN_ID)?.rarity).toBe("epic");
  });

  it("the tier swap: Molten Core is the legendary, Sovereign Aurum the epic", () => {
    expect(LEGENDARY_SKIN_ID).toBe("inferno_vanguard");
    expect(EPIC_SKIN_ID).toBe("sovereign_aurum");
    expect(skinById(LEGENDARY_SKIN_ID)?.rarity).toBe("legendary");
    expect(skinById(EPIC_SKIN_ID)?.rarity).toBe("epic");
    expect(CLIENT_RANKED_EPIC).toBe(EPIC_SKIN_ID);
    expect(CRATE_BONUS).toEqual({
      common: { skinId: EPIC_SKIN_ID, rarity: "epic" },
      rare: { skinId: LEGENDARY_SKIN_ID, rarity: "legendary" },
    });
    expect(CRATE_ODDS).toEqual({ nothing: 0.5, bonus: 0.01, sameRarity: 0.49 });
  });

  it("server and client agree on the outcome class at every threshold", () => {
    const points = [
      0,
      1,
      NOTHING_PPM - 1,
      NOTHING_PPM,
      NOTHING_PPM + BONUS_PPM - 1,
    ];
    points.push(NOTHING_PPM + BONUS_PPM, ROLL_RANGE - 1, 123_456, 777_777);
    for (const kind of ["common", "rare"] as const) {
      for (const ppm of points) {
        const server = rollCrateOutcome(kind, ppm, 0);
        let first = true;
        const client = clientRoll(kind, () => {
          if (first) {
            first = false;
            return ppm / ROLL_RANGE;
          }
          return 0;
        });
        expect(server.kind, `${kind} ${ppm}`).toBe(client.kind);
        if (server.kind === "skin" && client.kind === "skin") {
          expect(server.skinId, `${kind} ${ppm}`).toBe(client.skinId);
        }
      }
    }
  });
});

describe("crate odds over 10^6 seeded rolls", () => {
  for (const kind of ["common", "rare"] as const) {
    const bonusRarity = kind === "common" ? "epic" : "legendary";
    const never = kind === "common" ? "legendary" : "epic";
    it(`${kind} crate: 50% nothing / 49% ${kind} / 1% ${bonusRarity}, never ${never}`, () => {
      const words = seededWords(kind === "common" ? 0x5eed : 0xc0ffee);
      const N = 1_000_000;
      let nothing = 0;
      let bonus = 0;
      let same = 0;
      let forbidden = 0;
      const perSkin = new Map<string, number>();
      for (let i = 0; i < N; i++) {
        const { rollPpm, pickInt } = drawCrateRandoms(kind, words);
        const out = rollCrateOutcome(kind, rollPpm, pickInt);
        if (out.kind === "skin" && out.rarity === never) forbidden++;
        if (out.kind === "nothing") nothing++;
        else if (out.rarity === bonusRarity) {
          bonus++;
          expect(out.skinId).toBe(CRATE_BONUS[kind].skinId);
        } else {
          same++;
          expect(out.rarity).toBe(kind);
          perSkin.set(out.skinId, (perSkin.get(out.skinId) ?? 0) + 1);
        }
      }
      expect(forbidden).toBe(0);
      expect(Math.abs(nothing / N - 0.5)).toBeLessThanOrEqual(0.002);
      expect(Math.abs(bonus / N - 0.01)).toBeLessThanOrEqual(0.0005);
      expect(Math.abs(same / N - 0.49)).toBeLessThanOrEqual(0.002);
      // Every pool skin is picked evenly (within 3% of its share).
      const pool = cratePoolSkins(kind);
      expect(perSkin.size).toBe(pool.length);
      for (const s of pool) {
        expect(
          Math.abs(perSkin.get(s.id)! / same - 1 / pool.length),
        ).toBeLessThan(0.03 / pool.length);
      }
      // 10^6 rolls: well under a second alone, but give a loaded CI room.
    }, 30_000);
  }

  it("uniformInt rejects the biased tail", () => {
    // n = 3: the largest multiple of 3 below 2^32 is 2^32 - 1, so 0xFFFFFFFF is redrawn.
    const seq = [0xffffffff, 7];
    let i = 0;
    expect(uniformInt(3, (b) => (b[0] = seq[i++]))).toBe(1);
    expect(i).toBe(2);
    expect(() => rollCrateOutcome("common", ROLL_RANGE, 0)).toThrow(RangeError);
    expect(() => rollCrateOutcome("common", -1, 0)).toThrow(RangeError);
  });
});

describe("seed", () => {
  it("edge/seed/0001_catalog.sql is generated from the current catalog", () => {
    const file = readFileSync(
      join(here, "../../seed/0001_catalog.sql"),
      "utf8",
    );
    expect(file).toBe(renderSeed());
  });
});
