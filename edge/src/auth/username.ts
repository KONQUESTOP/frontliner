// Account usernames (PATCH /users/@me, and the default a new Discord account
// gets). Same charset and length as a live join (JoinUsernameSchema), and the
// same profanity matcher the game server's censorPlayer uses.
//
// src/server/Censor pulls in obscenity, a CJS package: wrangler's bundle
// handles it, but the vitest workers pool needs it pre-bundled
// (deps.optimizer.ssr.include: ["obscenity"] in edge/vitest.config.ts).

import { JoinUsernameSchema } from "@openfront/engine-api/Schemas";
import { profanityMatcher } from "src/server/Censor";

export type UsernameCheck =
  | { ok: true; username: string }
  | { ok: false; code: "username_invalid" | "username_profane" };

export function checkUsername(raw: string): UsernameCheck {
  const username = raw.trim().replace(/\s+/g, " ");
  if (!JoinUsernameSchema.safeParse(username).success) {
    return { ok: false, code: "username_invalid" };
  }
  if (profanityMatcher.hasMatch(username)) {
    return { ok: false, code: "username_profane" };
  }
  return { ok: true, username };
}

/** A provider's display name as a default username, or null when unusable. */
export function defaultUsername(suggested: string | null): string | null {
  if (!suggested) return null;
  const c = checkUsername(suggested);
  return c.ok ? c.username : null;
}
