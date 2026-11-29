// Tournament sign-ups: every rule of core/tournaments.ts against the routes.

import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  authHeaders,
  createUser,
  hostCookieFor,
  tokenFor,
  type TestUser,
} from "./helpers";

const BASE = "http://localhost:8787";
const DAY = 86_400_000;

interface Who extends TestUser {
  token: string;
  /** Admins: a Cookie header with an open host-panel session. */
  host?: string;
}

async function who(
  opts: { verified?: boolean; role?: "admin" | "user"; username?: string } = {},
): Promise<Who> {
  const u = await createUser({
    verified: opts.verified ?? true,
    role: opts.role,
    username: opts.username,
  });
  const host = opts.role === "admin" ? await hostCookieFor(u) : undefined;
  return { ...u, token: await tokenFor(u), host };
}

interface Res {
  status: number;
  body: any;
}

async function api(
  as: Who | null,
  method: string,
  path: string,
  body?: unknown,
): Promise<Res> {
  const headers: Record<string, string> = as ? authHeaders(as.token) : {};
  if (as?.host) headers.cookie = as.host;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await SELF.fetch(`${BASE}/papi/tournaments${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

/** A fresh admin each time, so no test runs out of mutation tokens. */
async function theAdmin(): Promise<Who> {
  return who({ role: "admin" });
}

async function tournament(over: Record<string, unknown> = {}) {
  const res = await api(await theAdmin(), "POST", "/admin", {
    name: "Duo Cup",
    format: "duos",
    subsAllowed: 1,
    maxTeams: 4,
    regClosesAt: Date.now() + DAY,
    status: "open",
    rules: "Be nice",
    prize: "Glory",
    ...over,
  });
  expect(res.status).toBe(201);
  return res.body as { id: string; teamSize: number };
}

let tagN = 0;
const tag = () => "T" + (tagN++).toString(36).toUpperCase().padStart(3, "0");

async function team(t: { id: string }, captain: Who, invites: unknown[] = []) {
  const tg = tag();
  return api(captain, "POST", `/${t.id}/teams`, {
    name: `Team ${tg}`,
    tag: tg,
    invites,
  });
}

async function teamId(captain: Who, tournamentId: string): Promise<string> {
  const me = await api(captain, "GET", "/me");
  return me.body.teams.find((x: any) => x.tournamentId === tournamentId).id;
}

/** Moves every invite response on the team past the re-invite cooldown. */
async function ageResponses(id: string): Promise<void> {
  await env.DB.prepare(
    `UPDATE tournament_members SET responded_at = responded_at - ? WHERE team_id = ?`,
  )
    .bind(DAY, id)
    .run();
}

describe("tournament admin", () => {
  it("only admins create, edit and list everything", async () => {
    const user = await who();
    const body = {
      name: "Nope",
      format: "solo",
      maxTeams: 8,
      regClosesAt: Date.now() + DAY,
    };
    expect((await api(user, "POST", "/admin", body)).status).toBe(403);
    expect((await api(null, "POST", "/admin", body)).status).toBe(401);
    expect((await api(user, "GET", "/admin")).status).toBe(403);
    const draft = await tournament({ status: "draft", name: "Hidden Draft" });
    // Drafts are hidden from the public list and detail, shown to admins.
    const pub = await api(null, "GET", "");
    expect(pub.body.tournaments.some((t: any) => t.id === draft.id)).toBe(
      false,
    );
    expect((await api(null, "GET", `/${draft.id}`)).status).toBe(404);
    const adm = await api(await theAdmin(), "GET", "/admin");
    expect(adm.body.tournaments.some((t: any) => t.id === draft.id)).toBe(true);
    const open = await api(await theAdmin(), "PATCH", `/admin/${draft.id}`, {
      status: "open",
    });
    expect(open.status).toBe(200);
    expect(open.body.registrationOpen).toBe(true);
    expect((await api(null, "GET", `/${draft.id}`)).status).toBe(200);
  });

  it("rejects bad times", async () => {
    const now = Date.now();
    const res = await api(await theAdmin(), "POST", "/admin", {
      name: "Bad times",
      format: "solo",
      maxTeams: 8,
      regOpensAt: now + 2 * DAY,
      regClosesAt: now + DAY,
    });
    expect(res.body.code).toBe("bad_times");
  });

  it("works with the admin API key", async () => {
    const res = await SELF.fetch(`${BASE}/papi/tournaments/admin`, {
      headers: authHeaders(env.ADMIN_API_KEY ?? "missing"),
    });
    expect(res.status).toBe(env.ADMIN_API_KEY ? 200 : 401);
  });
});

describe("registration", () => {
  it("needs a Verified account to create a team", async () => {
    const t = await tournament();
    const member = await who({ verified: false });
    const res = await team(t, member);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("not_verified");
    expect((await api(null, "POST", `/${t.id}/teams`, {})).status).toBe(401);
  });

  it("validates the name and tag and keeps tags unique per tournament", async () => {
    const t = await tournament();
    const a = await who();
    const b = await who();
    expect(
      (await api(a, "POST", `/${t.id}/teams`, { name: "x", tag: "AB" })).body
        .code,
    ).toBe("bad_team_name");
    expect(
      (await api(a, "POST", `/${t.id}/teams`, { name: "Good", tag: "A" })).body
        .code,
    ).toBe("bad_team_tag");
    const ok = await api(a, "POST", `/${t.id}/teams`, {
      name: "Alpha Team",
      tag: "alf",
    });
    expect(ok.status).toBe(201);
    expect(ok.body.team.tag).toBe("ALF");
    const clash = await api(b, "POST", `/${t.id}/teams`, {
      name: "Beta Team",
      tag: "ALF",
    });
    expect(clash.body.code).toBe("tag_taken");
    const nameClash = await api(b, "POST", `/${t.id}/teams`, {
      name: "alpha team",
      tag: "BET",
    });
    expect(nameClash.body.code).toBe("name_taken");
    // The same tag is fine in another tournament.
    const t2 = await tournament();
    expect(
      (
        await api(b, "POST", `/${t2.id}/teams`, {
          name: "Alpha Team",
          tag: "ALF",
        })
      ).status,
    ).toBe(201);
    // Withdrawing frees the tag.
    expect((await api(a, "POST", `/${t.id}/team/withdraw`)).status).toBe(200);
    expect(
      (await api(b, "POST", `/${t.id}/teams`, { name: "Gamma", tag: "ALF" }))
        .status,
    ).toBe(201);
  });

  it("one team per account per tournament", async () => {
    const t = await tournament();
    const a = await who();
    expect((await team(t, a)).status).toBe(201);
    const again = await team(t, a);
    expect(again.status).toBe(409);
    expect(again.body.code).toBe("already_on_team");
  });

  it("only while open, before the close time and under max teams", async () => {
    const closed = await tournament({ status: "closed" });
    expect((await team(closed, await who())).body.code).toBe(
      "registration_closed",
    );
    const late = await tournament();
    await api(await theAdmin(), "PATCH", `/admin/${late.id}`, {
      regOpensAt: Date.now() - 2 * DAY,
      regClosesAt: Date.now() - 1000,
    });
    expect((await team(late, await who())).body.code).toBe(
      "registration_closed",
    );
    const early = await tournament({ regOpensAt: Date.now() + DAY / 2 });
    expect((await team(early, await who())).body.code).toBe(
      "registration_closed",
    );
    const small = await tournament({ maxTeams: 2 });
    expect((await team(small, await who())).status).toBe(201);
    const second = await who();
    expect((await team(small, second)).status).toBe(201);
    const full = await team(small, await who());
    expect(full.status).toBe(409);
    expect(full.body.code).toBe("tournament_full");
    const list = await api(null, "GET", "");
    const row = list.body.tournaments.find((x: any) => x.id === small.id);
    expect(row.registrationOpen).toBe(false);
    expect(row.teamsRegistered).toBe(2);
    // A withdrawn team frees its slot.
    await api(second, "POST", `/${small.id}/team/withdraw`);
    expect((await team(small, await who())).status).toBe(201);
  });
});

describe("invites", () => {
  it("only Verified accounts can be invited, by name or public id", async () => {
    const t = await tournament();
    const cap = await who();
    const unverified = await who({ verified: false });
    const friend = await who();
    const res = await team(t, cap, [
      { name: unverified.username, role: "player" },
      { name: "nobody-here-xyz", role: "player" },
      { name: friend.publicId, role: "player" },
    ]);
    expect(res.status).toBe(201);
    expect(res.body.invites.map((i: any) => i.code ?? "ok")).toEqual([
      "target_not_verified",
      "player_not_found",
      "ok",
    ]);
    expect(
      (
        await api(cap, "POST", `/${t.id}/team/invite`, {
          name: cap.username,
          role: "sub",
        })
      ).body.code,
    ).toBe("cannot_invite_self");
  });

  it("inviting needs Verified and the captain", async () => {
    const t = await tournament();
    const cap = await who();
    const friend = await who();
    await team(t, cap, [{ name: friend.username, role: "player" }]);
    // A non-member has no team; a member who is not captain is refused.
    const other = await who();
    expect(
      (
        await api(other, "POST", `/${t.id}/team/invite`, {
          name: cap.username,
          role: "player",
        })
      ).body.code,
    ).toBe("no_team");
    await api(friend, "POST", `/teams/${await teamId(cap, t.id)}/accept`);
    expect(
      (
        await api(friend, "POST", `/${t.id}/team/invite`, {
          name: other.username,
          role: "sub",
        })
      ).body.code,
    ).toBe("not_captain");
    // A captain who lost Verified cannot invite.
    await env.DB.prepare(
      `UPDATE account_verification SET status = 'revoked' WHERE user_id = ?`,
    )
      .bind(cap.id)
      .run();
    const res = await api(cap, "POST", `/${t.id}/team/invite`, {
      name: other.username,
      role: "sub",
    });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("not_verified");
  });

  it("caps players at the team size and subs at the allowance", async () => {
    const t = await tournament({ subsAllowed: 1 });
    const cap = await who();
    const [p1, p2, s1, s2] = await Promise.all([who(), who(), who(), who()]);
    const res = await team(t, cap, [
      { name: p1.username, role: "player" },
      { name: p2.username, role: "player" },
      { name: s1.username, role: "sub" },
      { name: s2.username, role: "sub" },
    ]);
    expect(res.body.invites.map((i: any) => i.code ?? "ok")).toEqual([
      "ok",
      "team_full",
      "ok",
      "subs_full",
    ]);
    expect(
      (
        await api(cap, "POST", `/${t.id}/team/invite`, {
          name: p1.username,
          role: "player",
        })
      ).body.code,
    ).toBe("already_invited");
    const noSubs = await tournament({ subsAllowed: 0 });
    const cap2 = await who();
    await team(noSubs, cap2);
    expect(
      (
        await api(cap2, "POST", `/${noSubs.id}/team/invite`, {
          name: s2.username,
          role: "sub",
        })
      ).body.code,
    ).toBe("subs_not_allowed");
  });

  it("accept needs Verified; decline frees the slot; one team per tournament", async () => {
    const t = await tournament();
    const capA = await who();
    const capB = await who();
    const friend = await who();
    await team(t, capA, [{ name: friend.username, role: "player" }]);
    await team(t, capB, [{ name: friend.username, role: "player" }]);
    const inbox = await api(friend, "GET", "/me");
    expect(inbox.body.invites).toHaveLength(2);
    expect(inbox.body.verified).toBe(true);
    expect(inbox.body.admin).toBe(false);
    const aTeam = await teamId(capA, t.id);
    const inviteA = inbox.body.invites.find((i: any) => i.teamId === aTeam);
    const inviteB = inbox.body.invites.find((i: any) => i.teamId !== aTeam);
    // Lose Verified: accepting is refused, declining is not.
    await env.DB.prepare(
      `UPDATE account_verification SET status = 'revoked' WHERE user_id = ?`,
    )
      .bind(friend.id)
      .run();
    expect(
      (await api(friend, "POST", `/teams/${inviteA.teamId}/accept`)).body.code,
    ).toBe("not_verified");
    await env.DB.prepare(
      `UPDATE account_verification SET status = 'verified' WHERE user_id = ?`,
    )
      .bind(friend.id)
      .run();
    expect(
      (await api(friend, "POST", `/teams/${inviteA.teamId}/accept`)).status,
    ).toBe(200);
    // The other invite lapsed, and can't be accepted any more.
    expect((await api(friend, "GET", "/me")).body.invites).toHaveLength(0);
    expect(
      (await api(friend, "POST", `/teams/${inviteB.teamId}/accept`)).body.code,
    ).toBe("invite_not_found");
    // Captain B can't re-invite someone already on a team.
    expect(
      (
        await api(capB, "POST", `/${t.id}/team/invite`, {
          name: friend.username,
          role: "player",
        })
      ).body.code,
    ).toBe("target_on_team");
    // Team A is complete (2 of 2).
    const mine = (await api(capA, "GET", "/me")).body.teams[0];
    expect(mine.complete).toBe(true);
    expect(mine.members.every((m: any) => typeof m.publicId === "string")).toBe(
      true,
    );
    // A declined invitee can be invited again, but only after a cooldown.
    const other = await who();
    const inviteOther = () =>
      api(capB, "POST", `/${t.id}/team/invite`, {
        name: other.username,
        role: "player",
      });
    await inviteOther();
    const bId = await teamId(capB, t.id);
    expect((await api(other, "POST", `/teams/${bId}/decline`)).status).toBe(
      200,
    );
    expect((await inviteOther()).body.code).toBe("invite_cooldown");
    await ageResponses(bId);
    expect((await inviteOther()).status).toBe(200);
  });

  it("a captain can take back an invite", async () => {
    const t = await tournament();
    const cap = await who();
    const friend = await who();
    await team(t, cap, [{ name: friend.username, role: "player" }]);
    expect(
      (
        await api(cap, "POST", `/${t.id}/team/remove`, {
          publicId: friend.publicId,
        })
      ).status,
    ).toBe(200);
    expect((await api(friend, "GET", "/me")).body.invites).toHaveLength(0);
    expect(
      (
        await api(cap, "POST", `/${t.id}/team/remove`, {
          publicId: cap.publicId,
        })
      ).body.code,
    ).toBe("member_not_found");
    // Remove-then-invite waits out the same cooldown as a decline.
    const reinvite = () =>
      api(cap, "POST", `/${t.id}/team/invite`, {
        name: friend.username,
        role: "player",
      });
    expect((await reinvite()).body.code).toBe("invite_cooldown");
    await ageResponses(await teamId(cap, t.id));
    expect((await reinvite()).status).toBe(200);
    expect((await api(friend, "GET", "/me")).body.invites).toHaveLength(1);
  });
});

describe("approval and the public view", () => {
  it("approves complete teams only and shows names, never ids", async () => {
    const t = await tournament();
    const cap = await who({ username: "CaptainCool" });
    const friend = await who({ username: "BuddyGuy" });
    await team(t, cap, [{ name: friend.username, role: "player" }]);
    const id = await teamId(cap, t.id);
    const adm = await theAdmin();
    expect(
      (
        await api(adm, "POST", `/admin/teams/${id}/status`, {
          status: "approved",
        })
      ).body.code,
    ).toBe("team_incomplete");
    await api(friend, "POST", `/teams/${id}/accept`);
    expect(
      (
        await api(cap, "POST", `/admin/teams/${id}/status`, {
          status: "approved",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await api(adm, "POST", `/admin/teams/${id}/status`, {
          status: "approved",
        })
      ).status,
    ).toBe(200);
    const pub = await api(null, "GET", `/${t.id}`);
    expect(pub.status).toBe(200);
    expect(pub.body.teams).toHaveLength(1);
    expect(pub.body.teams[0]).toEqual({
      name: expect.any(String),
      tag: expect.any(String),
      players: ["CaptainCool", "BuddyGuy"],
      subs: [],
    });
    const text = JSON.stringify(pub.body);
    for (const secret of [
      cap.id,
      cap.publicId,
      friend.id,
      friend.publicId,
      id,
    ]) {
      expect(text).not.toContain(secret);
    }
    expect(pub.body.tournament.teamsApproved).toBe(1);
  });

  it("pending and rejected teams stay out of the public view; admin removes", async () => {
    const t = await tournament({ format: "solo" });
    const a = await who();
    const b = await who();
    await team(t, a);
    await team(t, b);
    const adm = await theAdmin();
    const aId = await teamId(a, t.id);
    const bId = await teamId(b, t.id);
    await api(adm, "POST", `/admin/teams/${aId}/status`, {
      status: "rejected",
    });
    expect((await api(null, "GET", `/${t.id}`)).body.teams).toHaveLength(0);
    expect((await api(a, "GET", "/me")).body.teams[0].status).toBe("rejected");
    // A rejected captain may register a new team.
    expect((await team(t, a)).status).toBe(201);
    // ...so the rejected one can never come back: that would put the captain
    // on two active teams.
    expect(
      (
        await api(adm, "POST", `/admin/teams/${aId}/status`, {
          status: "approved",
        })
      ).body.code,
    ).toBe("team_inactive");
    expect(
      (await api(a, "GET", "/me")).body.teams.filter(
        (x: any) => x.status === "pending" || x.status === "approved",
      ),
    ).toHaveLength(1);
    expect((await api(adm, "DELETE", `/admin/teams/${bId}`)).status).toBe(200);
    expect((await api(b, "GET", "/me")).body.teams).toHaveLength(0);
    expect((await api(adm, "DELETE", `/admin/teams/${bId}`)).status).toBe(404);
  });

  it("a roster change sends an approved team back for review", async () => {
    const t = await tournament();
    const cap = await who();
    const friend = await who();
    const next = await who();
    await team(t, cap, [{ name: friend.username, role: "player" }]);
    const id = await teamId(cap, t.id);
    await api(friend, "POST", `/teams/${id}/accept`);
    const adm = await theAdmin();
    const approve = () =>
      api(adm, "POST", `/admin/teams/${id}/status`, { status: "approved" });
    expect((await approve()).status).toBe(200);
    // Approving twice is a no-op.
    expect((await approve()).status).toBe(200);
    const status = async () =>
      (await api(cap, "GET", "/me")).body.teams[0].status;
    // Inviting alone changes nothing; the team stays approved.
    await api(cap, "POST", `/${t.id}/team/invite`, {
      name: next.username,
      role: "sub",
    });
    expect(await status()).toBe("approved");
    // A new member accepting reopens review.
    await api(next, "POST", `/teams/${id}/accept`);
    expect(await status()).toBe("pending");
    expect((await approve()).status).toBe(200);
    // Dropping an accepted player does too, and the team is now incomplete.
    await api(cap, "POST", `/${t.id}/team/remove`, {
      publicId: friend.publicId,
    });
    expect(await status()).toBe("pending");
    expect((await approve()).body.code).toBe("team_incomplete");
  });

  it("withdraw is the captain's, and locked once live", async () => {
    const t = await tournament();
    const cap = await who();
    const friend = await who();
    await team(t, cap, [{ name: friend.username, role: "player" }]);
    await api(friend, "POST", `/teams/${await teamId(cap, t.id)}/accept`);
    expect(
      (await api(friend, "POST", `/${t.id}/team/withdraw`)).body.code,
    ).toBe("not_captain");
    await api(await theAdmin(), "PATCH", `/admin/${t.id}`, { status: "live" });
    expect((await api(cap, "POST", `/${t.id}/team/withdraw`)).body.code).toBe(
      "tournament_locked",
    );
    await api(await theAdmin(), "PATCH", `/admin/${t.id}`, {
      status: "closed",
    });
    expect((await api(cap, "POST", `/${t.id}/team/withdraw`)).status).toBe(200);
  });

  it("the format is locked once a team exists", async () => {
    const t = await tournament();
    await team(t, await who());
    expect(
      (
        await api(await theAdmin(), "PATCH", `/admin/${t.id}`, {
          format: "trios",
        })
      ).body.code,
    ).toBe("format_locked");
  });
});

describe("rate limit", () => {
  it("mutations take a token", async () => {
    const t = await tournament();
    const cap = await who();
    await env.DB.prepare(
      `UPDATE users SET rl_tokens = 0, rl_at = ? WHERE id = ?`,
    )
      .bind(Date.now(), cap.id)
      .run();
    expect((await team(t, cap)).status).toBe(429);
  });
});
