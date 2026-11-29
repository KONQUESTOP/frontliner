// The host-panel lock on the edge (/papi/admin/host-*, edge/src/core/
// hostSession.ts): an admin unlocks the tournament host and organiser
// controls with the host password and gets a 12 h HttpOnly cookie. This keeps
// the page's view of that session, shared by every Tournaments component.
// The server checks the cookie on every host action; this only decides what
// to show. Small and free of Lit, like SignupsApi.

import { getApiBase } from "../ApiBase";
import { getAuthHeader } from "../Auth";

export interface HostState {
  unlocked: boolean;
  expiresAt: number | null;
}

/** A failed unlock: the edge's code, tries left, or when the lock ends. */
export class HostUnlockError extends Error {
  constructor(
    readonly code: string,
    readonly remaining: number | null = null,
    readonly retryAt: number | null = null,
  ) {
    super(code);
  }
}

/** Fires "change" whenever the session opens or ends. */
export const hostEvents = new EventTarget();

const LOCKED: HostState = { unlocked: false, expiresAt: null };
let state: HostState = LOCKED;
let known = false;
let expiryTimer: ReturnType<typeof setTimeout> | undefined;

export function hostState(): HostState {
  return state;
}

export function setHostState(next: HostState): void {
  known = true;
  clearTimeout(expiryTimer);
  const unlocked =
    next.unlocked && (next.expiresAt === null || next.expiresAt > Date.now());
  if (unlocked && next.expiresAt !== null) {
    // Lock the view when the cookie expires (cap: setTimeout's 24.8 days).
    const ms = Math.min(next.expiresAt - Date.now(), 2 ** 31 - 1);
    expiryTimer = setTimeout(() => setHostState(LOCKED), ms);
  }
  const changed =
    unlocked !== state.unlocked || next.expiresAt !== state.expiresAt;
  state = unlocked ? { unlocked, expiresAt: next.expiresAt } : LOCKED;
  if (changed) hostEvents.dispatchEvent(new Event("change"));
}

/** A host call came back `host_locked`: the session has ended. */
export function noteHostLocked(): void {
  setHostState(LOCKED);
}

async function call(
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<{ ok: boolean; data: Record<string, unknown> | null }> {
  const headers: Record<string, string> = {};
  const a = await getAuthHeader();
  if (a) headers.Authorization = a;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let res: Response;
  try {
    res = await fetch(`${getApiBase()}/admin/${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      credentials: "include",
      cache: "no-store",
    });
  } catch {
    throw new HostUnlockError("network");
  }
  let data: Record<string, unknown> | null = null;
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    data = null;
  }
  return { ok: res.ok, data };
}

function readState(data: Record<string, unknown> | null): HostState {
  return {
    unlocked: data?.unlocked === true,
    expiresAt: typeof data?.expiresAt === "number" ? data.expiresAt : null,
  };
}

/** Asks the edge once per page load (later calls reuse the answer). */
export async function loadHostStatus(force = false): Promise<HostState> {
  if (known && !force) return state;
  const { ok, data } = await call("GET", "host-status").catch(() => ({
    ok: false,
    data: null,
  }));
  setHostState(ok ? readState(data) : LOCKED);
  return state;
}

export async function unlockHostPanel(password: string): Promise<HostState> {
  const { ok, data } = await call("POST", "host-unlock", { password });
  if (!ok) {
    const code = typeof data?.code === "string" ? data.code : "error";
    throw new HostUnlockError(
      code,
      typeof data?.remaining === "number" ? data.remaining : null,
      typeof data?.retryAt === "number" ? data.retryAt : null,
    );
  }
  setHostState(readState(data));
  return state;
}

export async function lockHostPanel(): Promise<void> {
  await call("POST", "host-lock").catch(() => undefined);
  setHostState(LOCKED);
}
