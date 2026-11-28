// Adapts TestClanStore to the response shapes ClanApi returns, so the clan UI
// runs unchanged against it. Dev builds only (see ClanTestMode).
import type {
  ClanBansResponse,
  ClanBrowseFilter,
  ClanBrowseResponse,
  ClanBrowseSort,
  ClanInfo,
  ClanMember,
  ClanMembersResponse,
  ClanRequestsResponse,
} from "@openfront/shared/ClanApiSchemas";
import {
  type TestClan,
  type TestClanRole,
  type TestResult,
  testClanStore,
} from "./TestClanStore";

const ROLE_ORDER: Record<TestClanRole, number> = {
  leader: 0,
  officer: 1,
  member: 2,
};

function toInfo(c: TestClan): ClanInfo {
  return {
    tag: c.tag,
    name: c.name,
    description: c.description,
    discordUrl: null,
    isOpen: c.isOpen,
    createdAt: c.createdAt,
    memberCount: c.members.length,
    boosted: false,
    boostEndsAt: null,
  };
}

function page<T>(items: T[], pageNo: number, limit: number) {
  const start = (Math.max(1, pageNo) - 1) * limit;
  return items.slice(start, start + limit);
}

function asOk(r: TestResult): true | { error: string } {
  return r === true ? true : { error: r.error };
}

export function testFetchClans(
  search: string | undefined,
  pageNo: number,
  limit: number,
  sort: ClanBrowseSort,
  filter: ClanBrowseFilter,
): ClanBrowseResponse {
  const store = testClanStore();
  let clans = store.allClans();
  const q = search?.trim().toLowerCase();
  if (q && q.length >= 2) {
    clans = clans.filter(
      (c) =>
        c.tag.toLowerCase().includes(q) || c.name.toLowerCase().includes(q),
    );
  }
  if (filter === "open") clans = clans.filter((c) => c.isOpen);
  if (filter === "inviteOnly") clans = clans.filter((c) => !c.isOpen);
  clans.sort((a, b) => {
    if (sort === "memberCount") return b.members.length - a.members.length;
    if (sort === "createdAt") return a.createdAt.localeCompare(b.createdAt);
    // "random", win score and balance sorts have no test data: fall back to
    // newest first, so a clan you just made is easy to find.
    if (sort !== "name") return b.createdAt.localeCompare(a.createdAt);
    return a.name.localeCompare(b.name);
  });
  return {
    results: page(clans, pageNo, limit).map(toInfo),
    total: clans.length,
    page: pageNo,
    limit,
    boostedBlock: [],
  };
}

export function testFetchClanDetail(tag: string): ClanInfo | false {
  const c = testClanStore().clan(tag);
  return c ? toInfo(c) : false;
}

export function testFetchClanMembers(
  tag: string,
  pageNo: number,
  limit: number,
  search?: string,
): ClanMembersResponse | false {
  const store = testClanStore();
  const c = store.clan(tag);
  if (!c) return false;
  const me = store.activePlayer().publicId;
  // Members only, like the real endpoint.
  const myRole = store.roleIn(c, me);
  if (!myRole) return false;
  const q = search?.trim().toLowerCase();
  const members: ClanMember[] = [...c.members]
    .sort(
      (a, b) =>
        ROLE_ORDER[a.role] - ROLE_ORDER[b.role] ||
        a.joinedAt.localeCompare(b.joinedAt),
    )
    .map((m) => ({
      role: m.role,
      joinedAt: m.joinedAt,
      publicId: m.publicId,
      username: store.usernameOf(m.publicId),
    }))
    .filter((m) => !q || (m.username ?? m.publicId).toLowerCase().includes(q));
  return {
    results: page(members, pageNo, limit),
    total: members.length,
    page: pageNo,
    limit,
    pendingRequests:
      myRole === "leader" || myRole === "officer" ? c.requests.length : 0,
  };
}

