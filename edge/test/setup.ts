// Runs before every edge test file: a fresh local D1 with every migration and
// the catalog seed applied.

import { applyD1Migrations, env } from "cloudflare:test";
import { applySeed } from "./helpers";

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
await applySeed(env.DB, env.TEST_SEED_SQL);
