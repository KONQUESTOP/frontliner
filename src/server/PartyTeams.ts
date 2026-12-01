// Party team pins for public Team games (party spec §3 step 8).
//
// GameServer.start() pins EVERY human to a team index in gameStartInfo, so
// the engine's assignTeams (which honours pins first and unconditionally)
// keeps a party on one team on every client, and replays keep it too (the
// record stores teamIndex). Nothing in the engine changes.
//
// Pure and deterministic: the same players, parties and config always give
// the same Map.

import {
  Duos,
  HumansVsNations,
  Quads,
  Trios,
} from "@openfront/engine-api/game/GameTypes";
import type { ClientID, TeamCountConfig } from "@openfront/engine-api/Schemas";
import {
  getMaxTeamSize,
  resolveTeamsList,
} from "@openfront/engine-lib/game/TeamAssignment";

export interface PartySeatInput {
  clientID: ClientID;
  publicId: string | undefined;
  clanTag: string | null;
}

interface Unit {
  kind: "party" | "clan" | "single";
  members: PartySeatInput[];
  first: number;
}

/**
 * A team index (into resolveTeamsList(playerTeams, players + nations)) for
 * every player. Parties with at least 2 members present are kept whole, even
 * past the team cap; clans stay together when they fit.
 */
export function assignPartyTeams(
  players: readonly PartySeatInput[],
  parties: readonly (readonly string[])[],
  playerTeams: TeamCountConfig,
  nationCount: number,
): Map<ClientID, number> {
  if (playerTeams === HumansVsNations) {
    throw new Error("assignPartyTeams: HumansVsNations has no party teams");
  }
  const total = players.length + nationCount;
  const teams = resolveTeamsList(playerTeams, total);
  const cap = getMaxTeamSize(total, teams.length);
  const fullestFirst =
    playerTeams === Duos || playerTeams === Trios || playerTeams === Quads;

  // 1. Units. A player belongs to at most one party: the first listed.
  const indexOf = new Map<string, number>();
  players.forEach((p, i) => {
    if (p.publicId !== undefined && !indexOf.has(p.publicId)) {
      indexOf.set(p.publicId, i);
    }
  });
  const taken = new Set<number>();
  const units: Unit[] = [];
  for (const party of parties) {
    const present: number[] = [];
    for (const publicId of party) {
      const i = indexOf.get(publicId);
      if (i !== undefined && !taken.has(i) && !present.includes(i)) {
        present.push(i);
      }
    }
    if (present.length < 2) continue;
    present.sort((a, b) => a - b);
    for (const i of present) taken.add(i);
    units.push({
      kind: "party",
      members: present.map((i) => players[i]),
      first: present[0],
    });
  }
  const clans = new Map<string, Unit>();
  players.forEach((p, i) => {
    if (taken.has(i)) return;
    if (p.clanTag !== null && p.clanTag !== "") {
      const clan = clans.get(p.clanTag);
      if (clan !== undefined) {
        clan.members.push(p);
        return;
      }
      const unit: Unit = { kind: "clan", members: [p], first: i };
      clans.set(p.clanTag, unit);
      units.push(unit);
      return;
    }
    units.push({ kind: "single", members: [p], first: i });
  });

  // 2. Biggest first, then by first appearance.
  units.sort(
    (a, b) => b.members.length - a.members.length || a.first - b.first,
  );

  // 3. Place.
  const counts = teams.map(() => 0);
  const result = new Map<ClientID, number>();
  const emptiest = (): number => {
    let best = 0;
    for (let t = 1; t < counts.length; t++) {
      if (counts[t] < counts[best]) best = t;
    }
    return best;
  };
  const put = (p: PartySeatInput, t: number) => {
    result.set(p.clientID, t);
    counts[t]++;
  };
  for (const unit of units) {
    const size = unit.members.length;
    let pick = -1;
    for (let t = 0; t < counts.length; t++) {
      if (cap - counts[t] < size) continue;
      if (
        pick === -1 ||
        (fullestFirst ? counts[t] > counts[pick] : counts[t] < counts[pick])
      ) {
        pick = t;
      }
    }
    if (pick !== -1) {
      for (const p of unit.members) put(p, pick);
      continue;
    }
    if (unit.kind === "party") {
      // Pins ignore the cap: the party stays together, overfilling a team.
      const t = emptiest();
      for (const p of unit.members) put(p, t);
      continue;
    }
    for (const p of unit.members) put(p, emptiest());
  }
  return result;
}
