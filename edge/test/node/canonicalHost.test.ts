// The custom domain is the canonical host: a top-level page visit on the old
// workers.dev host (or www.) is redirected there, but frames (the CrazyGames
// iframe), API calls and sockets stay put, and both hosts pass the origin
// check used by cookie routes and OAuth redirects.

import { describe, expect, it } from "vitest";
import { allowedOrigins, canonicalRedirect } from "../../src/env";

const env = {
  PUBLIC_ORIGIN: "https://playfrontliner.com",
  EXTRA_ORIGINS:
    "https://frontliner.konquest.workers.dev, https://www.playfrontliner.com",
  GAME_ENV: "prod" as const,
};

const visit = (url: string, dest = "document", method = "GET") =>
  new Request(url, { method, headers: { "sec-fetch-dest": dest } });

describe("canonical host", () => {
  it("redirects a page visit on the old host, keeping path and query", () => {
    expect(
      canonicalRedirect(
        visit("https://frontliner.konquest.workers.dev/?ref=x#y"),
        env,
      ),
    ).toBe("https://playfrontliner.com/?ref=x");
    expect(
      canonicalRedirect(visit("https://www.playfrontliner.com/"), env),
    ).toBe("https://playfrontliner.com/");
  });

  it("leaves frames, API calls, non-GET and the canonical host alone", () => {
    const old = "https://frontliner.konquest.workers.dev/";
    expect(canonicalRedirect(visit(old, "iframe"), env)).toBeNull();
    expect(canonicalRedirect(visit(old, "empty"), env)).toBeNull();
    expect(canonicalRedirect(new Request(old), env)).toBeNull();
    expect(canonicalRedirect(visit(old, "document", "POST"), env)).toBeNull();
    expect(
      canonicalRedirect(visit("https://playfrontliner.com/"), env),
    ).toBeNull();
  });

  it("does not redirect hosts it does not know", () => {
    expect(canonicalRedirect(visit("https://evil.example/"), env)).toBeNull();
  });

  it("allows the canonical and the extra origins, and drops junk", () => {
    expect(allowedOrigins(env)).toEqual([
      "https://playfrontliner.com",
      "https://frontliner.konquest.workers.dev",
      "https://www.playfrontliner.com",
    ]);
    expect(allowedOrigins({ ...env, EXTRA_ORIGINS: "not a url, ," })).toEqual([
      "https://playfrontliner.com",
    ]);
  });
});
