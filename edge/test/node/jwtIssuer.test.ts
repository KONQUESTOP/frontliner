// src/client/JwtIssuer.ts: the client accepts the tokens this Worker signs on
// every host it serves the page from. The CrazyGames frame stays on the old
// workers.dev host while the edge signs with PUBLIC_ORIGIN (the custom
// domain); the client used to compare `iss` with its own origin only and
// logged every CrazyGames player out right after their sign-in.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isAcceptedJwtIssuer } from "../../../src/client/JwtIssuer";
import { extraOrigins, jwtAudience, jwtIssuer } from "../../src/env";

const here = dirname(fileURLToPath(import.meta.url));

/** The production [vars] this Worker deploys with (edge/wrangler.toml). */
function prodVars(): {
  DOMAIN: string;
  PUBLIC_ORIGIN: string;
  EXTRA_ORIGINS: string;
} {
  const toml = readFileSync(join(here, "../../wrangler.toml"), "utf8");
  const vars = toml.slice(toml.indexOf("\n[vars]"));
  const get = (k: string) => {
    const m = vars.match(new RegExp(`^${k}\\s*=\\s*"([^"]*)"`, "m"));
    if (!m) throw new Error(`no ${k} in wrangler.toml [vars]`);
    return m[1];
  };
  return {
    DOMAIN: get("DOMAIN"),
    PUBLIC_ORIGIN: get("PUBLIC_ORIGIN"),
    EXTRA_ORIGINS: get("EXTRA_ORIGINS"),
  };
}

describe("client JWT issuer check", () => {
  it("accepts the edge's tokens on the canonical host and every extra host", () => {
    const env = prodVars();
    const iss = jwtIssuer(env);
    const aud = jwtAudience(env);
    const pageOrigins = [
      new URL(env.PUBLIC_ORIGIN).origin,
      ...extraOrigins(env),
    ];
    // The old workers.dev host (the CrazyGames frame) is one of them.
    expect(pageOrigins.length).toBeGreaterThan(1);
    for (const origin of pageOrigins) {
      // The page's API base: frontlinerApiBase() = location.origin + "/papi".
      expect(isAcceptedJwtIssuer(iss, `${origin}/papi`, aud)).toBe(true);
    }
  });

  it("the CrazyGames frame case, spelled out", () => {
    expect(
      isAcceptedJwtIssuer(
        "https://playfrontliner.com/papi",
        "https://frontliner.konquest.workers.dev/papi",
        "playfrontliner.com",
      ),
    ).toBe(true);
  });

  it("still rejects tokens from another server", () => {
    const base = "https://frontliner.konquest.workers.dev/papi";
    const aud = "playfrontliner.com";
    for (const iss of [
      "https://evil.example/papi",
      "https://playfrontliner.com.evil.example/papi",
      "https://playfrontliner.com/api",
      "https://playfrontliner.com/papi/x",
      "https://playfrontliner.com:8443/papi",
      "http://playfrontliner.com/papi",
      "https://playfrontliner.com/papi?x=1",
      "not a url",
      "",
    ]) {
      expect(isAcceptedJwtIssuer(iss, base, aud), iss).toBe(false);
    }
    expect(isAcceptedJwtIssuer(undefined, base, aud)).toBe(false);
    expect(isAcceptedJwtIssuer(42, base, aud)).toBe(false);
  });

  it("accepts the page's own API base as before", () => {
    expect(
      isAcceptedJwtIssuer(
        "https://api.openfront.io",
        "https://api.openfront.io",
        "openfront.io",
      ),
    ).toBe(true);
  });

  it("local dev: the localhost API on any port, plain http", () => {
    expect(
      isAcceptedJwtIssuer(
        "http://localhost:9000/papi",
        "http://[::1]:9000/papi",
        "localhost",
      ),
    ).toBe(true);
    expect(
      isAcceptedJwtIssuer(
        "http://evil.example:9000/papi",
        "http://[::1]:9000/papi",
        "localhost",
      ),
    ).toBe(false);
  });
});
