// Sign-in for the game while it is framed by another site (itch.io,
// Newgrounds, GameMonetize: src/client/OpenWebFrame.ts).
//
// In such a frame the fl_rt refresh cookie never arrives: it is SameSite=Lax
// and the frame is cross-site, and Discord/Google refuse to render in a frame.
// So the framed game signs in through a pop-up instead:
//
//  1. The game opens GET /papi/auth/frame in a pop-up. That window is a top-
//     level page on our own origin, so the fl_rt cookie works there.
//  2. If the window that opened it is our own page (reading a foreign
//     opener's location throws), the page asks POST /papi/auth/frame/grant
//     (cookie) for a session of its own. Signed out, it first offers
//     Discord/Google, whose OAuth flow comes back to the same page; if that
//     round trip cut the link to the opener, the player presses Sign in in
//     the game once more and the new pop-up finishes at once.
//  3. The grant is a NEW session row for the same user, handed to the window
//     that opened the pop-up with postMessage, targeted at our own origin:
//     only our own page (the framed game) can receive it.
//  4. The framed game keeps it in its (partitioned) localStorage and
//     refreshes with POST /papi/auth/frame/refresh, the session in the body
//     instead of a cookie. POST /papi/auth/frame/logout ends it.
//
// Sessions here are ordinary rows in `sessions` (rotation, theft detection,
// the per-user cap and revoke-all all apply). The browser game on our own
// site never calls any of this: it keeps the cookie flow in routes/auth.ts.

import { ApiErrorCode } from "@openfront/shared/FrontlinerApiSchemas";
import { randomToken } from "../core/db";
import { allowedOrigins, type Env } from "../env";
import {
  checkOrigin,
  error,
  HttpError,
  json,
  limitAuth,
  noContent,
  type RequestContext,
  type Router,
} from "../http";
import { readCookie, SESSION_COOKIE } from "./cookies";
import { signAccessToken } from "./jwt";
import { authLimiter, providerConfigured } from "./oauth";
import {
  authenticateSession,
  newSessionStatement,
  parseSessionCookie,
  pruneSessionsStatement,
  refreshSession,
} from "./sessions";

export const FRAME_PAGE_PATH = "/papi/auth/frame";
/** The postMessage type the pop-up sends the framed game. */
export const FRAME_SESSION_MESSAGE = "frontliner:frame-session";

/** `{ session: "<id>.<secret>" }` from a JSON body, or null. */
async function bodySession(
  req: Request,
): Promise<{ id: string; secret: string } | null> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return null;
  }
  const raw = (body as { session?: unknown } | null)?.session;
  return typeof raw === "string" ? parseSessionCookie(raw) : null;
}

function sessionString(s: { id: string; secret: string }): string {
  return `${s.id}.${s.secret}`;
}

/** POST /papi/auth/frame/grant: a new session for the cookie's user. */
async function grant(c: RequestContext): Promise<Response> {
  checkOrigin(c);
  const cookie = parseSessionCookie(readCookie(c.req, SESSION_COOKIE));
  await limitAuth(
    c.env,
    authLimiter,
    c.req,
    cookie ? "s:" + cookie.id : undefined,
  );
  const session = await authenticateSession(c.env.DB, cookie);
  if (!session) return error(401, ApiErrorCode.Unauthorized);
  const { session: created, stmt } = await newSessionStatement(c.env.DB, {
    userId: session.user_id,
    provider: session.provider,
    now: Date.now(),
    userAgent: c.req.headers.get("user-agent"),
  });
  await c.env.DB.batch([
    stmt,
    pruneSessionsStatement(c.env.DB, session.user_id),
  ]);
  return json({ session: sessionString(created) });
}

/** POST /papi/auth/frame/refresh: the cookie refresh, with a body session. */
async function refresh(c: RequestContext): Promise<Response> {
  checkOrigin(c);
  const session = await bodySession(c.req);
  await limitAuth(
    c.env,
    authLimiter,
    c.req,
    session ? "s:" + session.id : undefined,
  );
  const out = await refreshSession(c.env.DB, session);
  if (out.type === "rejected") return error(401, ApiErrorCode.Unauthorized);
  const { jwt, expiresIn } = await signAccessToken(
    c.env,
    { id: out.user.id, role: out.user.role },
    out.provider,
  );
  return json({
    jwt,
    expiresIn,
    ...(out.type === "rotated" ? { session: sessionString(out.cookie) } : {}),
  });
}

