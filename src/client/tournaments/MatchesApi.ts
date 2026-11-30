// Tournament matches on the edge (/papi/tournaments/matches,
// edge/src/routes/tournamentMatches.ts): the host's games inside a
// tournament. Reads are public; writes need an admin account with the host
// panel unlocked (HostSession.ts).

import { getApiBase } from "../ApiBase";
import { getAuthHeader } from "../Auth";
import { noteHostLocked } from "./HostSession";
import { SignupError } from "./SignupsApi";

export type MatchStatus =
  | "scheduled"
  | "lobby"
  | "live"
  | "finished"
  | "cancelled";
export type MatchEntry = "open" | "registered";

/** What the host picks for the room (edge MatchConfigSchema). */
export interface MatchConfig {
  gameMap: string;
  gameMapSize?: string;
  gameMode: string;
  playerTeams?: string | number;
  maxPlayers: number;
  difficulty?: string;
  bots?: number;
  nations?: "default" | "disabled" | number;
  instantBuild?: boolean;
  randomSpawn?: boolean;
  donateGold?: boolean;
  donateTroops?: boolean;
  infiniteGold?: boolean;
  infiniteTroops?: boolean;
  disabledUnits?: string[];
  // Create Lobby's other settings (GameConfig names; null or absent: off).
  /** Game length, minutes. */
  maxTimerValue?: number | null;
  overtime?: { enabled: boolean; startMinutes?: number };
  /** Tenths of a percent. */
  winThresholdTenths?: number | null;
  /** Seconds. */
  startDelay?: number | null;
  /** Ticks (10 a second). */
  spawnImmunityDuration?: number | null;
  /** Minutes; 0 disables alliances. */
  customAllianceDuration?: number | null;
  goldMultiplier?: number | null;
  startingGold?: number | null;
  waterNukes?: boolean | null;
  anonymizeNames?: boolean;
  nameRevealPublicIds?: string[];
  allowedPublicIds?: string[];
}

export interface MatchWinner {
  kind: "player" | "team" | "nation";
  name: string;
  players: string[];
  teamTag?: string;
  teamName?: string;
}

export interface TournamentMatch {
  id: string;
  tournament: string;
  label: string;
  bracket: string | null;
  status: MatchStatus;
  entry: MatchEntry;
  teams: { id: string; tag: string; name: string }[];
  config: MatchConfig;
  scheduledAt: number | null;
  gameID: string | null;
  players: number | null;
  spectators: number | null;
  startsAt: number | null;
  winner: MatchWinner | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}

export interface MatchInput {
  tournament: string;
  label: string;
  bracket: string | null;
  entry: MatchEntry;
  teams: string[];
  config: MatchConfig;
  scheduledAt: number | null;
}

export interface RosterClient {
  username: string;
  clanTag: string | null;
  spectator: boolean;
  team: string | null;
}

async function call<T>(
  method: string,
  path: string,
  body?: unknown,
  { auth = true } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (auth) {
    const a = await getAuthHeader();
    if (!a) throw new SignupError("unauthorized");
    headers.Authorization = a;
  }
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let res: Response;
  try {
    res = await fetch(`${getApiBase()}/tournaments${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
  } catch {
    throw new SignupError("network");
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const code = (data as { code?: unknown } | null)?.code;
    // The host session ended (expired, locked elsewhere): show the lock.
    if (code === "host_locked") noteHostLocked();
    throw new SignupError(typeof code === "string" ? code : "error");
  }
  return data as T;
}

const q = (ref: string) => `?tournament=${encodeURIComponent(ref)}`;
const m = (id: string) => encodeURIComponent(id);

export const matchApi = {
  list: (ref: string) =>
    call<{ matches: TournamentMatch[] }>(
      "GET",
      `/matches${q(ref)}`,
      undefined,
      {
        auth: false,
      },
    ).then((r) => r.matches),
  adminList: (ref: string) =>
    call<{ matches: TournamentMatch[] }>("GET", `/admin/matches${q(ref)}`).then(
      (r) => r.matches,
    ),
  create: (body: MatchInput) =>
    call<TournamentMatch>("POST", "/admin/matches", body),
  update: (id: string, body: Partial<Omit<MatchInput, "tournament">>) =>
    call<TournamentMatch>("PATCH", `/admin/matches/${m(id)}`, body),
  open: (id: string) =>
    call<TournamentMatch>("POST", `/admin/matches/${m(id)}/open`),
  start: (id: string) =>
    call<TournamentMatch>("POST", `/admin/matches/${m(id)}/start`),
  cancel: (id: string) =>
    call<TournamentMatch>("POST", `/admin/matches/${m(id)}/cancel`),
  roster: (id: string) =>
    call<{ clients: RosterClient[] }>(
      "GET",
      `/admin/matches/${m(id)}/roster`,
    ).then((r) => r.clients),
};

/** The share link of a match: opens the tournament on it. */
export function matchLink(ref: string, id: string): string {
  const u = new URL(window.location.href);
  u.search = "";
  u.hash = `tournament=${encodeURIComponent(ref)}&match=${encodeURIComponent(id)}`;
  return u.toString();
}

/** Parses `#tournament=<ref>&match=<id>` (match optional). */
export function parseTournamentHash(
  hash: string,
): { tournament: string; match: string | null } | null {
  if (!hash.startsWith("#tournament=")) return null;
  const p = new URLSearchParams(hash.slice(1));
  const tournament = p.get("tournament") ?? "";
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(tournament)) return null;
  const match = p.get("match");
  return {
    tournament,
    match: match !== null && /^[A-Za-z0-9]{1,32}$/.test(match) ? match : null,
  };
}
