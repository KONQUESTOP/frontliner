// UserInbox v2 (round 2): presence (D1 mirror, fan-out to online friends
// only), friend frames, held party invites (in a game / offline, expiry, one
// per sender, the cap) and the round-1 hello.

import {
  MAX_HELD_INVITES,
  PartyCloseCode,
} from "@openfront/shared/party/PartySchemas";
import {
  env,
  listDurableObjectIds,
  runDurableObjectAlarm,
  runInDurableObject,
} from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { userInboxStub } from "../src/core/contracts";
import {
  aggregateStatus,
  HELD_KEY,
  type HeldInvite,
  PRESENCE_KEY,
  PRESENCE_RETRY_MS,
  STATUS_FRAME_BURST,
  type StoredPresence,
  UserInbox,
} from "../src/party/UserInbox";
import {
  befriend,
  closeInboxes,
  inboxActivities,
  inboxReady,
  openInbox,
  presenceRow,
  waitPresence,
} from "./friendsHelpers";
import { sleep, waitUntil } from "./gameClient";
import { createUser, type TestUser } from "./helpers";

vi.setConfig({ testTimeout: 60_000 });

afterEach(async () => {
  closeInboxes();
  await sleep(50);
});

let n = 0;
const invite = (from: string, partyId?: string) => ({
  partyId: partyId ?? `P${String(++n).padStart(15, "0")}`,
  fromName: `name-${from}`,
  fromPublicId: from,
  at: Date.now(),
});

async function inboxExists(u: TestUser): Promise<boolean> {
  const id = env.USER_INBOX.idFromName(u.publicId).toString();
  return (await listDurableObjectIds(env.USER_INBOX)).some(
    (i) => i.toString() === id,
  );
}

function held(u: TestUser): Promise<HeldInvite[] | undefined> {
  return runInDurableObject(userInboxStub(env, u.publicId), (_i, st) =>
    st.storage.get<HeldInvite[]>(HELD_KEY),
  );
}

describe("aggregateStatus", () => {
  it("is online with any menu tab, in_game with only games, else offline", () => {
    expect(aggregateStatus(["game", "menu"])).toBe("online");
    expect(aggregateStatus(["game", "game"])).toBe("in_game");
    expect(aggregateStatus([])).toBe("offline");
  });
});