/** POST /papi/auth/frame/logout: ends the body session. */
async function logout(c: RequestContext): Promise<Response> {
  checkOrigin(c);
  await limitAuth(c.env, authLimiter, c.req);
  const session = await authenticateSession(c.env.DB, await bodySession(c.req));
  if (session) {
    await c.env.DB.prepare(`DELETE FROM sessions WHERE id = ?`)
      .bind(session.id)
      .run();
  }
  return noContent();
}

/** The origin this request came in on, if it is one of ours. */
function pageOrigin(env: Env, url: URL): string {
  return allowedOrigins(env).includes(url.origin)
    ? url.origin
    : new URL(env.PUBLIC_ORIGIN).origin;
}

/** GET /papi/auth/frame: the pop-up page. */
function page(c: RequestContext): Response {
  const origin = pageOrigin(c.env, c.url);
  const back = encodeURIComponent(origin + FRAME_PAGE_PATH);
  const buttons = (["discord", "google"] as const)
    .filter((p) => providerConfigured(c.env, p))
    .map(
      (p) =>
        `<a class="btn ${p}" href="/papi/auth/login/${p}?redirect_uri=${back}">Sign in with ${p === "discord" ? "Discord" : "Google"}</a>`,
    )
    .join("");
  const nonce = randomToken(16);
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign in to Frontliner</title>
<style>
  html, body { margin: 0; height: 100%; background: #060d1c; color: #dcebff;
    font: 16px system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { min-height: 100%; display: flex; flex-direction: column;
    align-items: center; justify-content: center; gap: 16px; padding: 24px;
    box-sizing: border-box; text-align: center; }
  h1 { margin: 0; font-size: 22px; letter-spacing: 0.04em; }
  p { margin: 0; color: #9fb3cc; max-width: 320px; }
  .btn { display: block; width: 260px; padding: 12px 0; border-radius: 8px;
    color: #fff; text-decoration: none; font-weight: 600; }
  .discord { background: #5865f2; }
  .google { background: #fff; color: #1f1f1f; }
  [hidden] { display: none !important; }
</style>
</head>
<body>
<main>
  <h1>FRONTLINER</h1>
  <p id="wait">Signing you in...</p>
  <div id="signin" hidden>
    <p style="margin-bottom:16px">Sign in to save your progress.</p>
    ${buttons}
  </div>
  <p id="done" hidden>Signed in. You can close this window and keep playing.</p>
  <p id="again" hidden>Almost there. Close this window, go back to the game and press Sign in again to finish.</p>
  <p id="fail" hidden>Something went wrong. Close this window and try again.</p>
</main>
<script nonce="${nonce}">
(function () {
  function show(id) {
    ["wait", "signin", "done", "again", "fail"].forEach(function (x) {
      document.getElementById(x).hidden = x !== id;
    });
  }
  // Mint a session only for our own page: the game frame that opened this
  // pop-up. Reading a foreign opener's location throws; after an OAuth round
  // trip the opener can be gone, and the player simply asks again.
  var opener = window.opener;
  var ours = false;
  try {
    ours = !!opener && opener.location.origin === location.origin;
  } catch (e) {}
  if (!ours) return show("again");
  fetch("/papi/auth/frame/grant", { method: "POST", credentials: "include" })
    .then(function (r) {
      if (r.status === 401) return show("signin");
      if (!r.ok) return show("fail");
      return r.json().then(function (body) {
        if (typeof body.session !== "string") return show("fail");
        // Only our own page (the framed game) can receive this.
        opener.postMessage(
          { type: ${JSON.stringify(FRAME_SESSION_MESSAGE)}, session: body.session },
          location.origin
        );
        show("done");
        setTimeout(function () { window.close(); }, 600);
      });
    })
    .catch(function () { show("fail"); });
})();
</script>
</body>
</html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  });
}

export function register(r: Router): void {
  r.get(FRAME_PAGE_PATH, page);
  r.post(`${FRAME_PAGE_PATH}/grant`, grant);
  r.post(`${FRAME_PAGE_PATH}/refresh`, refresh);
  r.post(`${FRAME_PAGE_PATH}/logout`, logout);
}

// Exported for tests.
export const _internal = { bodySession, pageOrigin, HttpError };
