// WP2 test helpers: stand-ins for Discord and Google, and a driver for the
// login -> provider -> callback round trip. Requests go straight to the
// Worker's router (same module instance as the stubs).

import { env } from "cloudflare:test";
import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  type JWTPayload,
  SignJWT,
} from "jose";
import { DISCORD_ME_URL, DISCORD_TOKEN_URL } from "../src/auth/discord";
import { GOOGLE_TOKEN_URL } from "../src/auth/google";
import { oauthHttp } from "../src/auth/providers";
import { router } from "../src/index";

export const BASE = "http://localhost:8787";
/** PUBLIC_ORIGIN in edge/vitest.config.ts. */
export const ORIGIN = "http://localhost:8787";

let ipCounter = 0;
/** A fresh client IP, so the per-IP limiters never couple tests. */
export function freshIp(): string {
  ipCounter++;
  return `10.${(ipCounter >> 16) & 255}.${(ipCounter >> 8) & 255}.${ipCounter & 255}`;
}

export async function call(
  path: string,
  init: RequestInit & { ip?: string } = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (!headers.has("cf-connecting-ip")) {
    headers.set("cf-connecting-ip", init.ip ?? freshIp());
  }
  const req = new Request(BASE + path, {
    ...init,
    headers,
    redirect: "manual",
  });
  const res = await router.handle(req, env, {
    waitUntil() {},
    passThroughOnException() {},
    props: {},
  } as unknown as ExecutionContext);
  if (!res) return new Response("no route", { status: 404 });
  return res;
}

// --- Provider stand-ins --------------------------------------------------------------------

export interface DiscordUserFixture {
  id: string;
  username: string;
  global_name?: string | null;
  avatar?: string | null;
  discriminator?: string;
  /** Discord's email-verified flag (scope `email`). */
  verified?: boolean;
  /** Discord sends the address with scope `email`; the edge must drop it. */
  email?: string;
}

export const providerState: {
  discordUser: DiscordUserFixture;
  /** Claims the next Google id_token carries (nonce defaults to the request's). */
  googleClaims: JWTPayload & { nonce?: string };
  /** Fail the token endpoint. */
  tokenStatus: number;
  calls: Array<{ url: string; body: string }>;
} = {
  discordUser: { id: "1001", username: "discordguy" },
  googleClaims: {},
  tokenStatus: 200,
  calls: [],
};

const googleKey = await generateKeyPair("RS256", { extractable: true });
const googleJwk = {
  ...(await exportJWK(googleKey.publicKey)),
  kid: "g1",
  alg: "RS256",
};
const otherKey = await generateKeyPair("RS256", { extractable: true });

export async function googleIdToken(
  claims: JWTPayload,
  opts: { wrongKey?: boolean } = {},
): Promise<string> {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: "g1" })
    .sign(opts.wrongKey ? otherKey.privateKey : googleKey.privateKey);
}

/** Nonce of the last Google authorize URL, for the default id_token. */
let lastGoogleNonce = "";
let wrongGoogleKey = false;
export function useWrongGoogleKey(v: boolean) {
  wrongGoogleKey = v;
}

export function installProviderStubs(): void {
  oauthHttp.googleKeys = () => createLocalJWKSet({ keys: [googleJwk] });
  oauthHttp.fetch = async (url, init) => {
    const body = typeof init?.body === "string" ? init.body : "";
    providerState.calls.push({ url, body });
    if (url === DISCORD_TOKEN_URL || url === GOOGLE_TOKEN_URL) {
      if (providerState.tokenStatus !== 200) {
        return new Response("{}", { status: providerState.tokenStatus });
      }
      if (url === DISCORD_TOKEN_URL) {
        return Response.json({
          access_token: "discord-at",
          token_type: "Bearer",
        });
      }
      const now = Math.floor(Date.now() / 1000);
      const idToken = await googleIdToken(
        {
          iss: "https://accounts.google.com",
          aud: env.GOOGLE_CLIENT_ID,
          sub: "g-sub-1",
          email: "player@example.com",
          email_verified: true,
          iat: now,
          exp: now + 600,
          nonce: lastGoogleNonce,
          ...providerState.googleClaims,
        },
        { wrongKey: wrongGoogleKey },
      );
      return Response.json({ id_token: idToken, access_token: "g-at" });
    }
    if (url === DISCORD_ME_URL) {
      return Response.json({
        discriminator: "0",
        avatar: null,
        global_name: null,
        ...providerState.discordUser,
      });
    }
    return new Response("unexpected " + url, { status: 599 });
  };
}