export function testFetchClanRequests(
  tag: string,
  pageNo: number,
  limit: number,
): ClanRequestsResponse | false {
  const store = testClanStore();
  const c = store.clan(tag);
  if (!c) return false;
  const role = store.roleIn(c, store.activePlayer().publicId);
  if (role !== "leader" && role !== "officer") return false;
  const results = c.requests.map((r) => ({
    publicId: r.publicId,
    username: store.usernameOf(r.publicId),
    createdAt: r.createdAt,
  }));
  return {
    results: page(results, pageNo, limit),
    total: results.length,
    page: pageNo,
    limit,
  };
}

export function testFetchClanBans(
  tag: string,
  pageNo: number,
  limit: number,
): ClanBansResponse | false {
  const store = testClanStore();
  const c = store.clan(tag);
  if (!c) return false;
  const role = store.roleIn(c, store.activePlayer().publicId);
  if (role !== "leader" && role !== "officer") return false;
  const results = c.bans.map((b) => ({
    publicId: b.publicId,
    username: store.usernameOf(b.publicId),
    bannedBy: b.bannedBy,
    bannedByUsername: store.usernameOf(b.bannedBy),
    reason: b.reason,
    createdAt: b.createdAt,
  }));
  return {
    results: page(results, pageNo, limit),
    total: results.length,
    page: pageNo,
    limit,
  };
}

export function testJoinClan(
  tag: string,
): { status: "joined" | "requested" } | { error: string } {
  const r = testClanStore().join(tag);
  return "error" in r ? { error: r.error } : r;
}

export function testCreateClan(input: {
  tag: string;
  name: string;
  description: string;
  isOpen: boolean;
}): ClanInfo | { error: string } {
  const r = testClanStore().createClan(input);
  return "error" in r ? { error: r.error } : toInfo(r);
}

export function testUpdateClan(
  tag: string,
  patch: { name?: string; description?: string; isOpen?: boolean },
): ClanInfo | { error: string } {
  const r = testClanStore().update(tag, patch);
  return "error" in r ? { error: r.error } : toInfo(r);
}

export const testLeaveClan = (tag: string) => asOk(testClanStore().leave(tag));
export const testDisbandClan = (tag: string) =>
  asOk(testClanStore().disband(tag));
export const testWithdrawRequest = (tag: string) =>
  asOk(testClanStore().withdraw(tag));
export const testApproveRequest = (tag: string, id: string) =>
  asOk(testClanStore().approve(tag, id));
export const testDenyRequest = (tag: string, id: string) =>
  asOk(testClanStore().deny(tag, id));
export const testBan = (tag: string, id: string, reason?: string) =>
  asOk(testClanStore().ban(tag, id, reason));
export const testUnban = (tag: string, id: string) =>
  asOk(testClanStore().unban(tag, id));

export function testMemberAction(
  tag: string,
  id: string,
  action: string,
): true | { error: string } {
  const store = testClanStore();
  switch (action) {
    case "kick":
      return asOk(store.kick(tag, id));
    case "promote":
      return asOk(store.promote(tag, id));
    case "demote":
      return asOk(store.demote(tag, id));
    case "transfer":
      return asOk(store.transferLeadership(tag, id));
    default:
      return { error: "clan_modal.error_failed" };
  }
}

// What the active test player's "my clans" looks like, in the shape the clan
// modal and the tag picker read from /users/@me.
export function testMyClanState(): {
  publicId: string;
  clans: {
    tag: string;
    name: string;
    role: TestClanRole;
    memberCount: number;
  }[];
  requests: { tag: string; name: string; createdAt: string }[];
} {
  const store = testClanStore();
  const me = store.activePlayer().publicId;
  const mine = store.clanOf(me);
  return {
    publicId: me,
    clans: mine
      ? [
          {
            tag: mine.tag,
            name: mine.name,
            role: store.roleIn(mine, me) ?? "member",
            memberCount: mine.members.length,
          },
        ]
      : [],
    requests: store.pendingRequestsOf(me).map((r) => ({
      tag: r.clan.tag,
      name: r.clan.name,
      createdAt: r.createdAt,
    })),
  };
}
