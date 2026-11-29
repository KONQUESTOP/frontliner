// Tournament sign-ups on the edge (/papi/tournaments, edge/src/routes/
// tournaments.ts). Small and free of Lit so the nav's invite indicator can
// import it without pulling the Tournaments page into the homepage chunk.

import { getApiBase } from "../ApiBase";
import { getAuthHeader } from "../Auth";
import { isFrontlinerApi } from "../FrontlinerFlag";
import { noteHostLocked } from "./HostSession";

export type SignupFormat = "solo" | "duos" | "trios" | "squads";
export type SignupStatus = "draft" | "open" | "closed" | "live" | "finished";
export type SignupTeamStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "withdrawn";
export type SignupRole = "player" | "sub";

export interface SignupTournament {
  id: string;
  name: string;
  format: SignupFormat;
  teamSize: number;
  subsAllowed: number;
  maxTeams: number;
  regOpensAt: number | null;
  regClosesAt: number;
  startsAt: number | null;
  status: SignupStatus;
  rules: string | null;
  prize: string | null;
  registrationOpen: boolean;
  teamsRegistered: number;
  teamsApproved: number;
}

export interface SignupPublicTeam {
  name: string;
  tag: string;
  players: string[];
  subs: string[];
}

export interface SignupMember {
  name: string;
  publicId?: string;
  role: SignupRole;
  state: "invited" | "accepted" | "declined";
  captain: boolean;
}

export interface SignupTeam {
  id: string;
  tournamentId: string;
  name: string;
  tag: string;
  status: SignupTeamStatus;
  complete: boolean;
  members: SignupMember[];
}

export interface SignupInvite {
  teamId: string;
  tournamentId: string;
  tournamentName: string;
  teamName: string;
  teamTag: string;
  captain: string;
  role: SignupRole;
}

export interface SignupMe {
  verified: boolean;
  admin: boolean;
  /** Admins: the host-panel session (HostSession.ts). */
  host?: { unlocked: boolean; expiresAt: number | null };
  invites: SignupInvite[];
  teams: SignupTeam[];
  captainOf: string[];
}

export type AdminTournament = SignupTournament & { teams: SignupTeam[] };

export interface InviteResult {
  ok: boolean;
  name: string;
  role: SignupRole;
  code?: string;
}

/** A failed call: the edge's error code (or "network"). */
export class SignupError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

export function signupsAvailable(): boolean {
  return isFrontlinerApi();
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

export const signupApi = {
  list: () =>
    call<{ tournaments: SignupTournament[] }>("GET", "", undefined, {
      auth: false,
    }).then((r) => r.tournaments),
  detail: (id: string) =>
    call<{ tournament: SignupTournament; teams: SignupPublicTeam[] }>(
      "GET",
      `/${encodeURIComponent(id)}`,
      undefined,
      { auth: false },
    ),
  me: () => call<SignupMe>("GET", "/me"),
  createTeam: (
    id: string,
    body: {
      name: string;
      tag: string;
      invites: { name: string; role: SignupRole }[];
    },
  ) =>
    call<{ team: { id: string }; invites: InviteResult[] }>(
      "POST",
      `/${encodeURIComponent(id)}/teams`,
      body,
    ),
  invite: (id: string, name: string, role: SignupRole) =>
    call("POST", `/${encodeURIComponent(id)}/team/invite`, { name, role }),
  remove: (id: string, publicId: string) =>
    call("POST", `/${encodeURIComponent(id)}/team/remove`, { publicId }),
  withdraw: (id: string) =>
    call("POST", `/${encodeURIComponent(id)}/team/withdraw`),
  respond: (teamId: string, accept: boolean) =>
    call(
      "POST",
      `/teams/${encodeURIComponent(teamId)}/${accept ? "accept" : "decline"}`,
    ),
  adminList: () =>
    call<{ tournaments: AdminTournament[] }>("GET", "/admin").then(
      (r) => r.tournaments,
    ),
  adminCreate: (body: Record<string, unknown>) =>
    call<SignupTournament>("POST", "/admin", body),
  adminPatch: (id: string, body: Record<string, unknown>) =>
    call<SignupTournament>("PATCH", `/admin/${encodeURIComponent(id)}`, body),
  adminTeamStatus: (teamId: string, status: "approved" | "rejected") =>
    call("POST", `/admin/teams/${encodeURIComponent(teamId)}/status`, {
      status,
    }),
  adminRemoveTeam: (teamId: string) =>
    call("DELETE", `/admin/teams/${encodeURIComponent(teamId)}`),
};

/** Fired on document after any sign-up change, so the nav recounts invites. */
export const SIGNUPS_CHANGED_EVENT = "tournament-signups-changed";

export function signupsChanged(): void {
  document.dispatchEvent(new CustomEvent(SIGNUPS_CHANGED_EVENT));
}
