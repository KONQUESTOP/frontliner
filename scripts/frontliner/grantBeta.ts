// Gives approved beta testers the exclusive Beta Tester skin. Owning that skin
// also unlocks the Beta crown (FrontlinerCosmetics.ts, BETA_CROWN_ID), so one
// grant gives both. Nothing else in the game grants either item.
//
//   npx tsx scripts/frontliner/grantBeta.ts <username | public id> [...more]
//
// A name is looked up in the live D1 (read-only, through wrangler) and must
// match exactly one account. The grant goes through POST /papi/admin/grant
// with the ADMIN_API_KEY (~/.frontliner/admin_api_key or
// FRONTLINER_ADMIN_KEY, never printed). Each player's request id is derived
// from their public id, so running it twice for someone grants nothing new.
//
// FRONTLINER_ORIGIN picks the site (default: the live one).

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BETA_SKIN_ID } from "../../packages/shared/src/FrontlinerCatalog";
import { adminKey, api, ApiError, ORIGIN } from "./botApi";

const EDGE_DIR = join(dirname(fileURLToPath(import.meta.url)), "../../edge");

interface Account {
  public_id: string;
  username: string | null;
}

/** Accounts whose public id or name (any case) is `who`; read-only. */
function lookup(who: string): Account[] {
  const lit = `'${who.replace(/'/g, "''")}'`;
  const sql = `SELECT public_id, username FROM users
    WHERE deleted_at IS NULL AND is_bot = 0
      AND (public_id = ${lit} OR lower(username) = lower(${lit}))
    LIMIT 5`;
  const out = execFileSync(
    "npx",
    ["wrangler", "d1", "execute", "DB", "--remote", "--json", "--command", sql],
    { cwd: EDGE_DIR, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  const parsed = JSON.parse(out) as Array<{ results: Account[] }>;
  return parsed[0]?.results ?? [];
}

/** A stable UUID per player, so a repeated grant is a no-op (RFC 9562 v8). */
function requestIdFor(publicId: string): string {
  const h = createHash("sha256")
    .update(`beta-tester-grant:${publicId}`)
    .digest("hex")
    .slice(0, 32)
    .split("");
  h[12] = "8";
  h[16] = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
  const s = h.join("");
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}

async function grant(who: string): Promise<boolean> {
  const found = lookup(who);
  if (found.length === 0) {
    console.error(`${who}: no account with that name or public id`);
    return false;
  }
  if (found.length > 1) {
    const list = found
      .map((a) => `${a.username ?? "(no name)"} ${a.public_id}`)
      .join(", ");
    console.error(
      `${who}: several accounts match (${list}); use the public id`,
    );
    return false;
  }
  const acct = found[0];
  try {
    const res = await api<{ publicId: string; applied: boolean }>(
      "POST",
      "/papi/admin/grant",
      adminKey(),
      {
        publicId: acct.public_id,
        skin: BETA_SKIN_ID,
        requestId: requestIdFor(acct.public_id),
        note: "beta tester feedback",
      },
    );
    console.log(
      res.applied
        ? `${acct.username ?? "(no name)"} (${acct.public_id}): granted the Beta Tester skin and Beta crown`
        : `${acct.username ?? "(no name)"} (${acct.public_id}): already had them, nothing changed`,
    );
    return true;
  } catch (e) {
    const msg =
      e instanceof ApiError
        ? `HTTP ${e.status} ${e.body.slice(0, 200)}`
        : (e as Error).message;
    console.error(`${who}: grant failed: ${msg}`);
    return false;
  }
}

async function main(): Promise<void> {
  const who = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  if (who.length === 0) {
    console.error(
      "usage: npx tsx scripts/frontliner/grantBeta.ts <username | public id> [...more]",
    );
    process.exit(2);
  }
  console.log(`granting on ${ORIGIN}`);
  let ok = true;
  for (const w of who) ok = (await grant(w)) && ok;
  process.exit(ok ? 0 : 1);
}

void main();
