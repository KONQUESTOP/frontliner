// Mints access tokens for the bot runner (scripts/frontliner/bots). For each
// of the five roster bots it creates the bot account if missing (by its
// roster username) and writes a fresh 15 min account JWT to
// scripts/frontliner/bots/.state/<key>.token (gitignored, mode 600), which
// the runner re-reads before every join (bots/identities.ts getToken, source
// 2). Tokens and the admin key are never printed.
//
//   npx tsx scripts/frontliner/botTokens.ts           # once
//   npx tsx scripts/frontliner/botTokens.ts --watch   # refresh every 10 min
//
// Alternative without files: run the bots with
//   BOT_TOKEN_URL=$ORIGIN/papi/admin/bots/token BOT_ADMIN_KEY=<key>
// (that endpoint takes the runner's {botKey, username} body).
// FRONTLINER_ORIGIN overrides the live origin.

import fs from "node:fs";
import path from "node:path";
import { adminKey, ensureBots, mintToken, ORIGIN } from "./botApi";
import { STATE_DIR } from "./bots/common";

const REFRESH_MS = 10 * 60 * 1000;

async function once(key: string): Promise<void> {
  fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
  const bots = await ensureBots(key);
  for (const b of bots) {
    const { token, expiresIn } = await mintToken(key, b.publicId);
    const file = path.join(STATE_DIR, `${b.key}.token`);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, token + "\n", { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, file);
    console.log(
      `${b.key} (${b.username}, ${b.publicId}): token written, expires in ${expiresIn}s`,
    );
  }
}

async function main(): Promise<void> {
  const key = adminKey();
  console.log(`origin ${ORIGIN}`);
  await once(key);
  if (!process.argv.includes("--watch")) return;
  for (;;) {
    await new Promise((r) => setTimeout(r, REFRESH_MS));
    try {
      await once(key);
    } catch (e) {
      // Keep going: the next round retries; old tokens stay until they expire.
      console.error(`refresh failed: ${String(e)}`);
    }
  }
}

main().catch((e) => {
  console.error(String(e));
  process.exit(1);
});
