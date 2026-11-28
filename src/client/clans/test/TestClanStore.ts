// In-memory clan backend for dev builds ("test clans"). Nothing is saved: the
// store lives in this tab's memory and resets on reload. It enforces the rules
// a real clan server would, so the clan UI can be exercised end to end before
// accounts and saved clans exist. ClanApi routes to it in dev only (see
// ClanTestMode); production never touches it.

export type TestClanRole = "leader" | "officer" | "member";

export interface TestPlayer {
  publicId: string;
  username: string;
  // Offered in the test player switcher. Seeded background members are not.
  switchable: boolean;
}

export interface TestClanMember {
  publicId: string;
  role: TestClanRole;
  joinedAt: string;
}

export interface TestJoinRequest {
  publicId: string;
  createdAt: string;
}

export interface TestClanBan {
  publicId: string;
  bannedBy: string;
  reason: string | null;
  createdAt: string;
}

export interface TestClan {
  tag: string;
  name: string;
  description: string;
  createdAt: string;
  isOpen: boolean;
  members: TestClanMember[];
  requests: TestJoinRequest[];
  bans: TestClanBan[];
}

// Translation keys for every refusal, so callers can show them directly.
export type TestClanError =
  | "test_clans.error_tag_invalid"
  | "test_clans.error_tag_taken"
  | "test_clans.error_name_invalid"
  | "test_clans.error_description_too_long"
  | "test_clans.error_already_in_clan"
  | "test_clans.error_not_found"
  | "test_clans.error_not_allowed"
  | "test_clans.error_not_member"
  | "test_clans.error_leader_cannot_leave"
  | "test_clans.error_target_in_clan"
  | "test_clans.error_no_request"
  | "clan_modal.error_request_pending"
  | "clan_modal.error_already_member"
  | "clan_modal.error_banned";

export type TestResult<T = true> = T | { error: TestClanError };

export const TEST_CLAN_TAG_RE = /^[a-zA-Z0-9]{2,5}$/;
export const TEST_CLAN_NAME_MIN = 2;
export const TEST_CLAN_NAME_MAX = 35;
export const TEST_CLAN_DESCRIPTION_MAX = 200;

// Fired on document after every change, so components showing clan state
// (the clan modal, the identity row's tag picker) can re-read it.
export const TEST_CLANS_CHANGED_EVENT = "test-clans-changed";

const YOU_ID = "test-you";

function err(error: TestClanError): { error: TestClanError } {
  return { error };
}

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

export class TestClanStore {
  private players: TestPlayer[] = [];
  private clans = new Map<string, TestClan>();
  private activeId = YOU_ID;
  private nextPlayerNumber = 1;

  constructor(seed = true) {
    if (seed) this.seed();
  }

  // ---------- players ----------

  listSwitchablePlayers(): TestPlayer[] {
    return this.players.filter((p) => p.switchable);
  }

  player(publicId: string): TestPlayer | undefined {
    return this.players.find((p) => p.publicId === publicId);
  }

  activePlayer(): TestPlayer {
    return this.player(this.activeId) ?? this.players[0];
  }

  setActivePlayer(publicId: string): boolean {
    const p = this.player(publicId);
    if (!p || !p.switchable) return false;
    this.activeId = publicId;
    this.changed();
    return true;
  }

  addTestPlayer(): TestPlayer {
    let username: string;
    do {
      username = `TestPlayer${this.nextPlayerNumber++}`;
    } while (this.players.some((p) => p.username === username));
    const p: TestPlayer = {
      publicId: `test-player-${username.toLowerCase()}`,
      username,
      switchable: true,
    };
    this.players.push(p);
    this.activeId = p.publicId;
    this.changed();
    return p;
  }

  // ---------- reads ----------

  allClans(): TestClan[] {
    return [...this.clans.values()];
  }

  clan(tag: string): TestClan | undefined {
    return this.clans.get(tag.toUpperCase());
  }

  // The clan a player belongs to (at most one).
  clanOf(publicId: string): TestClan | undefined {
    return this.allClans().find((c) =>
      c.members.some((m) => m.publicId === publicId),
    );
  }

