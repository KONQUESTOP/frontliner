// The host-panel password (HOST_PANEL_PASSWORD_HASH): PBKDF2-SHA256 through
// WebCrypto, stored as
//
//   pbkdf2-sha256$<iterations>$<salt, base64>$<derived key, base64>
//
// Dependency free (no Worker types, no repo imports) so
// scripts/frontliner/setHostPassword.ts derives the same string under Node.
//
// Iterations: Workers Free allows 10 ms CPU per request and workerd refuses
// PBKDF2 above 100,000 iterations. 100,000 took ~10.6 ms on an Apple M2 Pro
// (Node's WebCrypto, same BoringSSL code path), over the Free budget on its
// own, so new hashes use 50,000 (~5 ms). The password is ≥10 characters, is
// only tried behind an admin account and a 5-per-15-min lock, and the hash
// lives in a Worker secret, so the lower count only matters if that secret
// leaks.

export const HOST_PASSWORD_ITERATIONS = 50_000;
/** workerd's PBKDF2 ceiling; a stored count above it could never verify. */
export const HOST_PASSWORD_MAX_ITERATIONS = 100_000;
/** Below this a stored string is refused (a typo or a weakened secret). */
export const HOST_PASSWORD_MIN_ITERATIONS = 1_000;
export const HOST_PASSWORD_MIN_LENGTH = 10;
const PREFIX = "pbkdf2-sha256";
const SALT_BYTES = 16;
const KEY_BYTES = 32;

export interface HostPasswordHash {
  iterations: number;
  salt: Uint8Array;
  hash: Uint8Array;
}

function toB64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function fromB64(s: string): Uint8Array | null {
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(s)) return null;
  try {
    const std = s.replace(/-/g, "+").replace(/_/g, "/");
    const pad = std.length % 4 === 0 ? "" : "=".repeat(4 - (std.length % 4));
    const bin = atob(std.replace(/=+$/, "") + pad);
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/** The parts of a stored string, or null when it is malformed. */
export function parseHostPasswordHash(
  stored: string | undefined | null,
): HostPasswordHash | null {
  if (!stored) return null;
  const parts = stored.trim().split("$");
  if (parts.length !== 4 || parts[0] !== PREFIX) return null;
  if (!/^[0-9]{1,7}$/.test(parts[1])) return null;
  const iterations = Number(parts[1]);
  if (
    iterations < HOST_PASSWORD_MIN_ITERATIONS ||
    iterations > HOST_PASSWORD_MAX_ITERATIONS
  ) {
    return null;
  }
  const salt = fromB64(parts[2]);
  const hash = fromB64(parts[3]);
  if (!salt || salt.length < 8 || !hash || hash.length < 16) return null;
  return { iterations, salt, hash };
}

async function derive(
  password: string,
  salt: Uint8Array,
  iterations: number,
  bytes: number,
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password.normalize("NFC")),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    key,
    bytes * 8,
  );
  return new Uint8Array(bits);
}

/** A new stored string for `password` (random salt). */
export async function hashHostPassword(
  password: string,
  iterations: number = HOST_PASSWORD_ITERATIONS,
): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const hash = await derive(password, salt, iterations, KEY_BYTES);
  return `${PREFIX}$${iterations}$${toB64(salt)}$${toB64(hash)}`;
}

/** Constant-time byte compare (the length is not secret). */
function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

/** True when `password` matches the parsed stored hash. */
export async function verifyHostPassword(
  stored: HostPasswordHash,
  password: string,
): Promise<boolean> {
  // Bound the work an attacker can ask for: the body cap is 64 KiB anyway.
  if (password.length === 0 || password.length > 1024) return false;
  const got = await derive(
    password,
    stored.salt,
    stored.iterations,
    stored.hash.length,
  );
  return bytesEqual(got, stored.hash);
}
