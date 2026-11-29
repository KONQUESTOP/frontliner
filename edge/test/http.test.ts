// WP1: the Worker entry, router, auth guards, Origin check, rate limits and
// the base JWT implementation.

import { TokenPayloadSchema } from "@openfront/shared/ApiSchemas";
import { uuidToBase64url } from "@openfront/shared/Base64";
import { env, SELF } from "cloudflare:test";
import { decodeJwt, importJWK, SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { publicJwks, verifyToken } from "../src/auth/jwt";
import { jwtAudience, jwtIssuer } from "../src/env";
import {
  checkOrigin,
  consumeMutationToken,
  HttpError,
  hashIp,
  ipGroup,
  ipLimitKey,
  ipPrefix,
  ipv6Groups,
  IsolateRateLimiter,
  requireAdmin,
  requireUser,
  Router,
  type RequestContext,
} from "../src/http";
import { authHeaders, createUser, tokenFor } from "./helpers";

const BASE = "http://localhost:8787";

function ctxFor(req: Request): RequestContext {
  return {
    req,
    env,
    ctx: {} as ExecutionContext,
    url: new URL(req.url),
    params: {},
  };
}

async function status(p: Promise<unknown>): Promise<number | "ok"> {
  try {
    await p;
    return "ok";
  } catch (e) {
    if (e instanceof HttpError) return e.status;
    throw e;
  }
}

describe("worker entry", () => {
  it("serves /api/health", async () => {
    const res = await SELF.fetch(`${BASE}/api/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("routes every /papi path it knows and answers 404 for the rest", async () => {
    // Every WP route is built now: none of them is a 501 stub any more.
    expect((await SELF.fetch(`${BASE}/papi/battlepass/@me`)).status).toBe(401);
    const members = await SELF.fetch(`${BASE}/papi/clans/ABC/members`);
    expect(members.status).not.toBe(501);
    expect(members.status).not.toBe(405);
    const nf = await SELF.fetch(`${BASE}/papi/shop/items`);
    expect(nf.status).toBe(404);
    expect(await nf.json()).toEqual({ code: "not_found" });
    expect((await SELF.fetch(`${BASE}/papi/cluster.json`)).status).toBe(404);
  });

  it("answers 405 for a known path with the wrong method", async () => {
    const res = await SELF.fetch(`${BASE}/papi/battlepass/claim`, {
      method: "GET",
    });
    expect(res.status).toBe(405);
  });
});

describe("router", () => {
  it("matches params and wildcards in registration order", async () => {
    const r = new Router()
      .get("/a/:id", (c) => new Response(`id=${c.params.id}`))
      .get("/a/:id/*", (c) => new Response(`rest=${c.params["*"]}`))
      .post("/b", () => {
        throw new HttpError(409, "tag_taken", "taken", { tag: "X" });
      });
    const call = async (method: string, path: string) => {
      const res = await r.handle(
        new Request(`${BASE}${path}`, { method }),
        env,
        {} as ExecutionContext,
      );
      return res === null
        ? null
        : { status: res.status, body: await res.text() };
    };
    expect(await call("GET", "/a/x%20y")).toEqual({
      status: 200,
      body: "id=x y",
    });
    expect(await call("GET", "/a/1/b/c")).toEqual({
      status: 200,
      body: "rest=b/c",
    });
    expect(await call("GET", "/a")).toBeNull();
    const err = await call("POST", "/b");
    expect(err?.status).toBe(409);
    expect(JSON.parse(err!.body)).toEqual({
      tag: "X",
      code: "tag_taken",
      message: "taken",
    });
  });
});

describe("tokens", () => {
  it("round-trips a token that parses with TokenPayloadSchema", async () => {
    const u = await createUser();
    const jwt = await tokenFor(u);
    const payload = TokenPayloadSchema.parse(decodeJwt(jwt));
    expect(payload.sub).toBe(u.id);
    expect(payload.iss).toBe(jwtIssuer(env));
    expect(payload.aud).toBe(jwtAudience(env));
    expect(payload.exp - payload.iat).toBe(900);
    const res = await verifyToken(env, jwt);
    expect(res).toMatchObject({ type: "success", persistentId: u.id });
  });

  it("accepts the previous key and rejects a wrong audience or foreign key", async () => {
    const u = await createUser();
    const sign = async (jwkText: string, aud: string) => {
      const jwk = JSON.parse(jwkText);
      const key = await importJWK(jwk, "EdDSA");
      return new SignJWT({ role: "user" })
        .setProtectedHeader({ alg: "EdDSA", kid: jwk.kid })
        .setJti(crypto.randomUUID())
        .setSubject(uuidToBase64url(u.id))
        .setIssuedAt()
        .setExpirationTime("15m")
        .setIssuer(jwtIssuer(env))
        .setAudience(aud)
        .sign(key);
    };
    const prev = await sign(env.TEST_PREVIOUS_PRIVATE_JWK, jwtAudience(env));
    expect((await verifyToken(env, prev)).type).toBe("success");
    const wrongAud = await sign(env.JWT_PRIVATE_JWK, "evil.example");
    expect((await verifyToken(env, wrongAud)).type).toBe("error");
    const noPrev = { ...env, JWT_PREVIOUS_PUBLIC_JWK: "" };
    expect((await verifyToken(noPrev, prev)).type).toBe("error");
    expect((await verifyToken(env, "not.a.jwt")).type).toBe("error");
  });

  it("accepts a bare UUID only when allowed", async () => {
    const uuid = crypto.randomUUID();
    expect(await verifyToken(env, uuid)).toEqual({
      type: "success",
      persistentId: uuid,
      claims: null,
    }); // GAME_ENV=dev in tests
    expect((await verifyToken({ ...env, GAME_ENV: "prod" }, uuid)).type).toBe(
      "error",
    );
    expect(
      (
        await verifyToken({ ...env, GAME_ENV: "prod" }, uuid, {
          allowGuestUuid: true,
        })
      ).type,
    ).toBe("success");
  });

  it("publishes the JWKS current key first", () => {
    const { keys } = publicJwks(env);
    expect(keys.map((k) => k.kid)).toEqual(["test-current", "test-previous"]);
    expect(keys[0]).toMatchObject({ kty: "OKP", crv: "Ed25519", alg: "EdDSA" });
    expect(JSON.stringify(keys)).not.toContain('"d"');
  });
});

describe("guards", () => {
  it("requireUser: 401 without or with a guest token, 403 when banned", async () => {
    const u = await createUser();
    const banned = await createUser({ role: "banned" });
    const req = (h: Record<string, string>) =>
      new Request(`${BASE}/x`, { headers: h });
    expect(await status(requireUser(ctxFor(req({}))))).toBe(401);
    expect(
      await status(requireUser(ctxFor(req(authHeaders(crypto.randomUUID()))))),
    ).toBe(401);
    expect(
      await status(requireUser(ctxFor(req(authHeaders(await tokenFor(u)))))),
    ).toBe("ok");
    expect(
      await status(
        requireUser(ctxFor(req(authHeaders(await tokenFor(banned))))),
      ),
    ).toBe(403);
  });

  it("requireAdmin: the API key or a current admin role", async () => {
    const admin = await createUser({ role: "admin" });
    const user = await createUser();
    const req = (t: string) =>
      new Request(`${BASE}/x`, { headers: authHeaders(t) });
    expect(await status(requireAdmin(ctxFor(req(env.ADMIN_API_KEY))))).toBe(
      "ok",
    );
    expect(await status(requireAdmin(ctxFor(req(await tokenFor(admin)))))).toBe(
      "ok",
    );
    expect(await status(requireAdmin(ctxFor(req(await tokenFor(user)))))).toBe(
      403,
    );
    // A token minted as admin no longer works once D1 demotes the account.
    const stale = await tokenFor(admin);
    await env.DB.prepare(`UPDATE users SET role = 'user' WHERE id = ?`)
      .bind(admin.id)
      .run();
    expect(await status(requireAdmin(ctxFor(req(stale))))).toBe(403);
  });

  it("checkOrigin: PUBLIC_ORIGIN and, in dev, localhost:9000", () => {
    const withOrigin = (o?: string) =>
      ctxFor(
        new Request(`${BASE}/papi/auth/refresh`, {
          headers: o ? { origin: o } : {},
        }),
      );
    expect(() =>
      checkOrigin(withOrigin("http://localhost:8787")),
    ).not.toThrow();
    expect(() =>
      checkOrigin(withOrigin("http://localhost:9000")),
    ).not.toThrow();
    expect(() => checkOrigin(withOrigin("https://evil.example"))).toThrow(
      HttpError,
    );
    expect(() => checkOrigin(withOrigin())).toThrow(HttpError);
    const prod = {
      ...withOrigin("http://localhost:9000"),
      env: {
        ...env,
        GAME_ENV: "prod" as const,
        PUBLIC_ORIGIN: "https://f.example",
      },
    };
    expect(() => checkOrigin(prod)).toThrow(HttpError);
  });
});

describe("rate limits", () => {
  it("the D1 bucket allows a burst of 30, then refills 1 per 2 s", async () => {
    const u = await createUser();
    const t0 = 1_000_000_000;
    for (let i = 0; i < 30; i++) {
      expect(await status(consumeMutationToken(env.DB, u.id, t0))).toBe("ok");
    }
    expect(await status(consumeMutationToken(env.DB, u.id, t0))).toBe(429);
    expect(await status(consumeMutationToken(env.DB, u.id, t0 + 1999))).toBe(
      429,
    );
    expect(await status(consumeMutationToken(env.DB, u.id, t0 + 4000))).toBe(
      "ok",
    );
  });

  it("the isolate limiter counts per key per window", () => {
    const l = new IsolateRateLimiter(2, 60_000);
    expect([
      l.allow("a", 0),
      l.allow("a", 1),
      l.allow("a", 2),
      l.allow("b", 2),
    ]).toEqual([true, true, false, true]);
    expect(l.allow("a", 60_000)).toBe(true);
  });

  it("ip groups share a /24 and never reveal the ip", async () => {
    expect(ipPrefix("203.0.113.77")).toBe("203.0.113.0/24");
    expect(ipPrefix("2001:db8:abcd:12::1")).toBe("2001:db8:abcd::/48");
    const a = await ipGroup(env, "203.0.113.1");
    expect(a).toBe(await ipGroup(env, "203.0.113.250"));
    expect(a).not.toBe(await ipGroup(env, "203.0.114.1"));
    expect(a).not.toContain("203");
  });

  it("normalizes IPv6 before grouping and hashing (audit #16)", async () => {
    // `::` anywhere is expanded first, so these are one /48.
    expect(ipPrefix("2001:db8::1")).toBe("2001:db8:0::/48");
    expect(ipPrefix("2001:0db8:0000:ffff::")).toBe("2001:db8:0::/48");
    expect(ipPrefix("::1")).toBe("0:0:0::/48");
    expect(ipPrefix("::ffff:203.0.113.9")).toBe("203.0.113.0/24");
    expect(ipv6Groups("1::2::3")).toBeNull();
    expect(ipv6Groups("2001:db8::zz")).toBeNull();
    expect(ipLimitKey("2001:db8:abcd:12ff::1")).toBe("2001:db8:abcd:1200::/56");
    expect(ipLimitKey("::ffff:198.51.100.7")).toBe("198.51.100.7");
    expect(ipLimitKey("198.51.100.7")).toBe("198.51.100.7");
    // Rotating inside a /56 keeps the same per-IP key.
    const h = await hashIp(env, "2001:db8:abcd:1201:aaaa::1");
    expect(h).toBe(await hashIp(env, "2001:db8:abcd:12ff:bbbb::2"));
    expect(h).not.toBe(await hashIp(env, "2001:db8:abcd:1301::1"));
    expect(await hashIp(env, "::ffff:198.51.100.7")).toBe(
      await hashIp(env, "198.51.100.7"),
    );
  });
});