  roleIn(clan: TestClan, publicId: string): TestClanRole | null {
    return clan.members.find((m) => m.publicId === publicId)?.role ?? null;
  }

  pendingRequestsOf(publicId: string): { clan: TestClan; createdAt: string }[] {
    const out: { clan: TestClan; createdAt: string }[] = [];
    for (const c of this.clans.values()) {
      const r = c.requests.find((q) => q.publicId === publicId);
      if (r) out.push({ clan: c, createdAt: r.createdAt });
    }
    return out;
  }

  usernameOf(publicId: string): string | null {
    return this.player(publicId)?.username ?? null;
  }

  // ---------- writes (acting as the active test player) ----------

  createClan(input: {
    tag: string;
    name: string;
    description?: string;
    isOpen: boolean;
  }): TestResult<TestClan> {
    const me = this.activeId;
    const tag = input.tag.trim();
    const name = input.name.trim();
    const description = (input.description ?? "").trim();
    if (!TEST_CLAN_TAG_RE.test(tag)) return err("test_clans.error_tag_invalid");
    if (name.length < TEST_CLAN_NAME_MIN || name.length > TEST_CLAN_NAME_MAX) {
      return err("test_clans.error_name_invalid");
    }
    if (description.length > TEST_CLAN_DESCRIPTION_MAX) {
      return err("test_clans.error_description_too_long");
    }
    if (this.clan(tag)) return err("test_clans.error_tag_taken");
    if (this.clanOf(me)) return err("test_clans.error_already_in_clan");
    const now = new Date().toISOString();
    const clan: TestClan = {
      tag: tag.toUpperCase(),
      name,
      description,
      createdAt: now,
      isOpen: input.isOpen,
      members: [{ publicId: me, role: "leader", joinedAt: now }],
      requests: [],
      bans: [],
    };
    this.clans.set(clan.tag, clan);
    this.clearRequestsOf(me);
    this.changed();
    return clan;
  }

  join(tag: string): TestResult<{ status: "joined" | "requested" }> {
    const me = this.activeId;
    const clan = this.clan(tag);
    if (!clan) return err("test_clans.error_not_found");
    if (this.roleIn(clan, me)) return err("clan_modal.error_already_member");
    if (this.clanOf(me)) return err("test_clans.error_already_in_clan");
    if (clan.bans.some((b) => b.publicId === me)) {
      return err("clan_modal.error_banned");
    }
    if (clan.isOpen) {
      this.addMember(clan, me);
      this.changed();
      return { status: "joined" };
    }
    if (clan.requests.some((r) => r.publicId === me)) {
      return err("clan_modal.error_request_pending");
    }
    clan.requests.push({ publicId: me, createdAt: new Date().toISOString() });
    this.changed();
    return { status: "requested" };
  }

  withdraw(tag: string): TestResult {
    const clan = this.clan(tag);
    if (!clan) return err("test_clans.error_not_found");
    const before = clan.requests.length;
    clan.requests = clan.requests.filter((r) => r.publicId !== this.activeId);
    if (clan.requests.length === before)
      return err("test_clans.error_no_request");
    this.changed();
    return true;
  }

  approve(tag: string, target: string): TestResult {
    const clan = this.managed(tag);
    if ("error" in clan) return clan;
    if (!clan.requests.some((r) => r.publicId === target)) {
      return err("test_clans.error_no_request");
    }
    if (this.clanOf(target)) {
      // They joined somewhere else meanwhile: the request is void.
      clan.requests = clan.requests.filter((r) => r.publicId !== target);
      this.changed();
      return err("test_clans.error_target_in_clan");
    }
    this.addMember(clan, target);
    this.changed();
    return true;
  }

  deny(tag: string, target: string): TestResult {
    const clan = this.managed(tag);
    if ("error" in clan) return clan;
    const before = clan.requests.length;
    clan.requests = clan.requests.filter((r) => r.publicId !== target);
    if (clan.requests.length === before)
      return err("test_clans.error_no_request");
    this.changed();
    return true;
  }

