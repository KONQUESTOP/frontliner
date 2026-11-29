// Cookies and HMAC-signed blobs for the auth routes (§4.2, §4.3).
//
//   fl_oauth  the stateless OAuth state cookie, Path=/papi/auth/callback, 10 min
//   fl_rt     the refresh-session cookie `<id>.<secret>`, Path=/papi/auth, 30 days
//   fl_host   the host-panel session (core/hostSession.ts), a signed blob,
//             Path=/papi, SameSite=Strict, 12 h
//   fl_did    a random first-party device id (anti-alt signal, verification.ts),
//             Path=/papi/auth, 400 days; only its salted hash is stored
//
// Signed blobs are `b64url(json) + "." + b64url(HMAC-SHA256(COOKIE_SECRET,
// purpose + ":" + b64url(json)))`. The purpose string keeps a blob minted for
// one use (the state cookie, a link token) from verifying as another.

import { bytesToBase64url, randomToken } from "../core/db";
import { type Env, isDev } from "../env";
import { timingSafeEqual } from "../http";

export const OAUTH_COOKIE = "fl_oauth";
export const OAUTH_COOKIE_PATH = "/papi/auth/callback";
export const OAUTH_COOKIE_MAX_AGE_S = 600;

export const SESSION_COOKIE = "fl_rt";
export const SESSION_COOKIE_PATH = "/papi/auth";
export const SESSION_MAX_AGE_S = 30 * 24 * 3600;

export const DEVICE_COOKIE = "fl_did";
export const DEVICE_COOKIE_PATH = "/papi/auth";
/** 400 days: the longest Max-Age browsers keep. */
export const DEVICE_COOKIE_MAX_AGE_S = 400 * 24 * 3600;
const DEVICE_ID_RE = /^[A-Za-z0-9_-]{22}$/;

/** Every cookie in the request's Cookie header (first one wins). */
export function parseCookies(req: Request): Record<string, string> {
  const out: Record<string, string> = {};
  const header = req.headers.get("cookie");
  if (!header) return out;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    if (name in out) continue;
    let value = part.slice(eq + 1).trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
      value = value.slice(1, -1);
    }
    try {
      out[name] = decodeURIComponent(value);
    } catch {
      out[name] = value;
    }
  }
  return out;
}

export function readCookie(req: Request, name: string): string | null {
  return parseCookies(req)[name] ?? null;
}

/**
 * Secure is dropped only for a dev environment served over plain http
 * (wrangler dev / vite on localhost); everywhere else cookies are Secure.
 */
export function secureCookies(env: Pick<Env, "GAME_ENV" | "PUBLIC_ORIGIN">) {
  if (!isDev(env)) return true;
  try {
    return new URL(env.PUBLIC_ORIGIN).protocol === "https:";
  } catch {
    return true;
  }
}

export function serializeCookie(
  env: Pick<Env, "GAME_ENV" | "PUBLIC_ORIGIN">,
  name: string,
  value: string,
  opts: { path: string; maxAge: number; sameSite?: "Lax" | "Strict" },
): string {
  const parts = [
    `${name}=${value}`,
    "HttpOnly",
    ...(secureCookies(env) ? ["Secure"] : []),
    `SameSite=${opts.sameSite ?? "Lax"}`,
    `Path=${opts.path}`,
    `Max-Age=${opts.maxAge}`,
  ];
  return parts.join("; ");
}

export function clearCookie(
  env: Pick<Env, "GAME_ENV" | "PUBLIC_ORIGIN">,
  name: string,
  path: string,
  sameSite?: "Lax" | "Strict",
): string {
  return serializeCookie(env, name, "", { path, maxAge: 0, sameSite });
}

export function sessionCookie(
  env: Pick<Env, "GAME_ENV" | "PUBLIC_ORIGIN">,
  id: string,
  secret: string,
): string {
  return serializeCookie(env, SESSION_COOKIE, `${id}.${secret}`, {
    path: SESSION_COOKIE_PATH,
    maxAge: SESSION_MAX_AGE_S,
  });
}

