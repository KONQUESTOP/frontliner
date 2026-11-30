// The outbound HTTP the OAuth flow makes, behind one object so tests can
// swap it (edge tests never reach Discord or Google).

import { createRemoteJWKSet, type JWTVerifyGetKey } from "jose";

export const GOOGLE_CERTS_URL = "https://www.googleapis.com/oauth2/v3/certs";

export const CRAZYGAMES_JWKS_URL =
  "https://userportal.crazygames.com/.well-known/jwks.json";

let googleJwks: JWTVerifyGetKey | null = null;
let crazyGamesJwks: JWTVerifyGetKey | null = null;

export const oauthHttp: {
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  /** Google's signing keys; module-scope cache (jose refreshes on a kid miss). */
  googleKeys: () => JWTVerifyGetKey;
  /** CrazyGames' user-token signing keys (RS256), cached the same way. */
  crazyGamesKeys: () => JWTVerifyGetKey;
} = {
  fetch: (input, init) => fetch(input, init),
  googleKeys: () => {
    googleJwks ??= createRemoteJWKSet(new URL(GOOGLE_CERTS_URL));
    return googleJwks;
  },
  crazyGamesKeys: () => {
    crazyGamesJwks ??= createRemoteJWKSet(new URL(CRAZYGAMES_JWKS_URL));
    return crazyGamesJwks;
  },
};

/** What a provider tells us about the person who signed in. */
export interface ProviderProfile {
  provider: "discord" | "google" | "crazygames";
  providerUserId: string;
  email: string | null;
  displayName: string | null;
  avatar: string | null;
  discriminator: string | null;
  /**
   * Discord only: the provider's "email verified" flag (the address is never
   * kept). Undefined for providers that do not feed account verification.
   */
  emailVerified?: boolean;
  /** A suggested in-game name for a brand-new account, or null. */
  suggestedUsername: string | null;
}

export class OAuthError extends Error {}

export async function postForm(
  url: string,
  form: Record<string, string>,
): Promise<unknown> {
  const res = await oauthHttp.fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    },
    body: new URLSearchParams(form).toString(),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new OAuthError(`token endpoint ${res.status}`);
  }
  return res.json();
}
