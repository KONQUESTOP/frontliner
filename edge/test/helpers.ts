// Fixtures shared by the edge tests (all packages may import these).

import { env } from "cloudflare:test";
import { signAccessToken } from "../src/auth/jwt";
import {
  currentSeason,
  newPublicId,
  newUserId,
  newUserStatements,
  type UserRole,
} from "../src/core/db";

/** Splits the generated seed (one statement per line) and runs it as one batch. */
export async function applySeed(db: D1Database, sql: string): Promise<void> {
  const stmts = sql
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("--"))
    .map((l) => db.prepare(l));
  await db.batch(stmts);
}

export interface TestUser {
  id: string;
  publicId: string;
  username: string;
  role: UserRole;
}

let counter = 0;

/** Creates an account (users, wallets, bp_progress for the current season). */
export async function createUser(
  opts: {
    role?: UserRole;
    username?: string;
    caps?: number;
    common?: number;
    rare?: number;
  } = {},
): Promise<TestUser> {
  const now = Date.now();
  const season = await currentSeason(env.DB, now);
  const u: TestUser = {
    id: newUserId(),
    publicId: newPublicId(),
    username: opts.username ?? `tester${++counter}`,
    role: opts.role ?? "user",
  };
  const stmts = newUserStatements(env.DB, {
    id: u.id,
    publicId: u.publicId,
    username: u.username,
    role: u.role,
    now,
    seasonId: season.id,
  });
  if (opts.caps || opts.common || opts.rare) {
    stmts.push(
      env.DB.prepare(
        `UPDATE wallets SET caps = ?, common_tickets = ?, rare_tickets = ? WHERE user_id = ?`,
      ).bind(opts.caps ?? 0, opts.common ?? 0, opts.rare ?? 0, u.id),
    );
  }
  await env.DB.batch(stmts);
  return u;
}

/** A valid access token for the user, signed with the test key. */
export async function tokenFor(
  u: Pick<TestUser, "id" | "role">,
  provider = "discord",
): Promise<string> {
  const { jwt } = await signAccessToken(env, u, provider);
  return jwt;
}

export function authHeaders(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}
