// Google OpenID Connect (authorization code + PKCE + nonce), scopes
// `openid email profile` (§4.2). The id_token is verified against Google's
// published keys; `sub` is the identity, `email` is kept only when verified.

import { jwtVerify } from "jose";
import { z } from "zod";
import { type Env, jwtIssuer } from "../env";
import {
  OAuthError,
  oauthHttp,
  postForm,
  type ProviderProfile,
} from "./providers";

export const GOOGLE_AUTHORIZE_URL =
  "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_ISSUERS = [
  "https://accounts.google.com",
  "accounts.google.com",
];

export function googleRedirectUri(env: Env): string {
  return `${jwtIssuer(env)}/auth/callback/google`;
}

export function googleAuthorizeUrl(
  env: Env,
  args: { state: string; challenge: string; nonce: string },
): string {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: env.GOOGLE_CLIENT_ID,
    scope: "openid email profile",
    redirect_uri: googleRedirectUri(env),
    state: args.state,
    nonce: args.nonce,
    code_challenge: args.challenge,
    code_challenge_method: "S256",
  });
  return `${GOOGLE_AUTHORIZE_URL}?${q.toString()}`;
}

const TokenSchema = z.object({ id_token: z.string().min(1) });
const IdTokenSchema = z.object({
  sub: z.string().min(1).max(255),
  nonce: z.string(),
  email: z.string().optional(),
  email_verified: z.union([z.boolean(), z.literal("true")]).optional(),
  picture: z.string().optional(),
});

export async function googleProfile(
  env: Env,
  args: { code: string; verifier: string; nonce: string },
): Promise<ProviderProfile> {
  const token = TokenSchema.safeParse(
    await postForm(GOOGLE_TOKEN_URL, {
      grant_type: "authorization_code",
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      code: args.code,
      code_verifier: args.verifier,
      redirect_uri: googleRedirectUri(env),
    }),
  );
  if (!token.success) throw new OAuthError("google token response");
  let payload: unknown;
  try {
    // jwtVerify checks the signature, `exp`/`nbf`, `iss` and `aud`.
    ({ payload } = await jwtVerify(
      token.data.id_token,
      oauthHttp.googleKeys(),
      {
        issuer: GOOGLE_ISSUERS,
        audience: env.GOOGLE_CLIENT_ID,
        algorithms: ["RS256"],
        requiredClaims: ["exp", "sub", "nonce"],
      },
    ));
  } catch (e) {
    throw new OAuthError(
      `google id_token: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  const claims = IdTokenSchema.safeParse(payload);
  if (!claims.success) throw new OAuthError("google id_token claims");
  if (claims.data.nonce !== args.nonce) {
    throw new OAuthError("google nonce mismatch");
  }
  const verified =
    claims.data.email_verified === true ||
    claims.data.email_verified === "true";
  return {
    provider: "google",
    providerUserId: claims.data.sub,
    email: verified && claims.data.email ? claims.data.email : null,
    displayName: null,
    avatar: null,
    discriminator: null,
    // A Google profile name is usually a legal name: never made public.
    suggestedUsername: null,
  };
}
