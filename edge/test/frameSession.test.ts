// Sign-in for the game framed by another site (src/auth/frameSession.ts): the
// pop-up page, the grant (cookie -> new body session), refresh and logout with
// the session in the body. The cookie flow (auth.test.ts) is untouched.

import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { SessionRow } from "../src/core/db";
import {
  call,
  installProviderStubs,
  ORIGIN,
  resetProviderState,
  signIn,
} from "./oauthStubs";

installProviderStubs();
beforeEach(() => resetProviderState());

function grant(cookie: string | null, origin: string | null = ORIGIN) {
  const headers: Record<string, string> = {};
  if (cookie !== null) headers.cookie = `fl_rt=${cookie}`;
  if (origin !== null) headers.origin = origin;
  return call("/papi/auth/frame/grant", { method: "POST", headers });
}

function withBody(
  path: string,
  session: unknown,
  origin: string | null = ORIGIN,
) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (origin !== null) headers.origin = origin;
  return call(path, {
    method: "POST",
    headers,
    body: JSON.stringify({ session }),
  });
}

async function sessionRow(token: string): Promise<SessionRow | null> {
  return env.DB.prepare(`SELECT * FROM sessions WHERE id = ?`)
    .bind(token.split(".")[0])
    .first<SessionRow>();
}

describe("GET /papi/auth/frame (the pop-up page)", () => {
  it("serves a locked-down page that can't itself be framed", async () => {
    const res = await call("/papi/auth/frame");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toMatch(/script-src 'nonce-[A-Za-z0-9_-]+'/);
    const html = await res.text();
    expect(html).toContain("/papi/auth/frame/grant");
    expect(html).toContain("location.origin");
    // A session is minted only for our own opener, never a foreign one.
    const check = html.indexOf("opener.location.origin === location.origin");
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(html.indexOf("/papi/auth/frame/grant"));
    expect(html).toContain(
      `/papi/auth/login/discord?redirect_uri=${encodeURIComponent(`${ORIGIN}/papi/auth/frame`)}`,
    );
  });
});

describe("POST /papi/auth/frame/grant", () => {
  it("gives a signed-in player a new session of their own", async () => {
    const { session: cookie } = await signIn("discord");
    const res = await grant(cookie);
    expect(res.status).toBe(200);
    const { session } = (await res.json()) as { session: string };
    expect(session).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(session.split(".")[0]).not.toBe(cookie.split(".")[0]);
    const mine = await sessionRow(cookie);
    const granted = await sessionRow(session);
    expect(granted?.user_id).toBe(mine?.user_id);
    expect(granted?.provider).toBe("discord");
  });

  it("401s without a valid cookie, and 403s from another origin", async () => {
    expect((await grant(null)).status).toBe(401);
    expect(
      (await grant("AAAAAAAAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBB")).status,
    ).toBe(401);
    const { session: cookie } = await signIn("discord");
    expect((await grant(cookie, "https://evil.example")).status).toBe(403);
    expect((await grant(cookie, null)).status).toBe(403);
  });
});

describe("POST /papi/auth/frame/refresh and /logout", () => {
  async function framed(): Promise<string> {
    const { session: cookie } = await signIn("discord");
    return ((await (await grant(cookie)).json()) as { session: string })
      .session;
  }

  it("mints a JWT from the body session", async () => {
    const session = await framed();
    const res = await withBody("/papi/auth/frame/refresh", session);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      jwt: string;
      expiresIn: number;
      session?: string;
    };
    expect(body.jwt.split(".")).toHaveLength(3);
    expect(body.expiresIn).toBeGreaterThan(0);
    // A rotation hands the new secret back in the body, never as a cookie.
    expect(res.headers.get("set-cookie") ?? "").not.toContain("fl_rt=");
    if (body.session !== undefined) {
      expect(body.session.split(".")[0]).toBe(session.split(".")[0]);
      expect(
        (await withBody("/papi/auth/frame/refresh", body.session)).status,
      ).toBe(200);
    }
  });

  it("401s on a missing, malformed or unknown session", async () => {
    for (const s of [
      null,
      42,
      "garbage",
      "AAAAAAAAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBB",
    ]) {
      expect(
        (await withBody("/papi/auth/frame/refresh", s)).status,
        String(s),
      ).toBe(401);
    }
  });

  it("refuses another origin", async () => {
    const session = await framed();
    expect(
      (
        await withBody(
          "/papi/auth/frame/refresh",
          session,
          "https://evil.example",
        )
      ).status,
    ).toBe(403);
  });

  it("logout ends only the frame's session", async () => {
    const { session: cookie } = await signIn("discord");
    const session = (
      (await (await grant(cookie)).json()) as { session: string }
    ).session;
    expect((await withBody("/papi/auth/frame/logout", session)).status).toBe(
      204,
    );
    expect(await sessionRow(session)).toBeNull();
    expect(await sessionRow(cookie)).not.toBeNull();
    expect((await withBody("/papi/auth/frame/refresh", session)).status).toBe(
      401,
    );
  });
});
