// Pure party gating, used by the client (what to lock) and the game server
// (what registerParty refuses). Keys are translation keys under "party".

import {
  Duos,
  GameMode,
  HumansVsNations,
  Quads,
  RankedType,
  Trios,
} from "@openfront/engine-api/game/GameTypes";
import type { TeamCountConfig } from "@openfront/engine-api/Schemas";

export type TeamSizeConfig = {
  gameMode?: GameMode;
  playerTeams?: TeamCountConfig;
  maxPlayers?: number;
  rankedType?: RankedType;
};

/** Players per team; Infinity for HvN; null when unknown. */
export function lobbyTeamSize(c: TeamSizeConfig): number | null {
  if (c.rankedType === RankedType.OneVOne) return 1;
  if (c.rankedType === RankedType.TwoVTwo) return 2;
  if (c.gameMode !== GameMode.Team) return 1;
  const t = c.playerTeams;
  if (t === HumansVsNations) return Infinity;
  if (t === Duos) return 2;
  if (t === Trios) return 3;
  if (t === Quads) return 4;
  if (typeof t === "number" && t > 0 && c.maxPlayers !== undefined) {
    return Math.floor(c.maxPlayers / t);
  }
  return null;
}

export interface PartyBlock {
  key: string;
  params?: Record<string, string | number>;
}

/** Why a party of `partySize` can't join this lobby, or null when it can. */
export function partyLobbyBlock(
  c: TeamSizeConfig,
  partySize: number,
  freeSeats?: number,
): PartyBlock | null {
  if (partySize <= 1) return null;
  const size = lobbyTeamSize(c);
  if (size === null) return { key: "party.block_unknown" };
  if (size === 1) return { key: "party.block_ffa" };
  if (size < partySize) {
    return {
      key: "party.block_team_small",
      params: { size, count: partySize },
    };
  }
  if (freeSeats !== undefined && freeSeats < partySize) {
    return { key: "party.block_seats" };
  }
  return null;
}

export type RankedMode = "1v1" | "2v2" | "clanwars";

export function rankedBlock(
  mode: RankedMode,
  partySize: number,
): PartyBlock | null {
  switch (mode) {
    case "1v1":
      return partySize >= 2 ? { key: "party.block_ranked_1v1" } : null;
    case "2v2":
      return partySize >= 3 ? { key: "party.block_ranked_2v2" } : null;
    case "clanwars":
      return partySize >= 2 ? { key: "party.block_clanwars" } : null;
  }
}
