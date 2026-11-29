// WP4: clans on D1. Every rule and scenario of TestClanStore.ts / TestClanApi.ts
// against the real routes, responses parsed with the ClanApiSchemas schemas,
// and the statuses and codes ClanApi.ts maps.

import { UserMeResponseSchema } from "@openfront/shared/ApiSchemas";
import {
  ClanBansResponseSchema,
  ClanBrowseResponseSchema,
  ClanGamesResponseSchema,
  ClanInfoSchema,
  ClanMembersResponseSchema,
  ClanRequestsResponseSchema,
  JoinClanResponseSchema,
  ReservedClanTagsResponseSchema,
} from "@openfront/shared/ClanApiSchemas";
import { ClanCreateRequestSchema } from "@openfront/shared/FrontlinerApiSchemas";
import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  CLAN_ERROR_I18N,
  CLAN_ERRORS,
  CLAN_PAGE_MAX,
  createClan as coreCreateClan,
  decodeCursor,
  encodeCursor,
  memberStats,
  normalizeBanReason,
  normalizeDiscordUrl,
  userClanState,
} from "../src/core/clans";
import { authHeaders, createUser, tokenFor, type TestUser } from "./helpers";

const BASE = "http://localhost:8787";

interface Player extends TestUser {
  token: string;
}

async function player(username?: string): Promise<Player> {
  const u = await createUser({ username, verified: true });
  return { ...u, token: await tokenFor(u) };
}

interface Res {
  status: number;
  body: any;
}

