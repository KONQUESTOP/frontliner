// Access tokens: EdDSA (Ed25519) JWTs, verified in-process (§4.3, §4.5).
//
// WP1 ships this working base so every package can verify (and tests can
// mint) tokens from day one. WP2 owns the file from here: it may extend it,
// but keeps the exported `verifyToken` / `signAccessToken` / `publicJwks`
// signatures (edge/src/core/contracts.ts).

import { TokenPayloadSchema } from "@openfront/shared/ApiSchemas";
import { uuidToBase64url } from "@openfront/shared/Base64";
import {
  type CryptoKey,
  decodeProtectedHeader,
  importJWK,
  type JWK,
  jwtVerify,
  SignJWT,
} from "jose";
import type { SignAccessToken, VerifyToken } from "../core/contracts";
import { type Env, isDev, jwtAudience, jwtIssuer } from "../env";

/** Access token lifetime, seconds. */
export const ACCESS_TOKEN_TTL_S = 900;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type PublicJwk = JWK & { kid?: string };

function parseJwk(text: string | undefined): PublicJwk | null {
  if (!text || text.trim() === "") return null;
  try {
    const jwk = JSON.parse(text) as PublicJwk;
    return jwk.kty === "OKP" && jwk.crv === "Ed25519" ? jwk : null;
  } catch {
    return null;
  }
}

// Imported keys, cached per isolate by the JWK text.
const keyCache = new Map<string, Promise<CryptoKey | Uint8Array>>();
function importCached(jwkText: string, jwk: JWK) {
  let p = keyCache.get(jwkText);
  if (!p) {
    p = importJWK(jwk, "EdDSA");
    keyCache.set(jwkText, p);
    p.catch(() => keyCache.delete(jwkText));
  }
  return p;
}

/** Public keys, current first (Node's ServerEnv.jwkPublicKey reads keys[0]). */
export function publicJwks(env: Env): {
  keys: Array<{
    kty: "OKP";
    crv: "Ed25519";
    alg: "EdDSA";
    kid?: string;
    x: string;
  }>;
} {
  const keys = [
    parseJwk(env.JWT_PUBLIC_JWK),
    parseJwk(env.JWT_PREVIOUS_PUBLIC_JWK),
  ]
    .filter((k): k is PublicJwk => k !== null && typeof k.x === "string")
    .map((k) => ({
      kty: "OKP" as const,
      crv: "Ed25519" as const,
      alg: "EdDSA" as const,
      ...(k.kid ? { kid: k.kid } : {}),
      x: k.x as string,
    }));
  return { keys };
}

export const verifyToken: VerifyToken = async (env, token, opts = {}) => {
  if (UUID_RE.test(token)) {
    const allow = opts.allowGuestUuid ?? isDev(env);
    return allow
      ? { type: "success", persistentId: token.toLowerCase(), claims: null }
      : { type: "error", message: "persistent ID not allowed" };
  }
  try {
    const candidates: string[] = [];
    let kid: string | undefined;
    try {
      kid = decodeProtectedHeader(token).kid;
    } catch {
      return { type: "error", message: "malformed token" };
    }
    for (const text of [env.JWT_PUBLIC_JWK, env.JWT_PREVIOUS_PUBLIC_JWK]) {
      const jwk = parseJwk(text);
      if (!jwk || !text) continue;
      // Try the key whose kid matches first; keys without kids stay candidates.
      if (kid && jwk.kid && jwk.kid !== kid) continue;
      candidates.push(text);
    }
    if (candidates.length === 0) return { type: "error", message: "no key" };
    let lastError: unknown = null;
    for (const text of candidates) {
      try {
        const key = await importCached(text, parseJwk(text) as JWK);
        const { payload } = await jwtVerify(token, key, {
          algorithms: ["EdDSA"],
          issuer: jwtIssuer(env),
          audience: jwtAudience(env),
        });
        const parsed = TokenPayloadSchema.safeParse(payload);
        if (!parsed.success) return { type: "error", message: "bad payload" };
        return {
          type: "success",
          persistentId: parsed.data.sub,
          claims: parsed.data,
        };
      } catch (e) {
        lastError = e;
      }
    }
    return {
      type: "error",
      message: lastError instanceof Error ? lastError.message : "invalid token",
    };
  } catch (e) {
    return {
      type: "error",
      message: e instanceof Error ? e.message : String(e),
    };
  }
};

let privateKeyCache: {
  text: string;
  key: Promise<CryptoKey | Uint8Array>;
} | null = null;

export const signAccessToken: SignAccessToken = async (
  env,
  user,
  provider,
  nowMs = Date.now(),
) => {
  const text = env.JWT_PRIVATE_JWK;
  const jwk = JSON.parse(text) as JWK & { kid?: string };
  if (privateKeyCache?.text !== text) {
    privateKeyCache = { text, key: importJWK(jwk, "EdDSA") };
  }
  const key = await privateKeyCache.key;
  const iat = Math.floor(nowMs / 1000);
  const jwt = await new SignJWT({ role: user.role, provider })
    .setProtectedHeader({ alg: "EdDSA", ...(jwk.kid ? { kid: jwk.kid } : {}) })
    .setJti(crypto.randomUUID())
    .setSubject(uuidToBase64url(user.id))
    .setIssuedAt(iat)
    .setExpirationTime(iat + ACCESS_TOKEN_TTL_S)
    .setIssuer(jwtIssuer(env))
    .setAudience(jwtAudience(env))
    .sign(key);
  return { jwt, expiresIn: ACCESS_TOKEN_TTL_S };
};
