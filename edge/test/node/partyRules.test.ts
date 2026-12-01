// Package A: the shared party contract (schemas, RPC reason mapping, gating).

import {
  Duos,
  GameMode,
  HumansVsNations,
  Quads,
  RankedType,
  Trios,
} from "@openfront/engine-api/game/GameTypes";
import {
  registerReasonToError,
  type RegisterPartyReason,
} from "@openfront/shared/party/PartyContract";
import {
  lobbyTeamSize,
  partyLobbyBlock,
  rankedBlock,
  type RankedMode,
} from "@openfront/shared/party/PartyRules";
import {
  InboxClientFrameSchema,
  InboxServerFrameSchema,
  newPartyId,
  PARTY_MAX_SIZE,
  PartyClientFrameSchema,
  PartyErrorCodeSchema,
  PartyIdSchema,
  PartyServerFrameSchema,
  PublicIdSchema,
} from "@openfront/shared/party/PartySchemas";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const en = JSON.parse(
  readFileSync(join(here, "../../../resources/lang/en.json"), "utf8"),
) as { party: Record<string, string> };

const team = (playerTeams: unknown, maxPlayers?: number) => ({
  gameMode: GameMode.Team,
  playerTeams: playerTeams as never,
  maxPlayers,
});

describe("lobbyTeamSize", () => {
  it("handles presets, HvN, numeric, FFA, ranked and unknown", () => {
    expect(lobbyTeamSize(team(Duos))).toBe(2);
    expect(lobbyTeamSize(team(Trios))).toBe(3);
    expect(lobbyTeamSize(team(Quads))).toBe(4);
    expect(lobbyTeamSize(team(HumansVsNations))).toBe(Infinity);
    expect(lobbyTeamSize(team(4, 30))).toBe(7);
    expect(lobbyTeamSize(team(2, 8))).toBe(4);
    expect(lobbyTeamSize({ gameMode: GameMode.FFA })).toBe(1);
    expect(lobbyTeamSize({})).toBe(1);
    expect(
      lobbyTeamSize({
        gameMode: GameMode.Team,
        rankedType: RankedType.OneVOne,
      }),
    ).toBe(1);
    expect(
      lobbyTeamSize({
        gameMode: GameMode.Team,
        rankedType: RankedType.TwoVTwo,
      }),
    ).toBe(2);
    // Unknown: numeric teams without maxPlayers, or no playerTeams at all.
    expect(lobbyTeamSize(team(4))).toBeNull();
    expect(lobbyTeamSize(team(undefined))).toBeNull();
  });
});

describe("partyLobbyBlock", () => {
  it("never blocks a party of 1", () => {
    expect(partyLobbyBlock({ gameMode: GameMode.FFA }, 1)).toBeNull();
    expect(partyLobbyBlock(team(4), 1)).toBeNull();
    expect(partyLobbyBlock(team(Duos), 1, 0)).toBeNull();
  });

  it("blocks FFA and unknown configs for any party", () => {
    for (const n of [2, 3, 4]) {
      expect(partyLobbyBlock({ gameMode: GameMode.FFA }, n)).toEqual({
        key: "party.block_ffa",
      });
      expect(partyLobbyBlock(team(4), n)).toEqual({
        key: "party.block_unknown",
      });
    }
  });

  it("blocks teams smaller than the party", () => {
    expect(partyLobbyBlock(team(Duos), 2)).toBeNull();
    expect(partyLobbyBlock(team(Duos), 3)).toEqual({
      key: "party.block_team_small",
      params: { size: 2, count: 3 },
    });
    expect(partyLobbyBlock(team(Trios), 3)).toBeNull();
    expect(partyLobbyBlock(team(Trios), 4)).toEqual({
      key: "party.block_team_small",
      params: { size: 3, count: 4 },
    });
    expect(partyLobbyBlock(team(Quads), 4)).toBeNull();
    expect(partyLobbyBlock(team(2, 4), 3)).toEqual({
      key: "party.block_team_small",
      params: { size: 2, count: 3 },
    });
    for (const n of [2, 3, 4]) {
      expect(partyLobbyBlock(team(HumansVsNations), n)).toBeNull();
    }
  });

  it("blocks when there are not enough free seats", () => {
    expect(partyLobbyBlock(team(Quads), 3, 2)).toEqual({
      key: "party.block_seats",
    });
    expect(partyLobbyBlock(team(Quads), 3, 3)).toBeNull();
    expect(partyLobbyBlock(team(HumansVsNations), 4, 3)).toEqual({
      key: "party.block_seats",
    });
    // The team-size reason wins over the seats reason.
    expect(partyLobbyBlock(team(Duos), 3, 0)?.key).toBe(
      "party.block_team_small",
    );
  });
});

