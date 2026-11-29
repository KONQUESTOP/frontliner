// WP2 contract test (§11 WP2 accept): an access token the edge signs is
// accepted by the Node game server's verifyClientToken, which fetches the
// key from <issuer>/.well-known/jwks.json and uses keys[0] - the edge's
// publicJwks body, current key first.
//
// The Node issuer comes from ServerEnv.jwtIssuer(); WP5 adds the JWT_ISSUER
// override (§4.4). Until then this test pins it the same way.

import { exportJWK, generateKeyPair } from "jose";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Env } from "../../src/env";

async function keyPair(kid: string) {
  const { publicKey, privateKey } = await generateKeyPair("EdDSA", {
    crv: "Ed25519",
    extractable: true,
  });
  return {
    pub: JSON.stringify({ ...(await exportJWK(publicKey)), kid, alg: "EdDSA" }),
    priv: JSON.stringify({
      ...(await exportJWK(privateKey)),
      kid,
      alg: "EdDSA",
    }),
  };
}

describe("edge JWT -> Node verifyClientToken", () => {
  let env: Env;
  let previousPriv: string;
  const fetchCalls: string[] = [];

  beforeAll(async () => {
    const current = await keyPair("k-current");
    const previous = await keyPair("k-previous");
    previousPriv = previous.priv;
    env = {
      GAME_ENV: "prod",
      DOMAIN: "frontliner.test.workers.dev",
      PUBLIC_ORIGIN: "https://frontliner.test.workers.dev",
      JWT_PUBLIC_JWK: current.pub,
      JWT_PREVIOUS_PUBLIC_JWK: previous.pub,
      JWT_PRIVATE_JWK: current.priv,
    } as unknown as Env;
    vi.stubEnv("GAME_ENV", "prod");
    vi.stubEnv("DOMAIN", env.DOMAIN);
    vi.stubEnv("JWT_ISSUER", `${env.PUBLIC_ORIGIN}/papi`);
    const { publicJwks } = await import("../../src/auth/jwt");
    vi.stubGlobal("fetch", async (url: string) => {
      fetchCalls.push(String(url));
      if (String(url) === `${env.PUBLIC_ORIGIN}/papi/.well-known/jwks.json`) {
        return Response.json(publicJwks(env));
      }
      return new Response("not found", { status: 404 });
    });
    const { ServerEnv } = await import("src/server/ServerEnv");
    // §4.4 JWT_ISSUER override (WP5); harmless once ServerEnv reads it itself.
    vi.spyOn(ServerEnv, "jwtIssuer").mockReturnValue(
      `${env.PUBLIC_ORIGIN}/papi`,
    );
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("accepts a token the edge signed, with the same persistentId and claims", async () => {
    const { signAccessToken } = await import("../../src/auth/jwt");
    const { verifyClientToken } = await import("src/server/jwt");
    const userId = "1b4e28ba-2fa1-41d2-883f-0016d3cca427";
    const { jwt } = await signAccessToken(
      env,
      { id: userId, role: "admin" },
      "google",
    );
    const res = await verifyClientToken(jwt);
    expect(res).toMatchObject({
      type: "success",
      persistentId: userId,
      claims: {
        sub: userId,
        role: "admin",
        provider: "google",
        iss: "https://frontliner.test.workers.dev/papi",
        aud: "frontliner.test.workers.dev",
      },
    });
    expect(fetchCalls).toContain(
      "https://frontliner.test.workers.dev/papi/.well-known/jwks.json",
    );
  });

  it("refuses a token for another audience and a bare UUID outside dev", async () => {
    const { signAccessToken } = await import("../../src/auth/jwt");
    const { verifyClientToken } = await import("src/server/jwt");
    const { jwt } = await signAccessToken(
      { ...env, DOMAIN: "elsewhere.example" },
      { id: crypto.randomUUID(), role: "user" },
      "discord",
    );
    expect((await verifyClientToken(jwt)).type).toBe("error");
    expect((await verifyClientToken(crypto.randomUUID())).type).toBe("error");
  });

  it("Node pins keys[0]: a token from the previous key verifies only on the edge", async () => {
    const { signAccessToken, verifyToken } = await import("../../src/auth/jwt");
    const { verifyClientToken } = await import("src/server/jwt");
    const { jwt } = await signAccessToken(
      { ...env, JWT_PRIVATE_JWK: previousPriv },
      { id: crypto.randomUUID(), role: "user" },
      "discord",
    );
    expect((await verifyToken(env, jwt)).type).toBe("success");
    // Why rotation keeps the old key for a day and the client refreshes
    // within 15 minutes: Node only ever trusts the current key.
    expect((await verifyClientToken(jwt)).type).toBe("error");
  });
});