export function resetProviderState(): void {
  providerState.discordUser = { id: "1001", username: "discordguy" };
  providerState.googleClaims = {};
  providerState.tokenStatus = 200;
  providerState.calls = [];
  wrongGoogleKey = false;
}

// --- Cookies -----------------------------------------------------------------------------

export function setCookies(res: Response): string[] {
  return res.headers.getSetCookie();
}

/** name -> {value, attrs} from a response's Set-Cookie headers. */
export function cookieMap(
  res: Response,
): Record<string, { value: string; attrs: string[] }> {
  const out: Record<string, { value: string; attrs: string[] }> = {};
  for (const c of setCookies(res)) {
    const [pair, ...attrs] = c.split(";").map((s) => s.trim());
    const eq = pair.indexOf("=");
    out[pair.slice(0, eq)] = { value: pair.slice(eq + 1), attrs };
  }
  return out;
}

function cookieHeader(pairs: string[]): Record<string, string> {
  return pairs.length > 0 ? { cookie: pairs.join("; ") } : {};
}

// --- The round trip ------------------------------------------------------------------------

export interface LoginStart {
  res: Response;
  location: URL;
  /** The fl_oauth cookie value. */
  stateCookie: string;
  state: string;
}

export async function startLogin(
  provider: "discord" | "google",
  opts: {
    redirectUri?: string;
    link?: string;
    sessionCookie?: string;
    ip?: string;
    /** Extra Cookie header pairs, e.g. `fl_did=...`. */
    cookies?: string[];
  } = {},
): Promise<LoginStart> {
  const q = new URLSearchParams();
  if (opts.redirectUri !== undefined) q.set("redirect_uri", opts.redirectUri);
  if (opts.link !== undefined) q.set("link", opts.link);
  const res = await call(`/papi/auth/login/${provider}?${q.toString()}`, {
    ip: opts.ip,
    headers: cookieHeader([
      ...(opts.sessionCookie ? [`fl_rt=${opts.sessionCookie}`] : []),
      ...(opts.cookies ?? []),
    ]),
  });
  const location = new URL(res.headers.get("location") ?? "about:blank");
  const stateCookie = cookieMap(res).fl_oauth?.value ?? "";
  if (provider === "google") {
    lastGoogleNonce = location.searchParams.get("nonce") ?? "";
  }
  return {
    res,
    location,
    stateCookie,
    state: location.searchParams.get("state") ?? "",
  };
}

export async function callback(
  provider: "discord" | "google",
  opts: {
    stateCookie?: string;
    state?: string;
    code?: string;
    error?: string;
    ip?: string;
    cookies?: string[];
  },
): Promise<{ res: Response; location: URL; fragment: URLSearchParams }> {
  const q = new URLSearchParams();
  if (opts.state !== undefined) q.set("state", opts.state);
  if (opts.code !== undefined) q.set("code", opts.code);
  if (opts.error !== undefined) q.set("error", opts.error);
  const res = await call(`/papi/auth/callback/${provider}?${q.toString()}`, {
    ip: opts.ip,
    headers: cookieHeader([
      ...(opts.stateCookie ? [`fl_oauth=${opts.stateCookie}`] : []),
      ...(opts.cookies ?? []),
    ]),
  });
  const location = new URL(res.headers.get("location") ?? "about:blank");
  return {
    res,
    location,
    fragment: new URLSearchParams(location.hash.replace(/^#/, "")),
  };
}

/** A full successful sign-in; returns the fl_rt cookie value and the redirect. */
export async function signIn(
  provider: "discord" | "google",
  opts: { redirectUri?: string; ip?: string; cookies?: string[] } = {},
): Promise<{ session: string; location: URL; res: Response }> {
  const ip = opts.ip ?? freshIp();
  const start = await startLogin(provider, {
    redirectUri: opts.redirectUri ?? `${ORIGIN}/`,
    ip,
    cookies: opts.cookies,
  });
  const cb = await callback(provider, {
    stateCookie: start.stateCookie,
    state: start.state,
    code: "the-code",
    ip,
    cookies: opts.cookies,
  });
  return {
    session: cookieMap(cb.res).fl_rt?.value ?? "",
    location: cb.location,
    res: cb.res,
  };
}
