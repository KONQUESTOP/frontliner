// Discord OAuth2 (authorization code + PKCE), scope `identify email` (§4.2).
// The `email` scope is requested ONLY to read Discord's `verified` boolean
// (account verification, core/verification.ts). The address itself is never
// parsed into the profile, stored or logged: DiscordMeSchema has no `email`
// key, so zod strips it, and the raw @me body is never logged.

import { z } from "zod";
import { type Env, jwtIssuer } from "../env";
import {
  OAuthError,
  oauthHttp,
  postForm,
  type ProviderProfile,
} from "./providers";

export const DISCORD_AUTHORIZE_URL = "https://discord.com/oauth2/authorize";
export const DISCORD_TOKEN_URL = "https://discord.com/api/oauth2/token";
export const DISCORD_ME_URL = "https://discord.com/api/users/@me";

/**
 * Discord documents PKCE for the authorization code grant. If a deploy ever
 * shows it rejecting the parameters, set this to false: state + the client
 * secret still protect the flow (§4.2 step 2).
 */
export const DISCORD_PKCE = true;

export const DISCORD_SCOPE = "identify email";

export function discordRedirectUri(env: Env): string {
  return `${jwtIssuer(env)}/auth/callback/discord`;
}

export function discordAuthorizeUrl(
  env: Env,
  args: { state: string; challenge: string },
): string {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: env.DISCORD_CLIENT_ID,
    scope: DISCORD_SCOPE,
    redirect_uri: discordRedirectUri(env),
    state: args.state,
    ...(DISCORD_PKCE
      ? { code_challenge: args.challenge, code_challenge_method: "S256" }
      : {}),
    prompt: "none",
  });
  return `${DISCORD_AUTHORIZE_URL}?${q.toString()}`;
}

const TokenSchema = z.object({ access_token: z.string().min(1) });
const DiscordMeSchema = z.object({
  id: z.string().regex(/^\d{1,32}$/),
  username: z.string(),
  global_name: z.string().nullable().optional(),
  avatar: z.string().nullable().optional(),
  discriminator: z.string().optional(),
  // Whether the Discord account's email is verified. Never add `email` here.
  verified: z.boolean().optional(),
});

export async function discordProfile(
  env: Env,
  args: { code: string; verifier: string },
): Promise<ProviderProfile> {
  const token = TokenSchema.safeParse(
    await postForm(DISCORD_TOKEN_URL, {
      grant_type: "authorization_code",
      client_id: env.DISCORD_CLIENT_ID,
      client_secret: env.DISCORD_CLIENT_SECRET,
      code: args.code,
      redirect_uri: discordRedirectUri(env),
      ...(DISCORD_PKCE ? { code_verifier: args.verifier } : {}),
    }),
  );
  if (!token.success) throw new OAuthError("discord token response");
  const res = await oauthHttp.fetch(DISCORD_ME_URL, {
    headers: {
      authorization: `Bearer ${token.data.access_token}`,
      accept: "application/json",
    },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new OAuthError(`discord @me ${res.status}`);
  const me = DiscordMeSchema.safeParse(await res.json());
  if (!me.success) throw new OAuthError("discord @me response");
  const d = me.data;
  return {
    provider: "discord",
    providerUserId: d.id,
    email: null,
    displayName: d.username,
    avatar: d.avatar ?? null,
    discriminator: d.discriminator ?? "0",
    emailVerified: d.verified === true,
    suggestedUsername:
      (d.global_name ?? "").trim() === "" ? d.username : d.global_name!,
  };
}