describe("rankedBlock", () => {
  const expected: Record<RankedMode, (n: number) => string | null> = {
    "1v1": (n) => (n >= 2 ? "party.block_ranked_1v1" : null),
    "2v2": (n) => (n >= 3 ? "party.block_ranked_2v2" : null),
    clanwars: (n) => (n >= 2 ? "party.block_clanwars" : null),
  };
  it("matches the table for every mode and size", () => {
    for (const mode of ["1v1", "2v2", "clanwars"] as const) {
      for (let n = 1; n <= PARTY_MAX_SIZE; n++) {
        expect(rankedBlock(mode, n)?.key ?? null).toBe(expected[mode](n));
      }
    }
  });
});

describe("registerReasonToError", () => {
  it("maps every reason", () => {
    const table: Record<RegisterPartyReason, string> = {
      not_found: "lobby_not_found",
      started: "lobby_started",
      starting: "lobby_starting",
      full: "lobby_full",
      team_too_small: "team_too_small",
      not_team_game: "not_team_game",
      not_public: "not_public",
    };
    for (const [r, code] of Object.entries(table)) {
      expect(registerReasonToError(r as RegisterPartyReason)).toBe(code);
    }
  });
});

describe("ids", () => {
  it("newPartyId passes PartyIdSchema and varies", () => {
    const ids = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const id = newPartyId();
      expect(PartyIdSchema.safeParse(id).success).toBe(true);
      ids.add(id);
    }
    expect(ids.size).toBe(200);
  });
  it("rejects malformed ids", () => {
    expect(PartyIdSchema.safeParse("short").success).toBe(false);
    expect(PartyIdSchema.safeParse("abcdefghijklmno!").success).toBe(false);
    expect(PublicIdSchema.safeParse("abc12").success).toBe(false);
    expect(PublicIdSchema.safeParse("abcdEFGH12").success).toBe(true);
  });
});

const partyId = "AbCdEfGh12345678";

function roundTrip<T>(
  schema: { parse: (v: unknown) => T },
  frame: unknown,
): void {
  expect(schema.parse(JSON.parse(JSON.stringify(frame)))).toEqual(frame);
}

describe("frame round-trips", () => {
  it("client frames", () => {
    const frames = [
      {
        type: "hello",
        jwt: "x.y.z",
        intent: "create",
        username: "alice",
        skin: "field_olive",
        gitCommit: "abc",
      },
      { type: "hello", jwt: "t", intent: "join", username: "bob", skin: null },
      { type: "profile", username: "alice2" },
      { type: "profile", skin: null },
      { type: "ready", ready: true },
      { type: "invite", username: "carol" },
      { type: "invite", publicId: "abcdEFGH12" },
      { type: "kick", publicId: "abcdEFGH12" },
      { type: "promote", publicId: "abcdEFGH12" },
      { type: "leave" },
      { type: "go", target: { kind: "lobby", gameID: "G1" } },
      { type: "go", target: { kind: "ranked2v2" } },
      { type: "cancel" },
    ];
    for (const f of frames) roundTrip(PartyClientFrameSchema, f);
  });

  it("rejects bad client frames", () => {
    const bad = [
      { type: "nope" },
      { type: "hello", jwt: "", intent: "create", username: "a", skin: null },
      { type: "hello", jwt: "t", intent: "steal", username: "a", skin: null },
      { type: "go", target: { kind: "lobby", gameID: "" } },
      { type: "kick", publicId: "x" },
      { type: "ready" },
    ];
    for (const f of bad) {
      expect(PartyClientFrameSchema.safeParse(f).success).toBe(false);
    }
  });

  it("server frames", () => {
    const frames = [
      {
        type: "state",
        partyId,
        you: "abcdEFGH12",
        members: [
          {
            publicId: "abcdEFGH12",
            username: "alice",
            skin: null,
            ready: false,
            online: true,
            leader: true,
          },
        ],
      },
      { type: "go", goId: "uuid", target: { kind: "lobby", gameID: "G" } },
      { type: "cancel", by: "abcdEFGH12" },
      { type: "inviteResult", ok: true, username: "carol" },
      {
        type: "inviteResult",
        ok: false,
        reason: "ambiguous",
        candidates: [{ publicId: "abcdEFGH12", username: "carol" }],
      },
      ...PartyErrorCodeSchema.options.map((code) => ({ type: "error", code })),
    ];
    for (const f of frames) roundTrip(PartyServerFrameSchema, f);
    expect(
      PartyServerFrameSchema.safeParse({ type: "state", partyId: "bad" })
        .success,
    ).toBe(false);
  });

  it("inbox frames", () => {
    roundTrip(InboxClientFrameSchema, { type: "hello", jwt: "t" });
    roundTrip(InboxServerFrameSchema, {
      type: "invite",
      invite: { partyId, fromName: "alice", fromPublicId: "abcdEFGH12", at: 1 },
    });
  });
});

describe("translations", () => {
  it("has a key for every error code and block reason", () => {
    for (const code of PartyErrorCodeSchema.options) {
      expect(en.party[`err_${code}`]).toBeTypeOf("string");
    }
    for (const k of [
      "block_ffa",
      "block_team_small",
      "block_seats",
      "block_unknown",
      "block_ranked_1v1",
      "block_ranked_2v2",
      "block_clanwars",
    ]) {
      expect(en.party[k]).toBeTypeOf("string");
    }
  });
});