  leave(tag: string): TestResult {
    const clan = this.clan(tag);
    if (!clan) return err("test_clans.error_not_found");
    const role = this.roleIn(clan, this.activeId);
    if (!role) return err("test_clans.error_not_member");
    if (role === "leader") return err("test_clans.error_leader_cannot_leave");
    clan.members = clan.members.filter((m) => m.publicId !== this.activeId);
    this.changed();
    return true;
  }

  kick(tag: string, target: string): TestResult {
    const clan = this.moderatable(tag, target);
    if ("error" in clan) return clan;
    clan.members = clan.members.filter((m) => m.publicId !== target);
    this.changed();
    return true;
  }

  ban(tag: string, target: string, reason?: string): TestResult {
    reason = reason?.trim() ? reason : undefined;
    const clan = this.clan(tag);
    if (!clan) return err("test_clans.error_not_found");
    // A member is banned under the kick rules; anyone else (a requester, say)
    // only needs a manager.
    const check = this.roleIn(clan, target)
      ? this.moderatable(tag, target)
      : this.managed(tag);
    if ("error" in check) return check;
    if (target === this.activeId) return err("test_clans.error_not_allowed");
    clan.members = clan.members.filter((m) => m.publicId !== target);
    clan.requests = clan.requests.filter((r) => r.publicId !== target);
    clan.bans = clan.bans.filter((b) => b.publicId !== target);
    clan.bans.push({
      publicId: target,
      bannedBy: this.activeId,
      // An empty reason is no reason.
      reason: reason?.trim().slice(0, 200) ?? null,
      createdAt: new Date().toISOString(),
    });
    this.changed();
    return true;
  }

  unban(tag: string, target: string): TestResult {
    const clan = this.managed(tag);
    if ("error" in clan) return clan;
    const before = clan.bans.length;
    clan.bans = clan.bans.filter((b) => b.publicId !== target);
    if (clan.bans.length === before) return err("test_clans.error_not_found");
    this.changed();
    return true;
  }

  promote(tag: string, target: string): TestResult {
    return this.setRole(tag, target, "member", "officer");
  }

  demote(tag: string, target: string): TestResult {
    return this.setRole(tag, target, "officer", "member");
  }

  transferLeadership(tag: string, target: string): TestResult {
    const clan = this.clan(tag);
    if (!clan) return err("test_clans.error_not_found");
    if (this.roleIn(clan, this.activeId) !== "leader") {
      return err("test_clans.error_not_allowed");
    }
    const next = clan.members.find((m) => m.publicId === target);
    if (!next || target === this.activeId) {
      return err("test_clans.error_not_member");
    }
    for (const m of clan.members) {
      if (m.publicId === this.activeId) m.role = "officer";
    }
    next.role = "leader";
    this.changed();
    return true;
  }

  update(
    tag: string,
    patch: { name?: string; description?: string; isOpen?: boolean },
  ): TestResult<TestClan> {
    const clan = this.managed(tag);
    if ("error" in clan) return clan;
    const name = patch.name?.trim();
    const description = patch.description?.trim();
    if (
      name !== undefined &&
      (name.length < TEST_CLAN_NAME_MIN || name.length > TEST_CLAN_NAME_MAX)
    ) {
      return err("test_clans.error_name_invalid");
    }
    if (
      description !== undefined &&
      description.length > TEST_CLAN_DESCRIPTION_MAX
    ) {
      return err("test_clans.error_description_too_long");
    }
    if (name !== undefined) clan.name = name;
    if (description !== undefined) clan.description = description;
    if (patch.isOpen !== undefined) clan.isOpen = patch.isOpen;
    this.changed();
    return clan;
  }

  disband(tag: string): TestResult {
    const clan = this.clan(tag);
    if (!clan) return err("test_clans.error_not_found");
    if (this.roleIn(clan, this.activeId) !== "leader") {
      return err("test_clans.error_not_allowed");
    }
    this.clans.delete(clan.tag);
    this.changed();
    return true;
  }

  // ---------- helpers ----------

  // The clan, if the active player may manage it (leader or officer).
  private managed(tag: string): TestResult<TestClan> {
    const clan = this.clan(tag);
    if (!clan) return err("test_clans.error_not_found");
    const role = this.roleIn(clan, this.activeId);
    if (role !== "leader" && role !== "officer") {
      return err("test_clans.error_not_allowed");
    }
    return clan;
  }

