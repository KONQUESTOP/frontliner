// POST /papi/auth/crazygames: a CrazyGames user token (RS256, CrazyGames'
// keys) for OUR game id signs in (creating the account once); anything else
// is a 401 and the player stays a guest.

import { TokenPayloadSchema } from "@openfront/shared/ApiSchemas";
import { env } from "cloudflare:test";
import {
  createLocalJWKSet,
  decodeJwt,
  exportJWK,
  generateKeyPair,
  type JWTPayload,
  SignJWT,
} from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { oauthHttp } from "../src/auth/providers";
import type { IdentityRow, UserRow } from "../src/core/db";
import { router } from "../src/index";
import { ORIGIN, call, freshIp } from "./oauthStubs";

const GAME = "test-cg-game"; // one of CRAZYGAMES_GAME_ID in edge/vitest.config.ts

let cgKey: CryptoKey;
let otherKey: CryptoKey;

beforeAll(async () => {
  const cg = await generateKeyPair("RS256", { extractable: true });
  const other = await generateKeyPair("RS256", { extractable: true });
  cgKey = cg.privateKey;
  otherKey = other.privateKey;
  const jwk = { ...(await exportJWK(cg.publicKey)), kid: "cg-1", alg: "RS256" };
  oauthHttp.crazyGamesKeys = () => createLocalJWKSet({ keys: [jwk] });
});

async function cgToken(
  claims: Partial<JWTPayload & Record<string, unknown>> = {},
  key: CryptoKey = cgKey,
  expSeconds = 3600,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    userId: "cg-user-1",
    gameId: GAME,
    username: "CrazyPlayer",
    profilePictureUrl: "https://images.crazygames.com/userportal/avatars/1.png",
    ...claims,
  })
    .setProtectedHeader({ alg: "RS256", kid: "cg-1" })
    .setIssuedAt(now)
    .setExpirationTime(now + expSeconds)
    .sign(key);
}

function login(token: string, ip = freshIp()) {
  return call("/papi/auth/crazygames", {
    method: "POST",
    ip,
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ token }),
  });
}

describe("CrazyGames sign-in", () => {
  it("creates the account once, then signs the same CrazyGames user back in", async () => {
    const userId = `cg-${crypto.randomUUID()}`;
    const first = await login(await cgToken({ userId }));
    expect(first.status).toBe(200);
    // No session (refresh) cookie: it would be third-party in the frame.
    expect(first.headers.get("set-cookie") ?? "").not.toMatch(/fl_rt=/);
    const a = (await first.json()) as { jwt: string; expiresIn: number };
    expect(a.expiresIn).toBeGreaterThan(0);
    const payload = TokenPayloadSchema.parse(decodeJwt(a.jwt));
    expect(payload.provider).toBe("crazygames");

    const second = await login(await cgToken({ userId }));
    expect(second.status).toBe(200);
    const b = (await second.json()) as { jwt: string };
    expect(decodeJwt(b.jwt).sub).toBe(decodeJwt(a.jwt).sub);

    const ident = await env.DB.prepare(
      `SELECT * FROM identities WHERE provider = 'crazygames' AND provider_user_id = ?`,
    )
      .bind(userId)
      .first<IdentityRow>();
    expect(ident?.display_name).toBe("CrazyPlayer");
    expect(ident?.avatar).toMatch(/^https:\/\/images\.crazygames\.com\//);
    const user = await env.DB.prepare(`SELECT * FROM users WHERE id = ?`)
      .bind(ident!.user_id)
      .first<UserRow>();
    expect(user?.username).toBeTruthy();
    const wallet = await env.DB.prepare(
      `SELECT 1 FROM wallets WHERE user_id = ?`,
    )
      .bind(ident!.user_id)
      .first();
    expect(wallet).not.toBeNull();
  });

  it("accepts every configured id of our game (numeric token id and portal UUID)", async () => {
    const res = await login(
      await cgToken({ userId: `cg-${crypto.randomUUID()}`, gameId: "424242" }),
    );
    expect(res.status).toBe(200);
  });

  it("refuses a token for another CrazyGames game", async () => {
    const res = await login(await cgToken({ gameId: "someone-elses-game" }));
    expect(res.status).toBe(401);
  });

  it("refuses a token not signed by CrazyGames, an expired one and garbage", async () => {
    expect((await login(await cgToken({}, otherKey))).status).toBe(401);
    expect((await login(await cgToken({}, cgKey, -120))).status).toBe(401);
    expect((await login("x".repeat(40))).status).toBe(401);
  });

  it("drops avatars that are not on CrazyGames' own hosts", async () => {
    const userId = `cg-${crypto.randomUUID()}`;
    const res = await login(
      await cgToken({
        userId,
        profilePictureUrl: "https://evil.example/a.png",
      }),
    );
    expect(res.status).toBe(200);
    const ident = await env.DB.prepare(
      `SELECT avatar FROM identities WHERE provider = 'crazygames' AND provider_user_id = ?`,
    )
      .bind(userId)
      .first<{ avatar: string | null }>();
    expect(ident?.avatar).toBeNull();
  });

  it("answers 401 until the CrazyGames game id is configured", async () => {
    const req = new Request(ORIGIN + "/papi/auth/crazygames", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        "cf-connecting-ip": freshIp(),
      },
      body: JSON.stringify({ token: await cgToken() }),
    });
    const res = await router.handle(req, { ...env, CRAZYGAMES_GAME_ID: "" }, {
      waitUntil() {},
      passThroughOnException() {},
      props: {},
    } as unknown as ExecutionContext);
    expect(res?.status).toBe(401);
  });

  it("refuses a cross-site request", async () => {
    const res = await call("/papi/auth/crazygames", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://evil.example",
      },
      body: JSON.stringify({ token: await cgToken() }),
    });
    expect(res.status).toBe(403);
  });
});
