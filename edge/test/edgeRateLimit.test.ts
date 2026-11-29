// Audit 1 #12: a per-IP Workers Rate Limiting binding guards every path that
// runs the Worker, before any D1 query or Durable Object call.

import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { Env } from "../src/env";
import worker, { withinEdgeLimit } from "../src/index";

const BASE = "http://localhost:8787";

/** A limiter that records its keys and refuses (or throws) on demand. */
function fakeLimiter(mode: "allow" | "deny" | "throw") {
  const keys: string[] = [];
  const limiter: RateLimit = {
    async limit({ key }) {
      keys.push(key);
      if (mode === "throw") throw new Error("limiter down");
      return { success: mode === "allow" };
    },
  };
  return { keys, limiter };
}

/** env with the given limiter and bindings that fail if anything reaches them. */
function guardedEnv(limiter: RateLimit): Env {
  const boom = new Proxy(
    {},
    {
      get() {
        throw new Error("reached a binding past the edge limit");
      },
    },
  );
  return {
    ...(env as unknown as Env),
    EDGE_RATE_LIMIT: limiter,
    DB: boom as D1Database,
    GAME_ROOM: boom as Env["GAME_ROOM"],
    LOBBY_DIRECTORY: boom as Env["LOBBY_DIRECTORY"],
    MATCHMAKING: boom as Env["MATCHMAKING"],
  };
}

const ctx = {
  waitUntil() {},
  passThroughOnException() {},
} as unknown as ExecutionContext;

describe("edge rate limit", () => {
  it("is bound in the Worker (wrangler.toml: test/node/edgeRateLimitConfig)", () => {
    expect(typeof env.EDGE_RATE_LIMIT?.limit).toBe("function");
  });

  it("answers 429 before routing for every run_worker_first path", async () => {
    const { keys, limiter } = fakeLimiter("deny");
    const e = guardedEnv(limiter);
    for (const path of [
      "/papi/auth/providers",
      "/papi/leaderboard/players",
      "/api/health",
      "/lobbies",
      "/w0?gameID=x",
      "/w0/game/x",
    ]) {
      const res = await worker.fetch(
        new Request(BASE + path, {
          headers: { "cf-connecting-ip": "203.0.113.7" },
        }),
        e,
        ctx,
      );
      expect(res.status, path).toBe(429);
      expect(await res.json()).toMatchObject({ code: "rate_limited" });
    }
    expect(new Set(keys)).toEqual(new Set(["203.0.113.7"]));
  });

  it("counts an IPv6 client by its /56", async () => {
    const { keys, limiter } = fakeLimiter("allow");
    const e = { ...(env as unknown as Env), EDGE_RATE_LIMIT: limiter };
    for (const ip of ["2001:db8:1:200::1", "2001:db8:1:2ff:ffff::9"]) {
      await withinEdgeLimit(
        new Request(BASE + "/api/health", {
          headers: { "cf-connecting-ip": ip },
        }),
        e,
      );
    }
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it("lets requests through when the limiter allows or fails", async () => {
    for (const mode of ["allow", "throw"] as const) {
      const { limiter } = fakeLimiter(mode);
      const res = await worker.fetch(
        new Request(`${BASE}/api/health`),
        { ...(env as unknown as Env), EDGE_RATE_LIMIT: limiter },
        ctx,
      );
      expect(res.status, mode).toBe(200);
    }
  });

  it("passes normal traffic with the real binding", async () => {
    const res = await SELF.fetch(`${BASE}/api/health`);
    expect(res.status).toBe(200);
  });
});
