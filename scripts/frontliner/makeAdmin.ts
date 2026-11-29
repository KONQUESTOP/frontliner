// Gives an account the admin role (Tournaments host panel, Organiser panel,
// /papi/admin/*), or takes it back with --revoke. Uses the edge admin API
// (POST /papi/admin/role), which only the ADMIN_API_KEY may call. The key is
// read from ~/.frontliner/admin_api_key (or FRONTLINER_ADMIN_KEY) and is
// never printed.
//
//   npx tsx scripts/frontliner/makeAdmin.ts <username | public id> [--revoke]
//
// FRONTLINER_ORIGIN picks the site (default: the live one), e.g.
// FRONTLINER_ORIGIN=http://localhost:8787 for `npm run edge:dev`.

import { adminKey, api, ApiError, ORIGIN } from "./botApi";

const PUBLIC_ID_RE = /^[A-Za-z0-9]{10}$/;

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const revoke = args.includes("--revoke");
  const who = args.find((a) => !a.startsWith("--"));
  if (!who) {
    console.error(
      "usage: npx tsx scripts/frontliner/makeAdmin.ts <username | public id> [--revoke]",
    );
    process.exit(2);
  }
  const body = {
    // A 10-character id is tried as a public id first, then as a name.
    ...(PUBLIC_ID_RE.test(who) ? { publicId: who } : {}),
    username: who,
    role: revoke ? "user" : "admin",
  };
  try {
    const res = await api<{
      publicId: string;
      username: string | null;
      role: string;
    }>("POST", "/papi/admin/role", adminKey(), body);
    console.log(
      `${res.username ?? "(no name)"} (${res.publicId}) is now ${res.role} on ${ORIGIN}`,
    );
  } catch (e) {
    if (e instanceof ApiError) {
      console.error(`failed: HTTP ${e.status} ${e.body.slice(0, 200)}`);
    } else {
      console.error(`failed: ${(e as Error).message}`);
    }
    process.exit(1);
  }
}

void main();
