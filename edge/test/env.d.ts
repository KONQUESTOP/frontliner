// Types for `import { env } from "cloudflare:test"`: the Worker's Env plus the
// bindings edge/vitest.config.ts adds for tests only.

import type { D1Migration } from "cloudflare:test";
import type { Env as WorkerEnv } from "../src/env";

declare global {
  namespace Cloudflare {
    interface Env extends WorkerEnv {
      TEST_MIGRATIONS: D1Migration[];
      TEST_SEED_SQL: string;
      TEST_PREVIOUS_PRIVATE_JWK: string;
      TEST_HOST_PASSWORD: string;
    }
  }
}
