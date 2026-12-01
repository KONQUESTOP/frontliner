// Dev-only sign-in (GAME_ENV=dev): POST /papi/dev/login {username, skins?}
// signs the browser in as a named local account, so one machine can test
// parties with several accounts (one private window each). Anywhere else it
// answers 404 before doing any work.
//
// No `identities` row is written (its provider CHECK allows only real
// providers); the session's provider is "dev". The account is Verified (as an
// admin would set it) so it can queue for ranked, and `skins: true` grants
// every catalog skin.

import { z } from "zod";
import { sessionCookie } from "../auth/cookies";
import { newSessionStatement, pruneSessionsStatement } from "../auth/sessions";
import { checkUsername } from "../auth/username";
import {
  currentSeason,
  first,
  newPublicId,
  newUserId,
  newUserStatements,
} from "../core/db";
import { isDev } from "../env";
import {
  checkOrigin,
  error,
  HttpError,
  json,
  readJson,
  type RequestContext,
  type Router,
} from "../http";

/** The session provider of a dev login. */
export const DEV_LOGIN_PROVIDER = "dev";

const DevLoginSchema = z.object({
  username: z.string().min(1).max(40),
  skins: z.boolean().optional(),
});

export async function devLogin(c: RequestContext): Promise<Response> {
  // First, before any parsing or query: the route does not exist outside dev.
  if (!isDev(c.env)) return error(404, "not_found");
  checkOrigin(c);
  const body = await readJson(c.req, DevLoginSchema);
  const check = checkUsername(body.username);
  if (!check.ok) throw new HttpError(400, check.code);
  const username = check.username;
  const db = c.env.DB;
  const now = Date.now();

  let user = await first<{ id: string; public_id: string }>(
    db,
    `SELECT id, public_id FROM users
      WHERE lower(username) = lower(?) AND is_bot = 0 AND deleted_at IS NULL LIMIT 1`,
    username,
  );
  if (user === null) {
    const id = newUserId();
    const publicId = newPublicId();
    const season = await currentSeason(db, now);
    await db.batch(
      newUserStatements(db, {
        id,
        publicId,
        username,
        role: "user",
        now,
        seasonId: season.id,
      }),
    );
    user = { id, public_id: publicId };
  }

  const { session, stmt } = await newSessionStatement(db, {
    userId: user.id,
    provider: DEV_LOGIN_PROVIDER,
    now,
    userAgent: c.req.headers.get("user-agent"),
  });
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO account_verification (user_id, status, source, evaluated_at, verified_at)
         VALUES (?1, 'verified', 'admin', ?2, ?2)
         ON CONFLICT (user_id) DO UPDATE SET status = 'verified', source = 'admin', verified_at = ?2`,
      )
      .bind(user.id, now),
  ];
  if (body.skins === true) {
    stmts.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO owned_skins (user_id, skin_id, source, first_at)
           SELECT ?, id, 'admin', ? FROM skins`,
        )
        .bind(user.id, now),
    );
  }
  stmts.push(stmt, pruneSessionsStatement(db, user.id));
  await db.batch(stmts);

  return json({ publicId: user.public_id, username }, 200, {
    "set-cookie": sessionCookie(c.env, session.id, session.secret),
  });
}

export function register(r: Router): void {
  r.post("/papi/dev/login", devLogin);
}