describe("presence", () => {
  it("mirrors hello, status and close into D1", async () => {
    const a = await createUser();
    const s = await openInbox(a, "menu");
    await waitPresence(a, "online");
    s.status("game");
    await waitPresence(a, "in_game");
    s.status("menu");
    await waitPresence(a, "online");
    // A second tab in a game keeps the account online while one is on the menu.
    const g = await openInbox(a, "game");
    await inboxReady(a, "game", 2);
    expect(await presenceRow(a)).toBe("online");
    s.close();
    await waitPresence(a, "in_game");
    g.close();
    await waitPresence(a, null);
    const stored = await runInDurableObject(
      userInboxStub(env, a.publicId),
      (_i, st) => st.storage.get<StoredPresence>(PRESENCE_KEY),
    );
    expect(stored?.status).toBe("offline");
  });

  it("counts a round-1 hello without status as menu", async () => {
    const a = await createUser();
    await openInbox(a);
    await inboxReady(a, "menu");
    await waitPresence(a, "online");
    expect(await inboxActivities(a)).toEqual(["menu"]);
  });

  it("closes a malformed frame with 4400", async () => {
    const a = await createUser();
    const s = await openInbox(a, "menu");
    await inboxReady(a);
    s.sendRaw(JSON.stringify({ type: "status", status: "dance" }));
    await waitUntil(() => s.closed(), 10_000, "close");
    expect(s.closed()).toBe(4400);
  });

  it("pushes a change to online friends only; an offline friend's inbox is never created", async () => {
    const [a, b, off] = await Promise.all([
      createUser(),
      createUser(),
      createUser(),
    ]);
    await befriend(a, b);
    await befriend(a, off);
    const sb = await openInbox(b, "menu");
    await waitPresence(b, "online");
    const sa = await openInbox(a, "menu");
    const on = await sb.waitFor("presence");
    expect(on.update).toMatchObject({ publicId: a.publicId, status: "online" });
    sa.status("game");
    const ig = await sb.waitFor(
      "presence",
      (p) => p.update.status === "in_game",
    );
    expect(ig.update.publicId).toBe(a.publicId);
    sa.close();
    await sb.waitFor("presence", (p) => p.update.status === "offline");
    // A heartbeat with an unchanged status sends nothing.
    const before = sb.of("presence").length;
    const sa2 = await openInbox(a, "menu");
    await sb.waitFor(
      "presence",
      (p) => p.update.status === "online" && sb.of("presence").length > before,
    );
    const count = sb.of("presence").length;
    sa2.status("menu");
    await sleep(300);
    expect(sb.of("presence")).toHaveLength(count);
    expect(await inboxExists(off)).toBe(false);
  });

  it("coalesces a burst of status flips into one write, the last status winning", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    await befriend(a, b);
    const sb = await openInbox(b, "menu");
    await waitPresence(b, "online");
    const sa = await openInbox(a, "menu");
    await sb.waitFor("presence", (p) => p.update.publicId === a.publicId);
    const before = sb.of("presence").length;
    // 8 flips at once (under the frame bucket), ending in a game.
    for (let i = 0; i < 8; i++) sa.status(i % 2 === 0 ? "game" : "menu");
    sa.status("game");
    await waitPresence(a, "in_game");
    await sleep(500);
    const after = sb.of("presence").slice(before);
    expect(after.map((p) => p.update.status)).toEqual(["in_game"]);
    const stored = await runInDurableObject(
      userInboxStub(env, a.publicId),
      (_i, st) => st.storage.get<StoredPresence>(PRESENCE_KEY),
    );
    expect(stored?.status).toBe("in_game");
    expect(stored?.hourWrites).toBe(2);
  });

  it("keeps the row through a reload (the offline grace)", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    await befriend(a, b);
    const sb = await openInbox(b, "menu");
    await waitPresence(b, "online");
    const sa = await openInbox(a, "menu");
    await waitPresence(a, "online");
    await sleep(3_100); // past the min interval: only the grace holds it
    const before = sb.of("presence").length;
    sa.close();
    await sleep(300);
    await openInbox(a, "menu");
    await inboxReady(a);
    await sleep(6_000);
    expect(await presenceRow(a)).toBe("online");
    expect(sb.of("presence").slice(before)).toEqual([]);
  });

  it(`closes a socket past ${STATUS_FRAME_BURST} status frames with 4429`, async () => {
    const a = await createUser();
    const s = await openInbox(a, "menu");
    await inboxReady(a);
    for (let i = 0; i <= STATUS_FRAME_BURST; i++) {
      s.status(i % 2 === 0 ? "game" : "menu");
    }
    await waitUntil(() => s.closed(), 10_000, "close");
    expect(s.closed()).toBe(PartyCloseCode.RateLimited);
  });

  it("stores the new status only once D1 took it, and retries a failed write", async () => {
    const a = await createUser();
    const stub = userInboxStub(env, a.publicId);
    // D1 batches fail in this instance (reads still work).
    await runInDurableObject(stub, (inst: UserInbox) => {
      const self = inst as unknown as { env: typeof env };
      const real = self.env.DB;
      self.env = {
        ...self.env,
        DB: {
          prepare: (q: string) => real.prepare(q),
          batch: () => Promise.reject(new Error("D1 down")),
        } as unknown as D1Database,
        realDB: real,
      } as typeof env;
    });
    await openInbox(a, "menu");
    await inboxReady(a);
    const alarm = await waitUntil(
      () => runInDurableObject(stub, (_i, st) => st.storage.getAlarm()),
      10_000,
      "retry alarm",
    );
    expect(alarm).toBeGreaterThan(Date.now() + PRESENCE_RETRY_MS / 2);
    expect(await presenceRow(a)).toBeNull();
    expect(
      await runInDurableObject(stub, (_i, st) =>
        st.storage.get<StoredPresence>(PRESENCE_KEY),
      ),
    ).toBeUndefined();
    // D1 is back: the retry writes it.
    await runInDurableObject(stub, (inst: UserInbox) => {
      const self = inst as unknown as {
        env: typeof env & { realDB: D1Database };
      };
      self.env = { ...self.env, DB: self.env.realDB };
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    await waitPresence(a, "online");
    const stored = await runInDurableObject(stub, (_i, st) =>
      st.storage.get<StoredPresence>(PRESENCE_KEY),
    );
    expect(stored?.status).toBe("online");
  });

  it("forwards friend frames to game tabs too", async () => {
    const a = await createUser();
    const s = await openInbox(a, "game");
    await inboxReady(a, "game");
    await userInboxStub(env, a.publicId).friendEvent({
      kind: "removed",
      publicId: "abcdef1234",
    });
    const f = await s.waitFor("friend");
    expect(f.event).toEqual({ kind: "removed", publicId: "abcdef1234" });
  });
});

