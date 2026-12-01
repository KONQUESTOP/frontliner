// Edge tests: `npm run edge:test` (or `cd edge && npx vitest run`).
//
//   edge       test/**/*.test.ts    inside workerd (@cloudflare/vitest-pool-workers),
//                                   with a fresh local D1 that has every migration
//                                   and the seed applied (test/setup.ts)
//   edge-node  test/node/**/*.test.ts  plain Node: pure rules checked against
//                                   the client sandboxes (which import lit)

import {
  cloudflareTest,
  readD1Migrations,
} from "@cloudflare/vitest-pool-workers";
import { exportJWK, generateKeyPair } from "jose";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { hashHostPassword } from "./src/auth/hostPassword";

const here = dirname(fileURLToPath(import.meta.url));

async function testKeys() {
  const kid = "test-current";
  const current = await generateKeyPair("EdDSA", {
    crv: "Ed25519",
    extractable: true,
  });
  const previous = await generateKeyPair("EdDSA", {
    crv: "Ed25519",
    extractable: true,
  });
  const pub = { ...(await exportJWK(current.publicKey)), kid, alg: "EdDSA" };
  const priv = { ...(await exportJWK(current.privateKey)), kid, alg: "EdDSA" };
  const prevPub = {
    ...(await exportJWK(previous.publicKey)),
    kid: "test-previous",
    alg: "EdDSA",
  };
  const prevPriv = {
    ...(await exportJWK(previous.privateKey)),
    kid: "test-previous",
    alg: "EdDSA",
  };
  return {
    JWT_PUBLIC_JWK: JSON.stringify(pub),
    JWT_PRIVATE_JWK: JSON.stringify(priv),
    JWT_PREVIOUS_PUBLIC_JWK: JSON.stringify(prevPub),
    // Only tests read this one: it signs tokens with the previous key.
    TEST_PREVIOUS_PRIVATE_JWK: JSON.stringify(prevPriv),
  };
}

export default defineConfig(async () => {
  // wrangler.toml's [assets] directory must exist (prepareAssets fills it).
  mkdirSync(join(here, "../static-edge"), { recursive: true });
  const migrations = await readD1Migrations(join(here, "migrations"));
  const seedSql = readFileSync(join(here, "seed/0001_catalog.sql"), "utf8");
  const keys = await testKeys();
  // The host-panel password (core/hostSession.ts); few iterations keep the
  // suite fast. test/hostSession.test.ts reads TEST_HOST_PASSWORD.
  const hostPassword = "test-host-password-123";
  const hostHash = await hashHostPassword(hostPassword, 1000);

  // The tsconfig `paths` the repo's code relies on (tsconfig.base.json).
  const resolve = {
    alias: [
      { find: /^resources\//, replacement: join(here, "../resources") + "/" },
      { find: /^src\//, replacement: join(here, "../src") + "/" },
    ],
  };
  // wrangler.toml's [alias] (Node-only imports of the reused src/server code
  // swapped for Worker shims). wrangler applies it when it bundles; the
  // workers pool bundles with Vite, so the same swaps are repeated here.
  const workerAlias = [
    { find: /^ws$/, replacement: join(here, "src/shim/ws.ts") },
    { find: /^winston$/, replacement: join(here, "src/shim/winston.ts") },
    { find: /^crypto$/, replacement: "node:crypto" },
  ];

  return {
    resolve,
    test: {
      projects: [
        {
          extends: true,
          resolve: { alias: [...workerAlias, ...resolve.alias] },
          plugins: [
            cloudflareTest({
              wrangler: { configPath: "./wrangler.toml" },
              miniflare: {
                // The pool's bundled workerd may predate wrangler.toml's date.
                compatibilityDate: "2026-08-01",
                // The suite sends far more than wrangler.toml's per-IP edge
                // limit from one key; test/edgeRateLimit.test.ts checks the
                // guard with its own limiter instead.
                ratelimits: {
                  EDGE_RATE_LIMIT: {
                    namespace_id: "1201",
                    simple: { limit: 1_000_000, period: 60 },
                  },
                },
                bindings: {
                  TEST_MIGRATIONS: migrations,
                  TEST_SEED_SQL: seedSql,
                  GAME_ENV: "dev",
                  // Tests use the 5 s default, whatever a local .dev.vars says.
                  DEV_LOBBY_COUNTDOWN_MS: "",
                  DOMAIN: "localhost",
                  PUBLIC_ORIGIN: "http://localhost:8787",
                  GIT_COMMIT: "DEV",
                  TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
                  TURNSTILE_SECRET: "1x0000000000000000000000000000000AA",
                  DISCORD_CLIENT_ID: "test-discord",
                  DISCORD_CLIENT_SECRET: "test-discord-secret",
                  GOOGLE_CLIENT_ID: "test-google",
                  GOOGLE_CLIENT_SECRET: "test-google-secret",
                  CRAZYGAMES_GAME_ID: "test-cg-game, 424242",
                  COOKIE_SECRET: "test-cookie-secret",
                  IP_HASH_SALT: "test-ip-salt",
                  VERIFIER_KEY: "test-verifier-key",
                  ADMIN_API_KEY: "test-admin-api-key",
                  HOST_PANEL_PASSWORD_HASH: hostHash,
                  TEST_HOST_PASSWORD: hostPassword,
                  ...keys,
                },
              },
            }),
          ],
          test: {
            name: "edge",
            include: ["test/**/*.test.ts"],
            exclude: ["test/node/**"],
            setupFiles: ["./test/setup.ts"],
            // obscenity (src/server/Censor.ts) ships CJS behind an ESM wrapper
            // that workerd's module loader can't unwrap: pre-bundle it to ESM.
            deps: {
              optimizer: {
                ssr: { enabled: true, include: ["obscenity"] },
              },
            },
          },
        },
        {
          extends: true,
          test: {
            name: "edge-node",
            environment: "node",
            include: ["test/node/**/*.test.ts"],
          },
        },
      ],
    },
  };
});
