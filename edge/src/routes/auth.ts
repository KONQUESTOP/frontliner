// WP2: JWKS, OAuth login/link, refresh, logout, revoke (§4, §5.1).
// Ownership: edge/src/core/contracts.ts.

import type {
  AuthProvidersResponse,
  AuthRefreshResponse,
} from "@openfront/shared/FrontlinerApiSchemas";
import { ApiErrorCode } from "@openfront/shared/FrontlinerApiSchemas";
import {
  clearSessionCookie,
  deviceId,
  readCookie,
  SESSION_COOKIE,
  sessionCookie,
} from "../auth/cookies";
import { crazyGamesLogin } from "../auth/crazygames";
import { publicJwks, signAccessToken } from "../auth/jwt";
import {
  authLimiter,
  handleCallback,
  linkStartUrl,
  parseProvider,
  providerConfigured,
  startLogin,
} from "../auth/oauth";
import {
  authenticateSession,
  parseSessionCookie,
  refreshSession,
} from "../auth/sessions";
import { grantWelcomeBonus } from "../core/economy/welcome";
import { verifyAtRefresh } from "../core/verification";
import {
  checkOrigin,
  error,
  HttpError,
  json,
  limitAuth,
  noContent,
  type RequestContext,
  requireUser,
  type Router,
} from "../http";

async function refresh(c: RequestContext): Promise<Response> {
  checkOrigin(c);
  const cookie = parseSessionCookie(readCookie(c.req, SESSION_COOKIE));
  await limitAuth(
    c.env,
    authLimiter,
    c.req,
    cookie ? "s:" + cookie.id : undefined,
  );
  const out = await refreshSession(c.env.DB, cookie);
  if (out.type === "rejected") {
    const res = error(401, ApiErrorCode.Unauthorized);
    res.headers.append("set-cookie", clearSessionCookie(c.env));
    return res;
  }
  const { jwt, expiresIn } = await signAccessToken(
    c.env,
    { id: out.user.id, role: out.user.role },
    out.provider,
  );
  const device = deviceId(c.env, c.req);
  const now = Date.now();
  // Accounts made before the welcome bonus get it here, once this request's
  // signals are recorded (economy/welcome.ts).
  if (await verifyAtRefresh(c.env, c.req, out.user.id, device.id, now)) {
    await grantWelcomeBonus(c.env, out.user.id, now);
  }
  const body: AuthRefreshResponse = { jwt, expiresIn };
  const res = json(body);
  if (device.setCookie) res.headers.append("set-cookie", device.setCookie);
  if (out.type === "rotated") {
    res.headers.append(
      "set-cookie",
      sessionCookie(c.env, out.cookie.id, out.cookie.secret),
    );
  }
  return res;
}

/** POST /auth/logout (this session) and /auth/revoke (every session of the user). */
function endSessions(all: boolean) {
  return async (c: RequestContext): Promise<Response> => {
    checkOrigin(c);
    await limitAuth(c.env, authLimiter, c.req);
    const db = c.env.DB;
    const session = await authenticateSession(
      db,
      parseSessionCookie(readCookie(c.req, SESSION_COOKIE)),
    );
    if (session) {
      if (all) {
        await db
          .prepare(`DELETE FROM sessions WHERE user_id = ?`)
          .bind(session.user_id)
          .run();
      } else {
        await db
          .prepare(`DELETE FROM sessions WHERE id = ?`)
          .bind(session.id)
          .run();
      }
    }
    return noContent({ "set-cookie": clearSessionCookie(c.env) });
  };
}

async function link(c: RequestContext): Promise<Response> {
  await limitAuth(c.env, authLimiter, c.req);
  const provider = parseProvider(c.params.provider);
  if (!provider) throw new HttpError(404, ApiErrorCode.NotFound);
  const user = await requireUser(c);
  const url = await linkStartUrl(
    c.env,
    user.userId,
    provider,
    c.url.searchParams.get("redirect_uri"),
  );
  return json({ url });
}

export function register(r: Router): void {
  r.get("/papi/.well-known/jwks.json", (c) => {
    const res = json(publicJwks(c.env));
    res.headers.set("cache-control", "public, max-age=300");
    return res;
  });
  // Which login buttons the client shows: only providers with an OAuth app
  // (Google hides itself while GOOGLE_CLIENT_ID is empty).
  r.get("/papi/auth/providers", (c) => {
    const body: AuthProvidersResponse = {
      providers: (["discord", "google"] as const).filter((p) =>
        providerConfigured(c.env, p),
      ),
    };
    const res = json(body);
    res.headers.set("cache-control", "public, max-age=60");
    return res;
  });
  r.get("/papi/auth/login/:provider", startLogin);
  r.get("/papi/auth/callback/:provider", handleCallback);
  r.get("/papi/auth/link/:provider", link);
  r.post("/papi/auth/crazygames", crazyGamesLogin);
  r.post("/papi/auth/refresh", refresh);
  r.post("/papi/auth/logout", endSessions(false));
  r.post("/papi/auth/revoke", endSessions(true));
}