  // The clan, if the active player may kick `target`: a leader kicks anyone
  // but themselves, an officer only plain members.
  private moderatable(tag: string, target: string): TestResult<TestClan> {
    const clan = this.managed(tag);
    if ("error" in clan) return clan;
    const mine = this.roleIn(clan, this.activeId);
    const theirs = this.roleIn(clan, target);
    if (!theirs) return err("test_clans.error_not_member");
    if (target === this.activeId || theirs === "leader") {
      return err("test_clans.error_not_allowed");
    }
    if (mine === "officer" && theirs !== "member") {
      return err("test_clans.error_not_allowed");
    }
    return clan;
  }

  private setRole(
    tag: string,
    target: string,
    from: TestClanRole,
    to: TestClanRole,
  ): TestResult {
    const clan = this.clan(tag);
    if (!clan) return err("test_clans.error_not_found");
    if (this.roleIn(clan, this.activeId) !== "leader") {
      return err("test_clans.error_not_allowed");
    }
    const m = clan.members.find((x) => x.publicId === target);
    if (!m) return err("test_clans.error_not_member");
    if (m.role !== from) return err("test_clans.error_not_allowed");
    m.role = to;
    this.changed();
    return true;
  }

  // Joining one clan voids every other pending application (one clan per
  // player).
  private addMember(clan: TestClan, publicId: string) {
    clan.members.push({
      publicId,
      role: "member",
      joinedAt: new Date().toISOString(),
    });
    this.clearRequestsOf(publicId);
  }

  private clearRequestsOf(publicId: string) {
    for (const c of this.clans.values()) {
      c.requests = c.requests.filter((r) => r.publicId !== publicId);
    }
  }

  private changed() {
    if (typeof document === "undefined") return;
    document.dispatchEvent(new CustomEvent(TEST_CLANS_CHANGED_EVENT));
  }

  private seed() {
    const add = (username: string, switchable: boolean) => {
      const id = username === "You" ? YOU_ID : `test-${username.toLowerCase()}`;
      this.players.push({ publicId: id, username, switchable });
      return id;
    };
    add("You", true);
    add("TestAlly", true);
    const rookie = add("TestRookie", true);
    const rival = add("TestRival", true);
    const ironFox = add("IronFox", false);
    const kestrel = add("Kestrel", false);
    const northWind = add("NorthWind", false);
    const quill = add("Quill", false);
    const marlin = add("Marlin", false);
    const tide = add("Tidewalker", false);
    const coral = add("Coral", false);

    const clan = (
      tag: string,
      name: string,
      description: string,
      isOpen: boolean,
      age: number,
      members: [string, TestClanRole][],
      requests: string[] = [],
    ) => {
      this.clans.set(tag, {
        tag,
        name,
        description,
        createdAt: daysAgo(age),
        isOpen,
        members: members.map(([publicId, role], i) => ({
          publicId,
          role,
          joinedAt: daysAgo(age - i),
        })),
        requests: requests.map((publicId) => ({
          publicId,
          createdAt: daysAgo(1),
        })),
        bans: [],
      });
    };
    clan(
      "WOLF",
      "Grey Wolves",
      "Open pack for anyone who likes fast team games.",
      true,
      40,
      [
        [rival, "leader"],
        [ironFox, "officer"],
        [kestrel, "member"],
      ],
    );
    clan(
      "ATLS",
      "Atlas Company",
      "Invite only. Ask nicely and play nicer.",
      false,
      25,
      [
        [northWind, "leader"],
        [quill, "member"],
      ],
      [rookie],
    );
    clan(
      "SEA",
      "Sea Lions",
      "Naval main clan. Warships before breakfast.",
      true,
      12,
      [
        [marlin, "leader"],
        [tide, "officer"],
        [coral, "member"],
      ],
    );
  }
}

// The one store the dev client uses, created on first use.
let instance: TestClanStore | null = null;
export function testClanStore(): TestClanStore {
  instance ??= new TestClanStore();
  return instance;
}
