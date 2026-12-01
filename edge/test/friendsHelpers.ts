// Fixtures for the friends and inbox tests (test/friends.test.ts,
// test/inbox.test.ts): inbox sockets that speak the round-2 frames, direct
// D1 inserts for friendships and presence, and HTTP calls as a user.

import type { ClientActivity } from "@openfront/shared/friends/FriendsSchemas";
import type { InboxServerFrame } from "@openfront/shared/party/PartySchemas";
import { env, runInDurableObject, SELF } from "cloudflare:test";
import { userInboxStub } from "../src/core/contracts";
import { BASE, waitUntil } from "./gameClient";
import { authHeaders, type TestUser, tokenFor } from "./helpers";

/** Closes every inbox opened since the last call (afterEach). */
export const inboxClosers: { close(): void }[] = [];
export function closeInboxes(): void {
  for (const c of inboxClosers.splice(0)) c.close();
}

export interface InboxSocket {
  frames: InboxServerFrame[];
  closed: () => number | null;
  status: (s: ClientActivity) => void;
  sendRaw: (data: string) => void;
  close: () => void;
  of<T extends InboxServerFrame["type"]>(
    type: T,
  ): Extract<InboxServerFrame, { type: T }>[];
  waitFor<T extends InboxServerFrame["type"]>(
    type: T,
    pred?: (f: Extract<InboxServerFrame, { type: T }>) => boolean,
  ): Promise<Extract<InboxServerFrame, { type: T }>>;
}

/**
 * Opens the user's inbox socket and says hello. `status` undefined sends a
 * round-1 hello (no status field).
 */
export async function openInbox(
  u: TestUser,
  status?: ClientActivity,
): Promise<InboxSocket> {
  const res = await SELF.fetch(`${BASE}/papi/inbox/${u.publicId}/ws`, {
    headers: { Upgrade: "websocket", "cf-connecting-ip": "198.51.100.40" },
  });
  const ws = res.webSocket;
  if (ws === null) throw new Error(`no websocket: ${res.status}`);
  ws.accept();
  const frames: InboxServerFrame[] = [];
  let closed: number | null = null;
  ws.addEventListener("message", (e) => {
    const data = e.data as string;
    if (data === "pong") return;
    frames.push(JSON.parse(data) as InboxServerFrame);
  });
  ws.addEventListener("close", (e) => {
    closed = e.code;
  });
  const of = <T extends InboxServerFrame["type"]>(type: T) =>
    frames.filter((f) => f.type === type) as Extract<
      InboxServerFrame,
      { type: T }
    >[];
  const sock: InboxSocket = {
    frames,
    closed: () => closed,
    status: (s) => ws.send(JSON.stringify({ type: "status", status: s })),
    sendRaw: (d) => ws.send(d),
    close: () => {
      try {
        ws.close(1000, "bye");
      } catch {
        // already closed
      }
    },
    of,
    waitFor: (type, pred = () => true) =>
      waitUntil(() => of(type).find(pred), 10_000, `${type} frame`),
  };
  inboxClosers.push(sock);
  ws.send(
    JSON.stringify({
      type: "hello",
      jwt: await tokenFor(u),
      ...(status !== undefined ? { status } : {}),
    }),
  );
  return sock;
}

/** The inbox's ready sockets' activities (inside the DO). */
export function inboxActivities(u: TestUser): Promise<string[]> {
  return runInDurableObject(userInboxStub(env, u.publicId), async (_i, st) =>
    st
      .getWebSockets()
      .map(
        (ws) =>
          ws.deserializeAttachment() as {
            state?: string;
            activity?: string;
          } | null,
      )
      .filter((a) => a?.state === "ready")
      .map((a) => a?.activity ?? ""),
  );
}

/** Waits until the inbox has `n` ready sockets, the last with `activity`. */
export async function inboxReady(
  u: TestUser,
  activity: ClientActivity = "menu",
  n = 1,
): Promise<void> {
  await waitUntil(
    async () => {
      const a = await inboxActivities(u);
      return a.length >= n && a.includes(activity);
    },
    10_000,
    "inbox ready",
  );
}

/** The D1 presence row's status, or null when absent. */
export async function presenceRow(u: TestUser): Promise<string | null> {
  const row = await env.DB.prepare(
    `SELECT status FROM presence WHERE user_id = ?`,
  )
    .bind(u.id)
    .first<{ status: string }>();
  return row?.status ?? null;
}

/** Waits for the D1 presence row to read `status` (null = gone). */
export function waitPresence(
  u: TestUser,
  status: string | null,
): Promise<true> {
  return waitUntil(
    async () => (await presenceRow(u)) === status || undefined,
    10_000,
    `presence ${status}`,
  );
}

/** Both friendship rows, directly. */
export async function befriend(
  a: TestUser,
  b: TestUser,
  at = Date.now(),
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO friendships (user_id, friend_id, created_at) VALUES (?1, ?2, ?3), (?2, ?1, ?3)`,
  )
    .bind(a.id, b.id, at)
    .run();
}

/** A presence row, directly. */
export async function setPresence(
  u: TestUser,
  status: "online" | "in_game",
  at = Date.now(),
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO presence (user_id, status, at) VALUES (?1, ?2, ?3)
     ON CONFLICT (user_id) DO UPDATE SET status = ?2, at = ?3`,
  )
    .bind(u.id, status, at)
    .run();
}

/** An HTTP call to the Worker as the user (JSON body when given). */
export async function callAs(
  u: TestUser | null,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    "cf-connecting-ip": "198.51.100.41",
  };
  if (u !== null) Object.assign(headers, authHeaders(await tokenFor(u)));
  if (init.body !== undefined) headers["content-type"] = "application/json";
  return SELF.fetch(BASE + path, {
    method: init.method ?? "GET",
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}
