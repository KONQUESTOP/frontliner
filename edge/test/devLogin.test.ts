// POST /papi/dev/login: a local multi-account sign-in, GAME_ENV=dev only.

import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { SESSION_COOKIE } from "../src/auth/cookies";
import type { Env } from "../src/env";
import type { RequestContext } from "../src/http";
import { devLogin } from "../src/routes/dev";
import { BASE } from "./gameClient";

const ORIGIN = "http://localhost:9000";

function login(body: unknown, origin = ORIGIN) {
  return SELF.fetch(`${BASE}/papi/dev/login`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify(body),
  });
}

describe("dev login", () => {
  it("creates a verified account, sets the session cookie, and is idempotent", async () => {
    const name = `devuser${Date.now() % 100000}`;
    const res = await login({ username: name, skins: true });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { publicId: string; username: string };
    expect(body.username).toBe(name);
    expect(body.publicId).toMatch(/^[A-Za-z0-9]{6,16}$/);
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain(`${SESSION_COOKIE}=`);

    const user = await env.DB.prepare(
      `SELECT id, is_bot FROM users WHERE public_id = ?`,
    )
      .bind(body.publicId)
      .first<{ id: string; is_bot: number }>();
    expect(user?.is_bot).toBe(0);
    const v = await env.DB.prepare(
      `SELECT status FROM account_verification WHERE user_id = ?`,
    )
      .bind(user!.id)
      .first<{ status: string }>();
    expect(v?.status).toBe("verified");
    const skins = await env.DB.prepare(
      `SELECT (SELECT count(*) FROM owned_skins WHERE user_id = ?) AS owned,
              (SELECT count(*) FROM skins) AS total`,
    )
      .bind(user!.id)
      .first<{ owned: number; total: number }>();
    expect(skins!.owned).toBe(skins!.total);
    expect(skins!.total).toBeGreaterThan(0);
    const sessions = await env.DB.prepare(
      `SELECT provider FROM sessions WHERE user_id = ?`,
    )
      .bind(user!.id)
      .all<{ provider: string }>();
    expect(sessions.results.map((r) => r.provider)).toEqual(["dev"]);

    // Again, any case: the same account, a second session.
    const again = await login({ username: name.toUpperCase() });
    expect(again.status).toBe(200);
    expect(((await again.json()) as { publicId: string }).publicId).toBe(
      body.publicId,
    );
    const count = await env.DB.prepare(
      `SELECT count(*) AS n FROM users WHERE lower(username) = lower(?)`,
    )
      .bind(name)
      .first<{ n: number }>();
    expect(count?.n).toBe(1);
  });

  it("refuses a foreign origin and an invalid username", async () => {
    expect(
      (await login({ username: "devother" }, "https://evil.test")).status,
    ).toBe(403);
    expect((await login({ username: "x" })).status).toBe(400);
  });

  it("answers 404 when GAME_ENV is not dev, before any work", async () => {
    for (const gameEnv of ["prod", "staging"] as const) {
      const stubEnv = {
        GAME_ENV: gameEnv,
        get DB(): never {
          throw new Error("touched the database");
        },
      } as unknown as Env;
      const req = new Request(`${BASE}/papi/dev/login`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN },
        body: JSON.stringify({ username: "nobody" }),
      });
      const res = await devLogin({
        req,
        env: stubEnv,
        ctx: {} as ExecutionContext,
        url: new URL(req.url),
        params: {},
      } satisfies RequestContext);
      expect(res.status).toBe(404);
    }
  });
});