export function clearSessionCookie(
  env: Pick<Env, "GAME_ENV" | "PUBLIC_ORIGIN">,
): string {
  return clearCookie(env, SESSION_COOKIE, SESSION_COOKIE_PATH);
}

/**
 * The request's device id, or a fresh one (randomToken(16), 22 base64url
 * chars) with the Set-Cookie that stores it. A malformed value is replaced.
 */
export function deviceId(
  env: Pick<Env, "GAME_ENV" | "PUBLIC_ORIGIN">,
  req: Request,
): { id: string; setCookie: string | null } {
  const raw = readCookie(req, DEVICE_COOKIE);
  if (raw !== null && DEVICE_ID_RE.test(raw))
    return { id: raw, setCookie: null };
  const id = randomToken(16);
  return {
    id,
    setCookie: serializeCookie(env, DEVICE_COOKIE, id, {
      path: DEVICE_COOKIE_PATH,
      maxAge: DEVICE_COOKIE_MAX_AGE_S,
    }),
  };
}

// --- HMAC-signed blobs ---------------------------------------------------------------

const encoder = new TextEncoder();
const hmacKeys = new Map<string, Promise<CryptoKey>>();

function hmacKey(secret: string): Promise<CryptoKey> {
  let k = hmacKeys.get(secret);
  if (!k) {
    k = crypto.subtle.importKey(
      "raw",
      encoder.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    hmacKeys.set(secret, k);
    k.catch(() => hmacKeys.delete(secret));
  }
  return k;
}

export async function hmacB64url(
  secret: string,
  data: string,
): Promise<string> {
  const sig = await crypto.subtle.sign(
    "HMAC",
    await hmacKey(secret),
    encoder.encode(data),
  );
  return bytesToBase64url(new Uint8Array(sig));
}

function b64urlEncodeText(text: string): string {
  return bytesToBase64url(encoder.encode(text));
}

function b64urlDecodeText(b64: string): string | null {
  if (!/^[A-Za-z0-9_-]*$/.test(b64)) return null;
  try {
    const pad = b64.length % 4 === 0 ? "" : "=".repeat(4 - (b64.length % 4));
    const bin = atob(b64.replace(/-/g, "+").replace(/_/g, "/") + pad);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
      bytes,
    );
  } catch {
    return null;
  }
}

/** A signed, expiring JSON blob. `exp` is ms since the epoch. */
export async function signBlob(
  secret: string,
  purpose: string,
  payload: Record<string, unknown> & { exp: number },
): Promise<string> {
  if (!secret) throw new Error("COOKIE_SECRET is not set");
  const body = b64urlEncodeText(JSON.stringify(payload));
  return `${body}.${await hmacB64url(secret, `${purpose}:${body}`)}`;
}

/**
 * The payload of a blob signed for `purpose`, or null when it is malformed,
 * tampered with or expired.
 */
export async function verifyBlob<T extends { exp: number }>(
  secret: string,
  purpose: string,
  blob: string | null | undefined,
  now: number = Date.now(),
): Promise<T | null> {
  if (!secret || !blob) return null;
  const dot = blob.indexOf(".");
  if (dot <= 0 || dot !== blob.lastIndexOf(".")) return null;
  const body = blob.slice(0, dot);
  const sig = blob.slice(dot + 1);
  const expected = await hmacB64url(secret, `${purpose}:${body}`);
  if (!timingSafeEqual(sig, expected)) return null;
  const text = b64urlDecodeText(body);
  if (text === null) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    return null;
  }
  if (
    typeof payload !== "object" ||
    payload === null ||
    typeof (payload as { exp?: unknown }).exp !== "number"
  ) {
    return null;
  }
  if ((payload as { exp: number }).exp <= now) return null;
  return payload as T;
}