async function api(
  who: Player | null,
  method: string,
  path: string,
  body?: unknown,
): Promise<Res> {
  const headers: Record<string, string> = who ? authHeaders(who.token) : {};
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await SELF.fetch(`${BASE}/papi${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

let tagCounter = 0;
function freshTag(): string {
  return "K" + (tagCounter++).toString(36).toUpperCase().padStart(3, "0");
}

interface Clan {
  tag: string;
  leader: Player;
}

async function makeClan(
  opts: { isOpen?: boolean; name?: string; tag?: string } = {},
): Promise<Clan> {
  const leader = await player();
  const tag = opts.tag ?? freshTag();
  const res = await api(leader, "POST", "/clans", {
    tag,
    name: opts.name ?? `Clan ${tag}`,
    description: "",
    isOpen: opts.isOpen ?? true,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { tag: tag.toUpperCase(), leader };
}

/** Adds a member (through the open-join path, then restores isOpen). */
async function addMember(
  clan: Clan,
  role: "member" | "officer" = "member",
): Promise<Player> {
  const p = await player();
  await env.DB.prepare(
    `INSERT INTO clan_members (user_id, tag, role, joined_at) VALUES (?, ?, ?, ?)`,
  )
    .bind(p.id, clan.tag, role, Date.now())
    .run();
  return p;
}

async function roleOf(tag: string, p: Player): Promise<string | null> {
  const row = await env.DB.prepare(
    `SELECT role FROM clan_members WHERE user_id = ? AND tag = ?`,
  )
    .bind(p.id, tag)
    .first<{ role: string }>();
  return row?.role ?? null;
}

async function clanOf(p: Player): Promise<string | null> {
  const row = await env.DB.prepare(
    `SELECT tag FROM clan_members WHERE user_id = ?`,
  )
    .bind(p.id)
    .first<{ tag: string }>();
  return row?.tag ?? null;
}

async function requestTags(p: Player): Promise<string[]> {
  const { results } = await env.DB.prepare(
    `SELECT tag FROM clan_requests WHERE user_id = ? ORDER BY tag`,
  )
    .bind(p.id)
    .all<{ tag: string }>();
  return results.map((r) => r.tag);
}

async function isBanned(tag: string, p: Player): Promise<boolean> {
  const row = await env.DB.prepare(
    `SELECT 1 AS x FROM clan_bans WHERE tag = ? AND user_id = ?`,
  )
    .bind(tag, p.id)
    .first();
  return row !== null;
}

const act = (
  who: Player,
  tag: string,
  action: string,
  target: Player,
  extra = {},
) =>
  api(who, "POST", `/clans/${tag}/${action}`, {
    targetPublicId: target.publicId,
    ...extra,
  });

function expectError(res: Res, code: keyof typeof CLAN_ERRORS) {
  expect(res.body?.code, JSON.stringify(res.body)).toBe(code);
  expect(res.status).toBe(CLAN_ERRORS[code][0]);
}

// --- Create --------------------------------------------------------------------------

describe("create", () => {
  it("a Member that is not Verified gets 403 not_verified; joining stays open", async () => {
    const leader = await player();
    const openTag = freshTag();
    expect(
      (
        await api(leader, "POST", "/clans", {
          tag: openTag,
          name: "Open Pack",
          description: "",
          isOpen: true,
        })
      ).status,
    ).toBe(201);

    const u = await createUser();
    const member: Player = { ...u, token: await tokenFor(u) };
    const tag = freshTag();
    const res = await api(member, "POST", "/clans", {
      tag,
      name: "Nope",
      description: "",
      isOpen: true,
    });
    expectError(res, "not_verified");
    expect(res.status).toBe(403);
    expect(CLAN_ERROR_I18N.not_verified).toBe(
      "verification.locked_clan_create",
    );
    const stored = await env.DB.prepare(`SELECT 1 FROM clans WHERE tag = ?`)
      .bind(tag)
      .first();
    expect(stored).toBeNull();
    // Revoked is not verified either.
    await env.DB.prepare(
      `UPDATE account_verification SET status = 'revoked' WHERE user_id = ?`,
    )
      .bind(leader.id)
      .run();
    expectError(
      await api(leader, "POST", "/clans", {
        tag: freshTag(),
        name: "Again",
        description: "",
        isOpen: true,
      }),
      "not_verified",
    );

    await api(member, "POST", `/clans/${openTag}/join`);
    expect(await clanOf(member)).toBe(openTag);
  });

  it("creates a clan led by the caller, stored uppercase", async () => {
    const p = await player();
    const tag = freshTag().toLowerCase();
    const body = {
      tag,
      name: "  Grey Wolves  ",
      description: " Pack ",
      isOpen: false,
    };
    expect(ClanCreateRequestSchema.safeParse(body).success).toBe(true);
    const res = await api(p, "POST", "/clans", body);
    expect(res.status).toBe(201);
    const info = ClanInfoSchema.parse(res.body);
    expect(info).toMatchObject({
      tag: tag.toUpperCase(),
      name: "Grey Wolves",
      description: "Pack",
      isOpen: false,
      memberCount: 1,
      discordUrl: null,
    });
    expect(await roleOf(tag.toUpperCase(), p)).toBe("leader");
  });

  it("validates tag, name and description", async () => {
    const p = await player();
    const base = { name: "Valid", description: "", isOpen: true };
    for (const tag of ["A", "ABCDEF", "AB-C", "AB C", ""]) {
      expectError(
        await api(p, "POST", "/clans", { ...base, tag }),
        "tag_invalid",
      );
    }
    // Censor: profane tags and the literal "ss".
    for (const tag of ["NAZI", "ss", "FUCK"]) {
      expectError(
        await api(p, "POST", "/clans", { ...base, tag }),
        "tag_invalid",
      );
    }
    const tag = freshTag();
    for (const name of ["A", "  B  ", "x".repeat(36)]) {
      expectError(
        await api(p, "POST", "/clans", { ...base, tag, name }),
        "name_invalid",
      );
    }
    expectError(
      await api(p, "POST", "/clans", {
        ...base,
        tag,
        description: "d".repeat(201),
      }),
      "description_too_long",
    );
    // Trimmed lengths are what count.
    const ok = await api(p, "POST", "/clans", {
      tag,
      name: ` ${"n".repeat(35)} `,
      description: ` ${"d".repeat(200)} `,
      isOpen: true,
    });
    expect(ok.status).toBe(201);
  });

  it("refuses a taken tag (case-insensitive) and a player already in a clan", async () => {
    const { tag, leader } = await makeClan();
    const other = await player();
    expectError(
      await api(other, "POST", "/clans", {
        tag: tag.toLowerCase(),
        name: "Dup",
      }),
      "tag_taken",
    );
    expectError(
      await api(leader, "POST", "/clans", { tag: freshTag(), name: "Second" }),
      "already_in_clan",
    );
    const member = await addMember({ tag, leader });
    expectError(
      await api(member, "POST", "/clans", { tag: freshTag(), name: "Third" }),
      "already_in_clan",
    );
  });

  it("deletes the creator's pending requests", async () => {
    const closed = await makeClan({ isOpen: false });
    const p = await player();
    expect(
      (await api(p, "POST", `/clans/${closed.tag}/join`)).body.status,
    ).toBe("requested");
    expect(await requestTags(p)).toEqual([closed.tag]);
    await api(p, "POST", "/clans", { tag: freshTag(), name: "Mine" });
    expect(await requestTags(p)).toEqual([]);
  });

  it("allows one new clan per player per UTC day, even after disbanding", async () => {
    const { tag, leader } = await makeClan();
    expect((await api(leader, "DELETE", `/clans/${tag}`)).status).toBe(204);
    expectError(
      await api(leader, "POST", "/clans", { tag: freshTag(), name: "Again" }),
      "create_limit",
    );
    const tomorrow = Date.now() + 86_400_000;
    const info = await coreCreateClan(
      env.DB,
      leader.id,
      { tag: freshTag(), name: "Next day" },
      tomorrow,
    );
    expect(info.memberCount).toBe(1);
  });

  it("two players racing for one tag: exactly one wins", async () => {
    const tag = freshTag();
    const ps = await Promise.all([player(), player(), player(), player()]);
    const res = await Promise.all(
      ps.map((p) => api(p, "POST", "/clans", { tag, name: "Race" })),
    );
    expect(res.filter((r) => r.status === 201)).toHaveLength(1);
    for (const r of res.filter((r) => r.status !== 201))
      expectError(r, "tag_taken");
    const { results } = await env.DB.prepare(
      `SELECT user_id FROM clan_members WHERE tag = ?`,
    )
      .bind(tag)
      .all();
    expect(results).toHaveLength(1);
  });

  it("needs an account (401) and a live one", async () => {
    expect(
      (await api(null, "POST", "/clans", { tag: freshTag(), name: "X" }))
        .status,
    ).toBe(401);
    const p = await player();
    await env.DB.prepare(`UPDATE users SET deleted_at = 1 WHERE id = ?`)
      .bind(p.id)
      .run();
    expect(
      (await api(p, "POST", "/clans", { tag: freshTag(), name: "X" })).status,
    ).toBe(401);
  });
});

// --- Join, requests, withdraw --------------------------------------------------------

describe("join", () => {
  it("joins an open clan and drops every other request", async () => {
    const open = await makeClan();
    const closedA = await makeClan({ isOpen: false });
    const closedB = await makeClan({ isOpen: false });
    const p = await player();
    await api(p, "POST", `/clans/${closedA.tag}/join`);
    await api(p, "POST", `/clans/${closedB.tag}/join`);
    expect(await requestTags(p)).toEqual([closedA.tag, closedB.tag].sort());
    const res = await api(p, "POST", `/clans/${open.tag.toLowerCase()}/join`);
    expect(res.status).toBe(200);
    expect(JoinClanResponseSchema.parse(res.body)).toEqual({
      status: "joined",
    });
    expect(await roleOf(open.tag, p)).toBe("member");
    expect(await requestTags(p)).toEqual([]);
  });

  it("requests a closed clan; a second request is 409 with 'request' in the message", async () => {
    const closed = await makeClan({ isOpen: false });
    const p = await player();
    const res = await api(p, "POST", `/clans/${closed.tag}/join`);
    expect(JoinClanResponseSchema.parse(res.body)).toEqual({
      status: "requested",
    });
    const again = await api(p, "POST", `/clans/${closed.tag}/join`);
    expectError(again, "request_pending");
    // ClanApi.joinClan: message containing "request" -> error_request_pending.
    expect(again.body.message.toLowerCase()).toContain("request");
  });

  it("409 for a member (already_member) or a player in another clan; neither mentions a request", async () => {
    const a = await makeClan();
    const b = await makeClan();
    const m = await addMember(a);
    const own = await api(m, "POST", `/clans/${a.tag}/join`);
    expectError(own, "already_member");
    expect(own.body.message.toLowerCase()).not.toContain("request");
    const other = await api(m, "POST", `/clans/${b.tag}/join`);
    expectError(other, "already_in_clan");
    expect(other.body.message.toLowerCase()).not.toContain("request");
    expectError(
      await api(a.leader, "POST", `/clans/${a.tag}/join`),
      "already_member",
    );
  });

  it("404 for an unknown clan or an impossible tag", async () => {
    const p = await player();
    expectError(await api(p, "POST", `/clans/${freshTag()}/join`), "not_found");
    expectError(await api(p, "POST", `/clans/x!/join`), "not_found");
  });

  it("a banned player gets 403 {code:BANNED, reason}", async () => {
    const clan = await makeClan();
    const p = await player();
    await act(clan.leader, clan.tag, "ban", p, { reason: "  griefing  " });
    const res = await api(p, "POST", `/clans/${clan.tag}/join`);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: "BANNED", reason: "griefing" });
    const q = await player();
    await act(clan.leader, clan.tag, "ban", q);
    const res2 = await api(q, "POST", `/clans/${clan.tag}/join`);
    expect(res2.body).toMatchObject({ code: "BANNED", reason: null });
  });

  it("concurrent joins produce a single membership", async () => {
    const clans = await Promise.all([1, 2, 3, 4, 5, 6].map(() => makeClan()));
    const p = await player();
    const res = await Promise.all(
      clans.map((c) => api(p, "POST", `/clans/${c.tag}/join`)),
    );
    expect(res.filter((r) => r.status === 200)).toHaveLength(1);
    for (const r of res.filter((r) => r.status !== 200)) {
      expect(r.status).toBe(409);
    }
    const { results } = await env.DB.prepare(
      `SELECT tag FROM clan_members WHERE user_id = ?`,
    )
      .bind(p.id)
      .all();
    expect(results).toHaveLength(1);
  });

  it("a join racing an approval elsewhere leaves one membership", async () => {
    const open = await makeClan();
    const closed = await makeClan({ isOpen: false });
    const p = await player();
    await api(p, "POST", `/clans/${closed.tag}/join`);
    const [j, a] = await Promise.all([
      api(p, "POST", `/clans/${open.tag}/join`),
      act(closed.leader, closed.tag, "requests/approve", p),
    ]);
    expect([j.status, a.status].filter((s) => s === 200)).toHaveLength(1);
    const { results } = await env.DB.prepare(
      `SELECT tag FROM clan_members WHERE user_id = ?`,
    )
      .bind(p.id)
      .all();
    expect(results).toHaveLength(1);
    expect(await requestTags(p)).toEqual([]);
  });

  it("withdraw removes the request; without one it is 404 no_request", async () => {
    const closed = await makeClan({ isOpen: false });
    const p = await player();
    expectError(
      await api(p, "POST", `/clans/${closed.tag}/requests/withdraw`),
      "no_request",
    );
    await api(p, "POST", `/clans/${closed.tag}/join`);
    expect(
      (await api(p, "POST", `/clans/${closed.tag}/requests/withdraw`)).status,
    ).toBe(200);
    expect(await requestTags(p)).toEqual([]);
    expectError(
      await api(p, "POST", `/clans/${freshTag()}/requests/withdraw`),
      "not_found",
    );
  });

  it("joining is rate limited by the mutation bucket (429)", async () => {
    const clan = await makeClan();
    const p = await player();
    await env.DB.prepare(
      `UPDATE users SET rl_tokens = 0, rl_at = ? WHERE id = ?`,
    )
      .bind(Date.now() + 60_000, p.id)
      .run();
    expect((await api(p, "POST", `/clans/${clan.tag}/join`)).status).toBe(429);
    expect(await clanOf(p)).toBeNull();
  });
});

describe("approve and deny", () => {
  it("a manager approves: member, and every other request of theirs is gone", async () => {
    const closed = await makeClan({ isOpen: false });
    const other = await makeClan({ isOpen: false });
    const officer = await addMember(closed, "officer");
    const p = await player();
    await api(p, "POST", `/clans/${closed.tag}/join`);
    await api(p, "POST", `/clans/${other.tag}/join`);
    expect((await act(officer, closed.tag, "requests/approve", p)).status).toBe(
      200,
    );
    expect(await roleOf(closed.tag, p)).toBe("member");
    expect(await requestTags(p)).toEqual([]);
  });

  it("a plain member cannot approve or deny (403)", async () => {
    const closed = await makeClan({ isOpen: false });
    const member = await addMember(closed);
    const p = await player();
    await api(p, "POST", `/clans/${closed.tag}/join`);
    expectError(
      await act(member, closed.tag, "requests/approve", p),
      "not_allowed",
    );
    expectError(
      await act(member, closed.tag, "requests/deny", p),
      "not_allowed",
    );
    expect(await requestTags(p)).toEqual([closed.tag]);
  });

  it("approving without a request is 404 no_request", async () => {
    const closed = await makeClan({ isOpen: false });
    const p = await player();
    expectError(
      await act(closed.leader, closed.tag, "requests/approve", p),
      "no_request",
    );
    expectError(
      await act(closed.leader, closed.tag, "requests/deny", p),
      "no_request",
    );
    expectError(
      await api(
        closed.leader,
        "POST",
        `/clans/${closed.tag}/requests/approve`,
        {
          targetPublicId: "nobody00000",
        },
      ),
      "player_not_found",
    );
  });

  it("approving a player who joined another clan meanwhile drops the request (409 target_in_clan)", async () => {
    const closed = await makeClan({ isOpen: false });
    const elsewhere = await makeClan();
    const p = await player();
    await api(p, "POST", `/clans/${closed.tag}/join`);
    // Joined elsewhere without the request cleanup (the store's race).
    await env.DB.prepare(
      `INSERT INTO clan_members (user_id, tag, role, joined_at) VALUES (?, ?, 'member', 1)`,
    )
      .bind(p.id, elsewhere.tag)
      .run();
    expectError(
      await act(closed.leader, closed.tag, "requests/approve", p),
      "target_in_clan",
    );
    expect(await requestTags(p)).toEqual([]);
    expect(await clanOf(p)).toBe(elsewhere.tag);
  });

  it("deny removes the request", async () => {
    const closed = await makeClan({ isOpen: false });
    const p = await player();
    await api(p, "POST", `/clans/${closed.tag}/join`);
    expect(
      (await act(closed.leader, closed.tag, "requests/deny", p)).status,
    ).toBe(200);
    expect(await requestTags(p)).toEqual([]);
    expect(await clanOf(p)).toBeNull();
  });
});

// --- Leave, kick ---------------------------------------------------------------------

describe("leave", () => {
  it("a member leaves; the leader cannot (409); a stranger is 403 not_member", async () => {
    const clan = await makeClan();
    const m = await addMember(clan);
    expect((await api(m, "POST", `/clans/${clan.tag}/leave`)).status).toBe(200);
    expect(await clanOf(m)).toBeNull();
    expectError(
      await api(clan.leader, "POST", `/clans/${clan.tag}/leave`),
      "leader_cannot_leave",
    );
    expectError(await api(m, "POST", `/clans/${clan.tag}/leave`), "not_member");
    expectError(
      await api(m, "POST", `/clans/${freshTag()}/leave`),
      "not_found",
    );
  });
});

describe("kick", () => {
  it("the leader kicks officers and members", async () => {
    const clan = await makeClan();
    const officer = await addMember(clan, "officer");
    const member = await addMember(clan);
    expect((await act(clan.leader, clan.tag, "kick", officer)).status).toBe(
      200,
    );
    expect((await act(clan.leader, clan.tag, "kick", member)).status).toBe(200);
    expect(await clanOf(officer)).toBeNull();
    expect(await clanOf(member)).toBeNull();
  });

  it("an officer kicks only plain members, never the leader or another officer", async () => {
    const clan = await makeClan();
    const officer = await addMember(clan, "officer");
    const officer2 = await addMember(clan, "officer");
    const member = await addMember(clan);
    expectError(await act(officer, clan.tag, "kick", officer2), "not_allowed");
    expectError(
      await act(officer, clan.tag, "kick", clan.leader),
      "not_allowed",
    );
    expect((await act(officer, clan.tag, "kick", member)).status).toBe(200);
    expect(await roleOf(clan.tag, officer2)).toBe("officer");
  });

  it("nobody kicks themselves, members kick nobody, outsiders are 404", async () => {
    const clan = await makeClan();
    const member = await addMember(clan);
    const member2 = await addMember(clan);
    const stranger = await player();
    expectError(
      await act(clan.leader, clan.tag, "kick", clan.leader),
      "not_allowed",
    );
    expectError(await act(member, clan.tag, "kick", member2), "not_allowed");
    expectError(
      await act(clan.leader, clan.tag, "kick", stranger),
      "target_not_member",
    );
  });
});

// --- Ban, unban ----------------------------------------------------------------------

describe("ban", () => {
  it("bans a member under the kick rules and removes the membership", async () => {
    const clan = await makeClan();
    const officer = await addMember(clan, "officer");
    const officer2 = await addMember(clan, "officer");
    const member = await addMember(clan);
    expectError(await act(officer, clan.tag, "ban", officer2), "not_allowed");
    expectError(
      await act(officer, clan.tag, "ban", clan.leader),
      "not_allowed",
    );
    expect(await isBanned(clan.tag, officer2)).toBe(false);
    expect((await act(officer, clan.tag, "ban", member)).status).toBe(200);
    expect(await clanOf(member)).toBeNull();
    expect(await isBanned(clan.tag, member)).toBe(true);
  });

  it("a manager bans a requester (request removed) or a stranger; a member cannot", async () => {
    const clan = await makeClan({ isOpen: false });
    const officer = await addMember(clan, "officer");
    const member = await addMember(clan);
    const requester = await player();
    const stranger = await player();
    await api(requester, "POST", `/clans/${clan.tag}/join`);
    expectError(await act(member, clan.tag, "ban", requester), "not_allowed");
    expect((await act(officer, clan.tag, "ban", requester)).status).toBe(200);
    expect(await requestTags(requester)).toEqual([]);
    expect((await act(officer, clan.tag, "ban", stranger)).status).toBe(200);
    expect(await isBanned(clan.tag, stranger)).toBe(true);
  });

  it("cannot ban yourself", async () => {
    const clan = await makeClan();
    expectError(
      await act(clan.leader, clan.tag, "ban", clan.leader),
      "not_allowed",
    );
    // A requester-style self ban (not a member) by an officer is refused too.
    const officer = await addMember(clan, "officer");
    expectError(await act(officer, clan.tag, "ban", officer), "not_allowed");
  });

  it("the reason is trimmed, cut to 200 and null when empty; a re-ban replaces it", async () => {
    const clan = await makeClan();
    const p = await player();
    await act(clan.leader, clan.tag, "ban", p, { reason: "   " });
    const row = () =>
      env.DB.prepare(
        `SELECT reason FROM clan_bans WHERE tag = ? AND user_id = ?`,
      )
        .bind(clan.tag, p.id)
        .first<{ reason: string | null }>();
    expect((await row())?.reason).toBeNull();
    await act(clan.leader, clan.tag, "ban", p, {
      reason: `  ${"r".repeat(250)}  `,
    });
    expect((await row())?.reason).toBe("r".repeat(200));
    expect(normalizeBanReason("  spam ")).toBe("spam");
    expect(normalizeBanReason(undefined)).toBeNull();
    const { results } = await env.DB.prepare(
      `SELECT 1 FROM clan_bans WHERE tag = ? AND user_id = ?`,
    )
      .bind(clan.tag, p.id)
      .all();
    expect(results).toHaveLength(1);
  });

  it("unban lets them back; unbanning twice is 404; members cannot unban", async () => {
    const clan = await makeClan();
    const member = await addMember(clan);
    const p = await player();
    await act(clan.leader, clan.tag, "ban", p);
    expectError(await act(member, clan.tag, "unban", p), "not_allowed");
    expect((await act(clan.leader, clan.tag, "unban", p)).status).toBe(200);
    expectError(await act(clan.leader, clan.tag, "unban", p), "not_banned");
    expect((await api(p, "POST", `/clans/${clan.tag}/join`)).body.status).toBe(
      "joined",
    );
  });
});

// --- Roles ---------------------------------------------------------------------------

describe("promote, demote, transfer", () => {
  it("only the leader promotes members and demotes officers", async () => {
    const clan = await makeClan();
    const officer = await addMember(clan, "officer");
    const member = await addMember(clan);
    expectError(await act(officer, clan.tag, "promote", member), "not_allowed");
    expect((await act(clan.leader, clan.tag, "promote", member)).status).toBe(
      200,
    );
    expect(await roleOf(clan.tag, member)).toBe("officer");
    expectError(
      await act(clan.leader, clan.tag, "promote", member),
      "not_allowed",
    );
    expect((await act(clan.leader, clan.tag, "demote", officer)).status).toBe(
      200,
    );
    expect(await roleOf(clan.tag, officer)).toBe("member");
    expectError(
      await act(clan.leader, clan.tag, "demote", officer),
      "not_allowed",
    );
    expectError(
      await act(clan.leader, clan.tag, "demote", clan.leader),
      "not_allowed",
    );
    expectError(
      await act(clan.leader, clan.tag, "promote", await player()),
      "target_not_member",
    );
  });

  it("transfer: the old leader becomes an officer and may then leave", async () => {
    const clan = await makeClan();
    const member = await addMember(clan);
    expect((await act(clan.leader, clan.tag, "transfer", member)).status).toBe(
      200,
    );
    expect(await roleOf(clan.tag, member)).toBe("leader");
    expect(await roleOf(clan.tag, clan.leader)).toBe("officer");
    const { results } = await env.DB.prepare(
      `SELECT user_id FROM clan_members WHERE tag = ? AND role = 'leader'`,
    )
      .bind(clan.tag)
      .all();
    expect(results).toHaveLength(1);
    expect(
      (await api(clan.leader, "POST", `/clans/${clan.tag}/leave`)).status,
    ).toBe(200);
  });

  it("transfer refusals: non-leader 403, self or non-member 404", async () => {
    const clan = await makeClan();
    const officer = await addMember(clan, "officer");
    expectError(
      await act(officer, clan.tag, "transfer", officer),
      "not_allowed",
    );
    expectError(
      await act(officer, clan.tag, "transfer", clan.leader),
      "not_allowed",
    );
    expectError(
      await act(clan.leader, clan.tag, "transfer", clan.leader),
      "target_not_member",
    );
    expectError(
      await act(clan.leader, clan.tag, "transfer", await player()),
      "target_not_member",
    );
    expect(await roleOf(clan.tag, clan.leader)).toBe("leader");
  });

  it("transfer needs a Verified target, so one Verified account cannot hand clans to alts", async () => {
    const clan = await makeClan();
    const u = await createUser();
    const alt = { ...u, token: await tokenFor(u) };
    await env.DB.prepare(
      `INSERT INTO clan_members (user_id, tag, role, joined_at) VALUES (?, ?, 'member', ?)`,
    )
      .bind(alt.id, clan.tag, Date.now())
      .run();
    expectError(
      await act(clan.leader, clan.tag, "transfer", alt),
      "target_not_verified",
    );
    expect(await roleOf(clan.tag, clan.leader)).toBe("leader");
    expect(await roleOf(clan.tag, alt)).toBe("member");
    // A verified member, then revoked: refused too.
    const member = await addMember(clan);
    await env.DB.prepare(
      `UPDATE account_verification SET status = 'revoked' WHERE user_id = ?`,
    )
      .bind(member.id)
      .run();
    expectError(
      await act(clan.leader, clan.tag, "transfer", member),
      "target_not_verified",
    );
    expect(await roleOf(clan.tag, clan.leader)).toBe("leader");
  });

  it("two racing transfers leave exactly one leader", async () => {
    const clan = await makeClan();
    const a = await addMember(clan);
    const b = await addMember(clan);
    const res = await Promise.all([
      act(clan.leader, clan.tag, "transfer", a),
      act(clan.leader, clan.tag, "transfer", b),
    ]);
    expect(res.filter((r) => r.status === 200)).toHaveLength(1);
    const { results } = await env.DB.prepare(
      `SELECT user_id FROM clan_members WHERE tag = ? AND role = 'leader'`,
    )
      .bind(clan.tag)
      .all();
    expect(results).toHaveLength(1);
  });
});

// --- Update, disband -----------------------------------------------------------------

describe("update", () => {
  it("managers change name, description, isOpen and the Discord link", async () => {
    const clan = await makeClan();
    const officer = await addMember(clan, "officer");
    const res = await api(officer, "PATCH", `/clans/${clan.tag}`, {
      name: " New Name ",
      description: " About ",
      isOpen: false,
      discordUrl: "https://discord.com/invite/abc-123",
    });
    expect(res.status).toBe(200);
    expect(ClanInfoSchema.parse(res.body)).toMatchObject({
      name: "New Name",
      description: "About",
      isOpen: false,
      discordUrl: "https://discord.gg/abc-123",
    });
    const cleared = await api(clan.leader, "PATCH", `/clans/${clan.tag}`, {
      discordUrl: "",
    });
    expect(cleared.body).toMatchObject({ discordUrl: null, name: "New Name" });
  });

  it("refusals: member 403, bad name/description 400, bad link 400 DISCORD_INVALID", async () => {
    const clan = await makeClan();
    const member = await addMember(clan);
    expectError(
      await api(member, "PATCH", `/clans/${clan.tag}`, { isOpen: false }),
      "not_allowed",
    );
    expectError(
      await api(clan.leader, "PATCH", `/clans/${clan.tag}`, { name: "x" }),
      "name_invalid",
    );
    expectError(
      await api(clan.leader, "PATCH", `/clans/${clan.tag}`, {
        description: "d".repeat(201),
      }),
      "description_too_long",
    );
    for (const discordUrl of [
      "https://evil.com/x",
      "https://discord.gg/a",
      "discord.gg/has space",
    ]) {
      const res = await api(clan.leader, "PATCH", `/clans/${clan.tag}`, {
        discordUrl,
      });
      // ClanApi.updateClan maps exactly this code.
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("DISCORD_INVALID");
    }
    expect(normalizeDiscordUrl("discord.gg/Wolves")).toBe(
      "https://discord.gg/Wolves",
    );
    expectError(
      await api(clan.leader, "PATCH", `/clans/${freshTag()}`, { isOpen: true }),
      "not_found",
    );
  });
});

describe("disband", () => {
  it("only the leader disbands; members, requests, bans and stats go; the tag is free again", async () => {
    const clan = await makeClan({ isOpen: false });
    const officer = await addMember(clan, "officer");
    const requester = await player();
    const banned = await player();
    await api(requester, "POST", `/clans/${clan.tag}/join`);
    await act(clan.leader, clan.tag, "ban", banned);
    await env.DB.prepare(
      `INSERT INTO clan_stats (tag, user_id, mode, wins, games) VALUES (?, ?, 'ffa', 1, 2)`,
    )
      .bind(clan.tag, officer.id)
      .run();
    expectError(
      await api(officer, "DELETE", `/clans/${clan.tag}`),
      "not_allowed",
    );
    expect(
      (await api(clan.leader, "DELETE", `/clans/${clan.tag}`)).status,
    ).toBe(204);
    for (const t of [
      "clan_members",
      "clan_requests",
      "clan_bans",
      "clan_stats",
    ]) {
      const { results } = await env.DB.prepare(
        `SELECT 1 FROM ${t} WHERE tag = ?`,
      )
        .bind(clan.tag)
        .all();
      expect(results, t).toHaveLength(0);
    }
    const tags = ReservedClanTagsResponseSchema.parse(
      (await api(null, "GET", "/reserved_clan_tags")).body,
    );
    expect(tags).not.toContain(clan.tag);
    expect(
      (await api(null, "GET", `/public/clan/${clan.tag}/exists`)).status,
    ).toBe(404);
    // Someone else may now take the tag.
    const again = await makeClan({ tag: clan.tag });
    expect(again.tag).toBe(clan.tag);
  });
});

// --- Reads ---------------------------------------------------------------------------

describe("reads", () => {
  it("/reserved_clan_tags lists every tag; /public/clan/:TAG/exists is 200/404", async () => {
    const a = await makeClan();
    const b = await makeClan({ isOpen: false });
    const res = await api(null, "GET", "/reserved_clan_tags");
    expect(res.status).toBe(200);
    const tags = ReservedClanTagsResponseSchema.parse(res.body);
    const { results } = await env.DB.prepare(
      `SELECT tag FROM clans ORDER BY tag`,
    ).all<{
      tag: string;
    }>();
    expect(tags).toEqual(results.map((r) => r.tag));
    expect(tags).toEqual(expect.arrayContaining([a.tag, b.tag]));
    expect(
      (await api(null, "GET", `/public/clan/${a.tag}/exists`)).status,
    ).toBe(200);
    expect(
      (await api(null, "GET", `/public/clan/${a.tag.toLowerCase()}/exists`))
        .status,
    ).toBe(200);
    expect(
      (await api(null, "GET", `/public/clan/${freshTag()}/exists`)).status,
    ).toBe(404);
  });

  it("GET /clans/:tag is public ClanInfo; unknown is 404", async () => {
    const clan = await makeClan();
    const res = await api(null, "GET", `/clans/${clan.tag.toLowerCase()}`);
    expect(res.status).toBe(200);
    expect(ClanInfoSchema.parse(res.body)).toMatchObject({
      tag: clan.tag,
      memberCount: 1,
    });
    expect((await api(null, "GET", `/clans/${freshTag()}`)).status).toBe(404);
  });

  it("GET /clans browses with search, open filter, sorting and paging", async () => {
    const marker = `Zq${Date.now() % 100000}`;
    const small = await makeClan({ name: `${marker} Alpha` });
    const big = await makeClan({ name: `${marker} Bravo`, isOpen: false });
    await addMember(big);
    await addMember(big);
    const res = await api(
      null,
      "GET",
      `/clans?search=${marker}&sortField=memberCount&sortOrder=DESC`,
    );
    expect(res.status).toBe(200);
    const parsed = ClanBrowseResponseSchema.parse(res.body);
    expect(parsed.total).toBe(2);
    expect(parsed.results.map((c) => c.tag)).toEqual([big.tag, small.tag]);
    expect(parsed.results[0].memberCount).toBe(3);
    expect(parsed.boostedBlock).toEqual([]);

    // Search default: alphabetical by name.
    const alpha = ClanBrowseResponseSchema.parse(
      (await api(null, "GET", `/clans?search=${marker.toLowerCase()}`)).body,
    );
    expect(alpha.results.map((c) => c.tag)).toEqual([small.tag, big.tag]);

    const openOnly = ClanBrowseResponseSchema.parse(
      (await api(null, "GET", `/clans?search=${marker}&open=true`)).body,
    );
    expect(openOnly.results.map((c) => c.tag)).toEqual([small.tag]);
    const invite = ClanBrowseResponseSchema.parse(
      (await api(null, "GET", `/clans?search=${marker}&open=false`)).body,
    );
    expect(invite.results.map((c) => c.tag)).toEqual([big.tag]);

    const page2 = ClanBrowseResponseSchema.parse(
      (
        await api(
          null,
          "GET",
          `/clans?search=${marker}&sortField=name&page=2&limit=1`,
        )
      ).body,
    );
    expect(page2).toMatchObject({ page: 2, limit: 1, total: 2 });
    expect(page2.results.map((c) => c.tag)).toEqual([big.tag]);

    // random / winScore / softBalance fall back to newest; limit caps at 50.
    for (const sortField of ["random", "winScore", "softBalance"]) {
      const r = ClanBrowseResponseSchema.parse(
        (
          await api(
            null,
            "GET",
            `/clans?search=${marker}&sortField=${sortField}`,
          )
        ).body,
      );
      expect(r.results.map((c) => c.tag)).toEqual([big.tag, small.tag]);
    }
    const all = ClanBrowseResponseSchema.parse(
      (await api(null, "GET", `/clans?limit=500`)).body,
    );
    expect(all.limit).toBe(50);
    // A one-character search is ignored (the client sends >= 2).
    const one = ClanBrowseResponseSchema.parse(
      (await api(null, "GET", `/clans?search=Z`)).body,
    );
    expect(one.total).toBe(all.total);
  });

  it("a huge page number is clamped to an empty page, not a 500", async () => {
    const clan = await makeClan();
    const leader = clan.leader;
    for (const path of [
      `/clans?page=1e20`,
      `/clans?page=${Number.MAX_SAFE_INTEGER}&limit=50`,
      `/clans/${clan.tag}/members?page=1e20`,
      `/clans/${clan.tag}/requests?page=1e20`,
      `/clans/${clan.tag}/bans?page=1e20`,
    ]) {
      const res = await api(leader, "GET", path);
      expect(res.status, path).toBe(200);
      expect(res.body.results, path).toEqual([]);
      expect(res.body.page, path).toBe(CLAN_PAGE_MAX);
    }
  });

  it("search treats % and _ literally", async () => {
    const res = ClanBrowseResponseSchema.parse(
      (await api(null, "GET", `/clans?search=%25%25`)).body,
    );
    expect(res.total).toBe(0);
  });

  it("members: members only, role order, stats, pendingRequests for managers only", async () => {
    const clan = await makeClan({ isOpen: false });
    const member = await addMember(clan);
    const officer = await addMember(clan, "officer");
    const requester = await player();
    await api(requester, "POST", `/clans/${clan.tag}/join`);
    await env.DB.prepare(
      `INSERT INTO clan_stats (tag, user_id, mode, wins, games) VALUES (?1, ?2, 'ffa', 3, 5), (?1, ?2, '1v1', 1, 4)`,
    )
      .bind(clan.tag, member.id)
      .run();

    expect(
      (await api(requester, "GET", `/clans/${clan.tag}/members`)).status,
    ).toBe(403);
    expect((await api(null, "GET", `/clans/${clan.tag}/members`)).status).toBe(
      401,
    );

    const asMember = ClanMembersResponseSchema.parse(
      (await api(member, "GET", `/clans/${clan.tag}/members`)).body,
    );
    expect(asMember.results.map((m) => m.publicId)).toEqual([
      clan.leader.publicId,
      officer.publicId,
      member.publicId,
    ]);
    expect(asMember.pendingRequests).toBe(0);
    const m = asMember.results[2];
    expect(m.username).toBe(member.username);
    expect(m.stats?.total).toEqual({ wins: 4, losses: 5 });
    expect(m.stats?.ffa).toEqual({ wins: 3, losses: 2 });
    expect(m.stats?.["1v1"]).toEqual({ wins: 1, losses: 3 });
    expect(m.stats?.ranked).toEqual({ wins: 1, losses: 3 });

    const asOfficer = ClanMembersResponseSchema.parse(
      (
        await api(
          officer,
          "GET",
          `/clans/${clan.tag}/members?sort=winsTotal&order=desc&limit=1`,
        )
      ).body,
    );
    expect(asOfficer.pendingRequests).toBe(1);
    expect(asOfficer.total).toBe(3);
    expect(asOfficer.results.map((x) => x.publicId)).toEqual([member.publicId]);

    const searched = ClanMembersResponseSchema.parse(
      (
        await api(
          officer,
          "GET",
          `/clans/${clan.tag}/members?search=${officer.username}`,
        )
      ).body,
    );
    expect(searched.results.map((x) => x.publicId)).toEqual([officer.publicId]);
  });

  it("requests and bans: managers only, parsed with their schemas", async () => {
    const clan = await makeClan({ isOpen: false });
    const member = await addMember(clan);
    const r1 = await player();
    const b1 = await player();
    await api(r1, "POST", `/clans/${clan.tag}/join`);
    await act(clan.leader, clan.tag, "ban", b1, { reason: "afk" });

    expect(
      (await api(member, "GET", `/clans/${clan.tag}/requests`)).status,
    ).toBe(403);
    expect((await api(member, "GET", `/clans/${clan.tag}/bans`)).status).toBe(
      403,
    );

    const reqs = ClanRequestsResponseSchema.parse(
      (await api(clan.leader, "GET", `/clans/${clan.tag}/requests`)).body,
    );
    expect(reqs.results).toEqual([
      {
        publicId: r1.publicId,
        username: r1.username,
        createdAt: expect.any(String),
      },
    ]);
    const bans = ClanBansResponseSchema.parse(
      (await api(clan.leader, "GET", `/clans/${clan.tag}/bans`)).body,
    );
    expect(bans.results).toEqual([
      {
        publicId: b1.publicId,
        username: b1.username,
        bannedBy: clan.leader.publicId,
        bannedByUsername: clan.leader.username,
        reason: "afk",
        createdAt: expect.any(String),
      },
    ]);
  });

  it("games: members only, from game_players, keyset paged, filtered", async () => {
    const clan = await makeClan();
    const member = await addMember(clan);
    const stranger = await player();
    const base = Date.now();
    const stmts: D1PreparedStatement[] = [];
    for (let i = 0; i < 23; i++) {
      const bucket = i % 2 === 0 ? "ffa" : "1v1";
      const gid = `g${clan.tag}${String(i).padStart(2, "0")}`;
      stmts.push(
        env.DB.prepare(
          `INSERT INTO games (game_id, bucket, ranked_type, map, private, started_at, duration_s,
             human_count, winner_json, stats_agreed, git_commit, ingested_at)
           VALUES (?, ?, ?, 'World', 0, ?, 600, 4, ?, 1, 'abc', ?)`,
        ).bind(
          gid,
          bucket,
          bucket === "1v1" ? "1v1" : null,
          base + i,
          i === 22 ? null : '["player","c1"]',
          base + i,
        ),
        env.DB.prepare(
          `INSERT INTO game_players (game_id, client_id, user_id, username, clan_tag, won)
           VALUES (?, 'c1', ?, 'Member', ?, ?)`,
        ).bind(gid, member.id, clan.tag, i % 3 === 0 ? 1 : 0),
        env.DB.prepare(
          `INSERT INTO game_players (game_id, client_id, user_id, username, clan_tag, won)
           VALUES (?, 'c2', NULL, 'Guest', NULL, 0)`,
        ).bind(gid),
      );
    }
    await env.DB.batch(stmts);

    expect(
      (await api(stranger, "GET", `/clans/${clan.tag}/games`)).status,
    ).toBe(403);
    const p1 = ClanGamesResponseSchema.parse(
      (await api(member, "GET", `/clans/${clan.tag}/games`)).body,
    );
    expect(p1.results).toHaveLength(20);
    expect(p1.results[0].gameId).toBe(`g${clan.tag}22`);
    expect(p1.results[0].result).toBe("incomplete");
    expect(p1.results[0].clanPlayers).toEqual([
      {
        publicId: member.publicId,
        username: "Member",
        verified: true,
        won: false,
      },
    ]);
    expect(p1.nextCursor).not.toBeNull();
    const p2 = ClanGamesResponseSchema.parse(
      (
        await api(
          member,
          "GET",
          `/clans/${clan.tag}/games?cursor=${p1.nextCursor}`,
        )
      ).body,
    );
    expect(p2.results.map((g) => g.gameId)).toEqual([
      `g${clan.tag}02`,
      `g${clan.tag}01`,
      `g${clan.tag}00`,
    ]);
    expect(p2.nextCursor).toBeNull();
    expect(p2.results[2].result).toBe("victory");

    const ranked = ClanGamesResponseSchema.parse(
      (await api(member, "GET", `/clans/${clan.tag}/games?filter=ranked`)).body,
    );
    expect(ranked.results).toHaveLength(11);
    expect(ranked.results.every((g) => g.rankedType === "1v1")).toBe(true);
    expect(
      (await api(member, "GET", `/clans/${clan.tag}/games?cursor=nope`)).status,
    ).toBe(400);
    expect(decodeCursor(encodeCursor(5, "abc"))).toEqual([5, "abc"]);
  });

  it("userClanState feeds UserMeResponse.player.clans / clanRequests", async () => {
    const clan = await makeClan();
    const closed = await makeClan({ isOpen: false });
    const p = await player();
    await api(p, "POST", `/clans/${closed.tag}/join`);
    expect(await userClanState(env.DB, p.id)).toMatchObject({
      clans: [],
      clanRequests: [{ tag: closed.tag, name: `Clan ${closed.tag}` }],
    });
    const state = await userClanState(env.DB, clan.leader.id);
    const me = UserMeResponseSchema.parse({
      user: {},
      player: {
        publicId: clan.leader.publicId,
        adfree: true,
        canCreatePublicLobbies: false,
        friends: [],
        subscription: null,
        flares: [],
        achievements: { singleplayerMap: [] },
        ...state,
      },
    });
    expect(me.player.clans).toEqual([
      expect.objectContaining({
        tag: clan.tag,
        role: "leader",
        memberCount: 1,
      }),
    ]);
  });

  it("memberStats maps buckets onto ClanMemberStats", () => {
    const s = memberStats([
      { mode: "team", wins: 2, games: 3 },
      { mode: "hvn", wins: 1, games: 1 },
      { mode: "clanwars", wins: 0, games: 2 },
    ]);
    expect(s.total).toEqual({ wins: 3, losses: 3 });
    expect(s.team).toEqual({ wins: 2, losses: 1 });
    expect(s.hvn).toEqual({ wins: 1, losses: 0 });
    expect(s.ranked).toEqual({ wins: 0, losses: 2 });
    expect(s.duos).toEqual({ wins: 0, losses: 0 });
  });

  it("donations, funds and boosts have no route (404)", async () => {
    const clan = await makeClan();
    for (const p of ["donate", "fund_transfers", "donations", "boost"]) {
      expect(
        (await api(clan.leader, "POST", `/clans/${clan.tag}/${p}`)).status,
      ).toBe(404);
    }
  });
});
