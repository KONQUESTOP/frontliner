// Party team pins (party spec §3 step 8): assignPartyTeams keeps every party
// on one team, and the engine's own assignTeams honours the pins exactly.

import {
  Duos,
  HumansVsNations,
  PlayerInfo,
  PlayerType,
  Quads,
  Trios,
} from "@openfront/engine-api/game/GameTypes";
import type { TeamCountConfig } from "@openfront/engine-api/Schemas";
import {
  assignTeams,
  resolveTeamsList,
} from "@openfront/engine-lib/game/TeamAssignment";
import { assignPartyTeams, type PartySeatInput } from "src/server/PartyTeams";
import { describe, expect, it } from "vitest";

function seats(
  n: number,
  clans: Record<number, string> = {},
): PartySeatInput[] {
  return Array.from({ length: n }, (_, i) => ({
    clientID: `client${String(i).padStart(2, "0")}`,
    publicId: `pub${String(i).padStart(3, "0")}`,
    clanTag: clans[i] ?? null,
  }));
}

const pub = (i: number) => `pub${String(i).padStart(3, "0")}`;
const cid = (i: number) => `client${String(i).padStart(2, "0")}`;

function teamOf(pins: Map<string, number>, ...is: number[]): Set<number> {
  return new Set(is.map((i) => pins.get(cid(i))));
}

// The engine side: humans pinned by teamIndex, plus nations, through the
// real assignTeams with the game's team list.
function engineTeams(
  players: PartySeatInput[],
  pins: Map<string, number>,
  playerTeams: TeamCountConfig,
  nationCount: number,
) {
  const humans = players.map(
    (p) =>
      new PlayerInfo(
        p.clientID,
        PlayerType.Human,
        p.clientID,
        p.clientID,
        false,
        p.clanTag,
        [],
        pins.get(p.clientID) ?? null,
      ),
  );
  const nations = Array.from(
    { length: nationCount },
    (_, i) =>
      new PlayerInfo(`nation${i}`, PlayerType.Nation, null, `nation${i}`),
  );
  const all = [...humans, ...nations];
  const teams = resolveTeamsList(playerTeams, all.length);
  const result = assignTeams(
    all,
    teams,
    playerTeams === Duos || playerTeams === Trios || playerTeams === Quads,
  );
  return { humans, teams, result };
}

describe("assignPartyTeams", () => {
  const cases: [string, TeamCountConfig, number, number[], number][] = [
    ["Duos", Duos, 8, [2, 5], 0],
    ["Trios", Trios, 9, [1, 4, 7], 3],
    ["Quads", Quads, 12, [0, 3, 6, 11], 0],
    ["numeric 3 teams", 3, 9, [2, 4, 8], 2],
    ["numeric 2 teams", 2, 10, [0, 9, 5, 6], 4],
  ];
  for (const [name, config, n, party, nations] of cases) {
    it(`keeps a ${name} party on one team and pins everyone`, () => {
      const players = seats(n);
      const pins = assignPartyTeams(players, [party.map(pub)], config, nations);
      expect(pins.size).toBe(n);
      expect(teamOf(pins, ...party).size).toBe(1);
      const teams = resolveTeamsList(config, n + nations);
      for (const t of pins.values()) {
        expect(t).toBeGreaterThanOrEqual(0);
        expect(t).toBeLessThan(teams.length);
      }
    });
  }

  it("keeps an overfull party together (party of 3, 4 numeric teams, 6 players)", () => {
    const players = seats(6);
    const pins = assignPartyTeams(players, [[pub(0), pub(1), pub(2)]], 4, 0);
    expect(pins.size).toBe(6);
    expect(teamOf(pins, 0, 1, 2).size).toBe(1);
  });

  it("keeps two parties each whole", () => {
    const players = seats(8);
    const pins = assignPartyTeams(
      players,
      [
        [pub(0), pub(1)],
        [pub(5), pub(7)],
      ],
      Duos,
      0,
    );
    expect(teamOf(pins, 0, 1).size).toBe(1);
    expect(teamOf(pins, 5, 7).size).toBe(1);
    expect(pins.get(cid(0))).not.toBe(pins.get(cid(5)));
  });

  it("keeps clans together when they fit", () => {
    const players = seats(9, { 3: "ABC", 6: "ABC", 8: "ABC" });
    const pins = assignPartyTeams(players, [[pub(0), pub(1)]], Trios, 0);
    expect(teamOf(pins, 3, 6, 8).size).toBe(1);
    expect(teamOf(pins, 0, 1).size).toBe(1);
  });

  it("ignores parties with fewer than 2 members present, and a second party listing", () => {
    const players = seats(4);
    const pins = assignPartyTeams(
      players,
      [
        [pub(0), "absent1"],
        [pub(1), pub(2)],
        [pub(2), pub(3)],
      ],
      Duos,
      0,
    );
    expect(pins.size).toBe(4);
    expect(teamOf(pins, 1, 2).size).toBe(1);
  });

  it("is deterministic", () => {
    const players = seats(11, { 4: "X", 9: "X" });
    const parties = [[pub(1), pub(6), pub(10)]];
    const a = assignPartyTeams(players, parties, 3, 3);
    const b = assignPartyTeams(players, parties, 3, 3);
    expect([...a.entries()]).toEqual([...b.entries()]);
  });

  it("throws on HumansVsNations", () => {
    expect(() =>
      assignPartyTeams(seats(2), [[pub(0), pub(1)]], HumansVsNations, 0),
    ).toThrow();
  });
});

describe("assignPartyTeams vs the engine's assignTeams", () => {
  const cases: {
    config: TeamCountConfig;
    n: number;
    parties: string[][];
    nations: number;
    clans?: Record<number, string>;
  }[] = [
    { config: Duos, n: 7, parties: [[pub(1), pub(4)]], nations: 3 },
    {
      config: Trios,
      n: 10,
      parties: [[pub(0), pub(9), pub(5)]],
      nations: 2,
      clans: { 2: "CL", 7: "CL" },
    },
    {
      config: Quads,
      n: 13,
      parties: [
        [pub(12), pub(3), pub(6), pub(7)],
        [pub(1), pub(2)],
      ],
      nations: 5,
    },
    {
      config: 2,
      n: 9,
      parties: [[pub(8), pub(0), pub(4), pub(5)]],
      nations: 4,
      clans: { 1: "Z", 3: "Z" },
    },
    { config: 4, n: 6, parties: [[pub(0), pub(1), pub(2)]], nations: 0 },
    {
      config: 5,
      n: 23,
      parties: [
        [pub(10), pub(20)],
        [pub(3), pub(4), pub(7)],
      ],
      nations: 6,
    },
  ];
  for (const { config, n, parties: partyIds, nations, clans } of cases) {
    it(`${String(config)}: ${n} humans + ${nations} nations`, () => {
      const players = seats(n, clans);
      const pins = assignPartyTeams(players, partyIds, config, nations);
      const { humans, teams, result } = engineTeams(
        players,
        pins,
        config,
        nations,
      );
      // Every human is on exactly the team their pin names.
      humans.forEach((h) => {
        expect(result.get(h)).toBe(teams[pins.get(h.clientID!)!]);
      });
      // And so every party shares one Team.
      for (const party of partyIds) {
        const ts = new Set(
          humans
            .filter((_, i) => party.includes(players[i].publicId!))
            .map((h) => result.get(h)),
        );
        expect(ts.size).toBe(1);
        expect(ts.has("kicked")).toBe(false);
      }
    });
  }
});