describe("request cost (B.4)", () => {
  /** The inbox meter's pending billed requests (RequestMeter, private). */
  const pending = (u: TestUser) =>
    runInDurableObject(
      userInboxStub(env, u.publicId),
      async (i) =>
        (i as unknown as { meter: { pending: number } }).meter.pending,
    );

  it("sign-in costs 1 request + 1/20 + K RPCs; a game switch 1/20 + K", async () => {
    const [a, f1, f2, off] = await Promise.all([
      createUser(),
      createUser(),
      createUser(),
      createUser(),
    ]);
    for (const f of [f1, f2, off]) await befriend(a, f);
    const s1 = await openInbox(f1, "menu");
    const s2 = await openInbox(f2, "menu");
    await waitPresence(f1, "online");
    await waitPresence(f2, "online");
    const sa = await openInbox(a, "menu");
    await s1.waitFor("presence");
    await s2.waitFor("presence");
    // fetch (1) + hello (1/20) + K = 2 presence RPCs.
    expect(await pending(a)).toBeCloseTo(1 + 1 / 20 + 2, 5);
    // Each receiving inbox: its own fetch + hello, plus 1 incoming RPC.
    expect(await pending(f1)).toBeCloseTo(1 + 1 / 20 + 1, 5);
    sa.status("game");
    await s1.waitFor("presence", (p) => p.update.status === "in_game");
    // Right after the hello's write the switch waits for the alarm (+1).
    expect(await pending(a)).toBeCloseTo(1 + 2 / 20 + 1 + 4, 5);
    expect(await inboxExists(off)).toBe(false);
  });
});

describe("held invites", () => {
  it("sends to a menu tab at once", async () => {
    const a = await createUser();
    const s = await openInbox(a, "menu");
    await inboxReady(a);
    const inv = invite("sender0001");
    expect(await userInboxStub(env, a.publicId).deliver(inv)).toBe("sent");
    const f = await s.waitFor("invite");
    expect(f).toEqual({ type: "invite", invite: inv });
  });

  it("holds for a player in a game and delivers on the switch to menu", async () => {
    const a = await createUser();
    const s = await openInbox(a, "game");
    await inboxReady(a, "game");
    const inv = invite("sender0002");
    expect(await userInboxStub(env, a.publicId).deliver(inv)).toBe(
      "held_in_game",
    );
    await sleep(100);
    expect(s.of("invite")).toHaveLength(0);
    s.status("menu");
    const f = await s.waitFor("invite");
    expect(f).toEqual({ type: "invite", invite: inv, held: "in_game" });
    expect(await held(a)).toBeUndefined();
  });

  it("holds for an offline player and delivers on the next hello", async () => {
    const a = await createUser();
    const inv = invite("sender0003");
    expect(await userInboxStub(env, a.publicId).deliver(inv)).toBe(
      "held_offline",
    );
    const s = await openInbox(a, "menu");
    const f = await s.waitFor("invite");
    expect(f).toEqual({ type: "invite", invite: inv, held: "offline" });
  });

  it("drops an expired held invite", async () => {
    const a = await createUser();
    const stub = userInboxStub(env, a.publicId);
    await stub.deliver(invite("sender0004"));
    await runInDurableObject(stub, async (_i, st) => {
      const h = (await st.storage.get<HeldInvite[]>(HELD_KEY)) ?? [];
      await st.storage.put(
        HELD_KEY,
        h.map((x) => ({ ...x, expiresAt: Date.now() - 1 })),
      );
    });
    const s = await openInbox(a, "menu");
    await inboxReady(a);
    await sleep(200);
    expect(s.of("invite")).toHaveLength(0);
  });

  it("keeps one held invite per sender (the newest)", async () => {
    const a = await createUser();
    const stub = userInboxStub(env, a.publicId);
    await stub.deliver(invite("sender0005", "AAAAAAAAAAAAAAA1"));
    await stub.deliver(invite("sender0005", "AAAAAAAAAAAAAAA2"));
    const h = await held(a);
    expect(h?.map((x) => x.invite.partyId)).toEqual(["AAAAAAAAAAAAAAA2"]);
  });

  it(`caps held invites at ${MAX_HELD_INVITES}, dropping the oldest`, async () => {
    const a = await createUser();
    const stub = userInboxStub(env, a.publicId);
    const senders = Array.from(
      { length: MAX_HELD_INVITES + 2 },
      (_, i) => `capsender${i}`,
    );
    for (const s of senders) await stub.deliver(invite(s));
    const h = await held(a);
    expect(h?.map((x) => x.invite.fromPublicId)).toEqual(senders.slice(2));
    const s = await openInbox(a, "menu");
    await waitUntil(
      () => s.of("invite").length === MAX_HELD_INVITES,
      10_000,
      "flush",
    );
  });

  it("notify() is deliver() === 'sent'", async () => {
    const a = await createUser();
    const stub = userInboxStub(env, a.publicId);
    expect(await stub.notify(invite("sender0006"))).toBe(false);
    await openInbox(a, "menu");
    await inboxReady(a);
    expect(await stub.notify(invite("sender0007"))).toBe(true);
  });
});
