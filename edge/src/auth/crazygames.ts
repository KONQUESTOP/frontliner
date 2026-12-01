// POST /papi/auth/crazygames {token} -> {jwt, expiresIn}
//
// Inside the CrazyGames frame the player's CrazyGames account is their
// account (CrazyGames allows no other login there). The client exchanges the
// SDK's user token (RS256, signed by CrazyGames, about an hour long) for our
// access token. No refresh cookie: a cookie is third-party inside their frame,
// so the client re-exchanges a fresh SDK token when ours expires
// (src/client/Auth.ts doPortalLogin).
//
// The token must name OUR game (its gameId is one of the comma-separated ids
// in CRAZYGAMES_GAME_ID: tokens carry CrazyGames' numeric game id, the
// Developer Portal shows a UUID), or a token
// minted for any other CrazyGames game would sign in here. Until the game id
// is configured every exchange answers 401 and players there are guests.

import { ApiErrorCode } from "@openfront/shared/FrontlinerApiSchemas";
import { jwtVerify } from "jose";
import { z } from "zod";
import { grantWelcomeBonus } from "../core/economy/welcome";
import { isLoopbackIp } from "../core/verification";
import { isDev } from "../env";
import {
  checkOrigin,
  clientIp,
  error,
  hashIp,
  json,
  limitAuth,
  type RequestContext,
  readJson,
} from "../http";
import { signInWithProfile } from "./accounts";
import { deviceId } from "./cookies";
import { signAccessToken } from "./jwt";
import { authLimiter, verifyAtSignIn } from "./oauth";
import { oauthHttp, type ProviderProfile } from "./providers";

const BodySchema = z.object({ token: z.string().min(20).max(8192) });

const ClaimsSchema = z.object({
  userId: z.string().min(1).max(128),
  gameId: z.string().min(1).max(128),
  username: z.string().max(64).optional().nullable(),
  profilePictureUrl: z.string().max(2048).optional().nullable(),
});
export type CrazyGamesClaims = z.infer<typeof ClaimsSchema>;

/** The verified claims of a CrazyGames user token, or null. */
export async function verifyCrazyGamesToken(
  token: string,
  gameIds: string,
): Promise<CrazyGamesClaims | null> {
  const ours = gameIds
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id !== "");
  try {
    const { payload } = await jwtVerify(token, oauthHttp.crazyGamesKeys(), {
      algorithms: ["RS256"],
      clockTolerance: 30,
      requiredClaims: ["exp", "iat"],
    });
    const claims = ClaimsSchema.safeParse(payload);
    if (!claims.success) return null;
    if (!ours.includes(claims.data.gameId)) {
      // Not secret: the id CrazyGames puts in tokens for the game that
      // framed us (shows a misconfigured CRAZYGAMES_GAME_ID in the logs).
      console.warn(`crazygames token for another game: ${claims.data.gameId}`);
      return null;
    }
    return claims.data;
  } catch {
    return null;
  }
}

/** Only https avatars from CrazyGames' own hosts are kept. */
function avatarUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" &&
      (u.hostname === "crazygames.com" ||
        u.hostname.endsWith(".crazygames.com"))
      ? u.toString()
      : null;
  } catch {
    return null;
  }
}

export async function crazyGamesLogin(c: RequestContext): Promise<Response> {
  checkOrigin(c);
  await limitAuth(c.env, authLimiter, c.req);
  const gameId = c.env.CRAZYGAMES_GAME_ID ?? "";
  if (gameId.trim() === "") return error(401, ApiErrorCode.Unauthorized);
  const { token } = await readJson(c.req, BodySchema);
  const claims = await verifyCrazyGamesToken(token, gameId);
  if (claims === null) return error(401, ApiErrorCode.Unauthorized);

  const profile: ProviderProfile = {
    provider: "crazygames",
    providerUserId: claims.userId,
    email: null,
    displayName: claims.username ?? null,
    avatar: avatarUrl(claims.profilePictureUrl),
    discriminator: null,
    suggestedUsername: claims.username ?? null,
  };
  const now = Date.now();
  const ip = clientIp(c.req);
  const result = await signInWithProfile(c.env.DB, profile, {
    now,
    ipHash: isDev(c.env) && isLoopbackIp(ip) ? null : await hashIp(c.env, ip),
  });
  // Deleted, banned or over the per-IP sign-up limit: they play as a guest.
  if (result.type !== "ok") return error(401, ApiErrorCode.Unauthorized);
  // The same anti-alt signals and verification as a Discord sign-in (every
  // re-exchange comes through here: there is no refresh cookie in the frame),
  // then the welcome bonus, which skips accounts linked to one already paid.
  const device = deviceId(c.env, c.req);
  if (
    await verifyAtSignIn(c.env, c.req, result.user.id, profile, device.id, now)
  ) {
    await grantWelcomeBonus(c.env, result.user.id, now);
  }
  const { jwt, expiresIn } = await signAccessToken(
    c.env,
    result.user,
    "crazygames",
    now,
  );
  const res = json({ jwt, expiresIn });
  res.headers.set("cache-control", "no-store");
  if (device.setCookie) res.headers.append("set-cookie", device.setCookie);
  return res;
}
