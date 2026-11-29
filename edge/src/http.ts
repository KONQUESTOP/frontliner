// HTTP plumbing shared by every route module: a tiny router, JSON responses,
// errors, auth guards, the Origin check and the rate-limit helpers.
//
// A handler throws HttpError (or returns a Response); the router turns a
// thrown HttpError into its JSON body and anything else into a 500.

import type { TokenPayload } from "@openfront/shared/ApiSchemas";
import { ApiErrorCode } from "@openfront/shared/FrontlinerApiSchemas";
import type { z } from "zod";
import { verifyToken } from "./auth/jwt";
import type { UserRole } from "./core/db";
import { first } from "./core/db";
import { allowedOrigins, type Env } from "./env";

// --- Responses ----------------------------------------------------------------------

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
};

export function json(
  body: unknown,
  status = 200,
  headers: HeadersInit = {},
): Response {
  const h = new Headers(JSON_HEADERS);
  new Headers(headers).forEach((v, k) => h.append(k, v));
  return new Response(JSON.stringify(body), { status, headers: h });
}

/** `{code, message?, ...extra}` with the given status. */
export function error(
  status: number,
  code: string,
  message?: string,
  extra: Record<string, unknown> = {},
): Response {
  return json({ ...extra, code, ...(message ? { message } : {}) }, status);
}

export function noContent(headers: HeadersInit = {}): Response {
  return new Response(null, { status: 204, headers });
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message?: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message ?? code);
  }
  toResponse(): Response {
    return error(
      this.status,
      this.code,
      this.message === this.code ? undefined : this.message,
      this.extra,
    );
  }
}

export const notImplemented = (): Response =>
  error(501, ApiErrorCode.NotImplemented);

// --- Router -------------------------------------------------------------------------

export interface RequestContext {
  req: Request;
  env: Env;
  ctx: ExecutionContext;
  url: URL;
  /** `:name` path segments, URI-decoded. A trailing `*` is params["*"]. */
  params: Record<string, string>;
}

export type Handler = (c: RequestContext) => Response | Promise<Response>;
export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "*";

interface Route {
  method: Method;
  parts: string[];
  handler: Handler;
}

/**
 * Exact path matching with `:param` segments and an optional trailing `*`.
 * Routes match in registration order; HEAD falls back to GET.
 */
export class Router {
  private readonly routes: Route[] = [];

  on(method: Method, pattern: string, handler: Handler): this {
    this.routes.push({ method, parts: splitPath(pattern), handler });
    return this;
  }
  get(p: string, h: Handler) {
    return this.on("GET", p, h);
  }
  post(p: string, h: Handler) {
    return this.on("POST", p, h);
  }
  put(p: string, h: Handler) {
    return this.on("PUT", p, h);
  }
  patch(p: string, h: Handler) {
    return this.on("PATCH", p, h);
  }
  delete(p: string, h: Handler) {
    return this.on("DELETE", p, h);
  }
  all(p: string, h: Handler) {
    return this.on("*", p, h);
  }

  /** The handler for a request, or null (no route: 404; wrong method: 405). */
  match(
    method: string,
    pathname: string,
  ): { handler: Handler; params: Record<string, string> } | "method" | null {
    const parts = splitPath(pathname);
    let methodMismatch = false;
    for (const r of this.routes) {
      const params = matchParts(r.parts, parts);
      if (params === null) continue;
      const m = method === "HEAD" ? "GET" : method;
      if (r.method !== "*" && r.method !== m) {
        methodMismatch = true;
        continue;
      }
      return { handler: r.handler, params };
    }
    return methodMismatch ? "method" : null;
  }

  async handle(
    req: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response | null> {
    const url = new URL(req.url);
    const m = this.match(req.method, url.pathname);
    if (m === null) return null;
    if (m === "method") return error(405, "method_not_allowed");
    try {
      return await m.handler({ req, env, ctx, url, params: m.params });
    } catch (e) {
      if (e instanceof HttpError) return e.toResponse();
      console.error("unhandled route error", url.pathname, e);
      return error(500, ApiErrorCode.Internal);
    }
  }
}

function splitPath(p: string): string[] {
  return p.split("/").filter((s) => s.length > 0);
}

function matchParts(
  pattern: string[],
  path: string[],
): Record<string, string> | null {
  const params: Record<string, string> = {};
  for (let i = 0; i < pattern.length; i++) {
    const seg = pattern[i];
    if (seg === "*" && i === pattern.length - 1) {
      params["*"] = path.slice(i).join("/");
      return params;
    }
    if (i >= path.length) return null;
    if (seg.startsWith(":")) {
      try {
        params[seg.slice(1)] = decodeURIComponent(path[i]);
      } catch {
        return null;
      }
    } else if (seg !== path[i]) {
      return null;
    }
  }
  return pattern.length === path.length ? params : null;
}

// --- Bodies -----------------------------------------------------------------------------

const MAX_BODY_BYTES = 64 * 1024;

/** Parses a JSON body with a zod schema; 400 `bad_request` on any failure. */
export async function readJson<S extends z.ZodType>(
  req: Request,
  schema: S,
): Promise<z.infer<S>> {
  const text = await req.text();
  if (text.length > MAX_BODY_BYTES) {
    throw new HttpError(413, "payload_too_large");
  }
  let raw: unknown;
  try {
    raw = text.length === 0 ? {} : JSON.parse(text);
  } catch {
    throw new HttpError(400, ApiErrorCode.BadRequest, "invalid JSON");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new HttpError(
      400,
      ApiErrorCode.BadRequest,
      parsed.error.issues
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; "),
    );
  }
  return parsed.data;
}

// --- Auth guards ------------------------------------------------------------------------

export interface AuthedUser {
  /** Dashed UUID (users.id). */
  userId: string;
  claims: TokenPayload;
}

export function bearerToken(req: Request): string | null {
  const h = req.headers.get("authorization");
  if (!h) return null;
  const m = /^Bearer\s+(.+)$/i.exec(h.trim());
  return m ? m[1].trim() : null;
}

/**
 * The caller's verified account JWT (no D1 read). 401 without a valid token,
 * 403 for role banned. Handlers that need the row (deleted_at, current role)
 * read it themselves.
 */
export async function requireUser(c: RequestContext): Promise<AuthedUser> {
  const token = bearerToken(c.req);
  if (!token) throw new HttpError(401, ApiErrorCode.Unauthorized);
  const res = await verifyToken(c.env, token, { allowGuestUuid: false });
  if (res.type !== "success" || res.claims === null) {
    throw new HttpError(401, ApiErrorCode.Unauthorized);
  }
  if (res.claims.role === "banned") {
    throw new HttpError(403, ApiErrorCode.Forbidden, "banned");
  }
  return { userId: res.persistentId, claims: res.claims };
}

/** requireUser, or null when no Authorization header was sent ("opt" routes). */
export async function optionalUser(
  c: RequestContext,
): Promise<AuthedUser | null> {
  if (!bearerToken(c.req)) return null;
  return requireUser(c);
}

const ADMIN_ROLES: readonly UserRole[] = ["admin", "root"];

export type AdminPrincipal =
  | { kind: "user"; userId: string }
  | { kind: "api_key" };

/**
 * Admin routes: Bearer ADMIN_API_KEY, or an account JWT whose CURRENT D1 role
 * is admin or root (the JWT role alone may be up to 15 min stale).
 */
export async function requireAdmin(c: RequestContext): Promise<AdminPrincipal> {
  const token = bearerToken(c.req);
  if (!token) throw new HttpError(401, ApiErrorCode.Unauthorized);
  if (c.env.ADMIN_API_KEY && timingSafeEqual(token, c.env.ADMIN_API_KEY)) {
    return { kind: "api_key" };
  }
  const user = await requireUser(c);
  const row = await first<{ role: UserRole; deleted_at: number | null }>(
    c.env.DB,
    `SELECT role, deleted_at FROM users WHERE id = ?`,
    user.userId,
  );
  if (!row || row.deleted_at !== null || !ADMIN_ROLES.includes(row.role)) {
    throw new HttpError(403, ApiErrorCode.Forbidden);
  }
  return { kind: "user", userId: user.userId };
}

/** Verifier routes: header `x-verifier-key` equal to VERIFIER_KEY. */
export function requireVerifier(c: RequestContext): void {
  const key = c.req.headers.get("x-verifier-key");
  if (
    !c.env.VERIFIER_KEY ||
    !key ||
    !timingSafeEqual(key, c.env.VERIFIER_KEY)
  ) {
    throw new HttpError(401, ApiErrorCode.Unauthorized);
  }
}

/**
 * Cookie routes (§4.3): the Origin header must be PUBLIC_ORIGIN, or the dev
 * origin when GAME_ENV=dev. Throws 403 `bad_origin` otherwise.
 */
export function checkOrigin(c: Pick<RequestContext, "req" | "env">): void {
  const origin = c.req.headers.get("origin");
  if (!origin || !allowedOrigins(c.env).includes(origin)) {
    throw new HttpError(403, ApiErrorCode.BadOrigin);
  }
}

/** Constant-time string compare (length leaks, content does not). */
export function timingSafeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  const n = Math.max(ea.length, eb.length);
  for (let i = 0; i < n; i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  return diff === 0;
}

// --- Client IP ------------------------------------------------------------------------

/** The client IP Cloudflare saw ("unknown" under tests without the header). */
export function clientIp(req: Request): string {
  return req.headers.get("cf-connecting-ip") ?? "unknown";
}

/** HMAC-SHA256(salt, value), first 16 bytes as hex. */
export async function saltedHash(salt: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(salt),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(sig).slice(0, 16)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * The eight 16-bit groups of an IPv6 address, or null when it is not one.
 * Expands `::` (anywhere, including a leading or trailing one), drops a
 * `%zone`, and turns an embedded dotted IPv4 tail into its two groups.
 */
export function ipv6Groups(ip: string): number[] | null {
  let s = ip.trim().toLowerCase();
  if (s.startsWith("[") && s.endsWith("]")) s = s.slice(1, -1);
  const zone = s.indexOf("%");
  if (zone >= 0) s = s.slice(0, zone);
  if (!s.includes(":")) return null;
  const tail = s.slice(s.lastIndexOf(":") + 1);
  if (tail.includes(".")) {
    const o = tail.split(".").map(Number);
    if (
      o.length !== 4 ||
      o.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
    ) {
      return null;
    }
    s =
      s.slice(0, s.lastIndexOf(":") + 1) +
      ((o[0] << 8) | o[1]).toString(16) +
      ":" +
      ((o[2] << 8) | o[3]).toString(16);
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string): number[] | null => {
    if (part === "") return [];
    const out: number[] = [];
    for (const g of part.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out;
  };
  const head = parse(halves[0]);
  const rest = halves.length === 2 ? parse(halves[1]) : [];
  if (head === null || rest === null) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const fill = 8 - head.length - rest.length;
  if (fill < 1) return null;
  return [...head, ...new Array<number>(fill).fill(0), ...rest];
}

/** An IPv4-mapped IPv6 address (::ffff:a.b.c.d) as plain IPv4, else null. */
function mappedIpv4(g: number[]): string | null {
  if (g.slice(0, 5).some((x) => x !== 0) || g[5] !== 0xffff) return null;
  return [g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff].join(".");
}

/** The first `n` groups of an IPv6 address as a canonical prefix. */
function v6Prefix(g: number[], groups: number): string {
  return (
    g
      .slice(0, groups)
      .map((x) => x.toString(16))
      .join(":") + `::/${groups * 16}`
  );
}

/**
 * The key the per-IP limits count (audit #16): the IPv4 address itself, or
 * the IPv6 /56 (one subscriber's allocation, so rotating addresses inside it
 * does not dodge the caps). An IPv4-mapped IPv6 address counts as its IPv4.
 */
export function ipLimitKey(ip: string): string {
  const g = ipv6Groups(ip);
  if (g === null) return ip.trim();
  const v4 = mappedIpv4(g);
  if (v4 !== null) return v4;
  // /56 = three full groups plus the top byte of the fourth.
  const fourth = (g[3] & 0xff00).toString(16);
  return `${g
    .slice(0, 3)
    .map((x) => x.toString(16))
    .join(":")}:${fourth}::/56`;
}

/**
 * HMAC(IP_HASH_SALT, ipLimitKey(ip)): join passes, sign-up limits, the
 * per-IP join cap. IPv6 is cut to its /56 first (see ipLimitKey).
 */
export function hashIp(
  env: Pick<Env, "IP_HASH_SALT">,
  ip: string,
): Promise<string> {
  return saltedHash(env.IP_HASH_SALT, "ip:" + ipLimitKey(ip));
}

/** The /24 (IPv4) or /48 (IPv6) an IP belongs to. */
export function ipPrefix(ip: string): string {
  const g = ipv6Groups(ip);
  if (g !== null) {
    const v4 = mappedIpv4(g);
    if (v4 === null) return v6Prefix(g, 3);
    ip = v4;
  } else if (ip.includes(":")) {
    return ip;
  }
  const octets = ip.trim().split(".");
  if (octets.length !== 4) return ip;
  return octets.slice(0, 3).join(".") + ".0/24";
}

/** HMAC of the IP's /24: game_players.ip_group (collusion rule). Never returned. */
export function ipGroup(
  env: Pick<Env, "IP_HASH_SALT">,
  ip: string,
): Promise<string> {
  return saltedHash(env.IP_HASH_SALT, "grp:" + ipPrefix(ip));
}

// --- Rate limits (§5.7) ---------------------------------------------------------------

/** Mutation token bucket: burst 30, refill 1 per 2 s. */
export const BUCKET_BURST = 30;
export const BUCKET_REFILL_MS = 2000;

/**
 * Hard daily cap on one account's mutations (audit #6), whatever its bucket
 * still holds: the bucket alone allows ~43k a day, which a few accounts turn
 * into the whole D1 free write quota.
 */
export const MUTATIONS_PER_DAY = 300;
/** Per-endpoint daily caps, inside MUTATIONS_PER_DAY. */
export const MUTATION_KIND_CAPS = { equip: 50, claim: 100 } as const;
export type MutationKind = keyof typeof MUTATION_KIND_CAPS;

/** The counter of `col` for UTC day ?3 (0 once the stored day is older). */
const today = (col: string) =>
  `(CASE WHEN mut_day = ?3 THEN ${col} ELSE 0 END)`;

/**
 * The statement that takes one token from the user's bucket and counts the
 * mutation against the user's daily caps (users.mut_*, same row, so no extra
 * write); it changes 0 rows when the bucket is empty, a daily cap is reached
 * (or the user does not exist).
 */
export function mutationTokenStatement(
  db: D1Database,
  userId: string,
  now: number,
  kind?: MutationKind,
): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE users
         SET rl_tokens = min(${BUCKET_BURST}, rl_tokens + (?1 - rl_at) / ${BUCKET_REFILL_MS}.0) - 1,
             rl_at = ?1,
             mut_count = ${today("mut_count")} + 1,
             mut_equip = ${today("mut_equip")} + (?4 = 'equip'),
             mut_claim = ${today("mut_claim")} + (?4 = 'claim'),
             mut_day = ?3
       WHERE id = ?2
         AND min(${BUCKET_BURST}, rl_tokens + (?1 - rl_at) / ${BUCKET_REFILL_MS}.0) >= 1
         AND ${today("mut_count")} < ${MUTATIONS_PER_DAY}
         AND (?4 <> 'equip' OR ${today("mut_equip")} < ${MUTATION_KIND_CAPS.equip})
         AND (?4 <> 'claim' OR ${today("mut_claim")} < ${MUTATION_KIND_CAPS.claim})`,
    )
    .bind(now, userId, Math.floor(now / 86_400_000), kind ?? "");
}

/** Takes a token (and a daily-cap slot) or throws 429 `rate_limited`. */
export async function consumeMutationToken(
  db: D1Database,
  userId: string,
  now: number = Date.now(),
  kind?: MutationKind,
): Promise<void> {
  const res = await mutationTokenStatement(db, userId, now, kind).run();
  if ((res.meta?.changes ?? 0) === 0) {
    throw new HttpError(429, ApiErrorCode.RateLimited);
  }
}

// --- D1 write budget (audit #6) -------------------------------------------------------

/** Workers Free: D1 rows written per day. */
export const D1_DAILY_WRITE_LIMIT = 100_000;
/**
 * Above this share of the day's estimated writes, non-essential mutations
 * (equip, claims, clan edits) are refused so ingest, auth and purchases keep
 * the rest.
 */
export const D1_NONESSENTIAL_WRITE_SHARE = 0.8;
/** Rough D1 rows one counted mutation writes (the users row plus the action). */
export const ROWS_PER_MUTATION = 3;
/** Rough D1 rows one ingested game writes (games, players and its credit). */
export const ROWS_PER_GAME = 40;
/** How long an isolate reuses its estimate. */
const WRITE_BUDGET_REFRESH_MS = 60_000;

let writeBudgetCache: { day: number; at: number; estimate: number } | null =
  null;

/** Drops the isolate's cached estimate (tests). */
export function resetWriteBudgetCache(): void {
  writeBudgetCache = null;
}

/**
 * Estimated D1 rows written so far today: the day's counted mutations
 * (users.mut_count) and ingested games. Cached per isolate for a minute.
 */
export async function d1WriteEstimate(
  db: D1Database,
  now: number = Date.now(),
): Promise<number> {
  const day = Math.floor(now / 86_400_000);
  const c = writeBudgetCache;
  if (c && c.day === day && now - c.at < WRITE_BUDGET_REFRESH_MS) {
    return c.estimate;
  }
  const row = await first<{ muts: number; games: number }>(
    db,
    `SELECT (SELECT total(mut_count) FROM users WHERE mut_day = ?1) AS muts,
            (SELECT count(*) FROM games WHERE ingested_at >= ?2) AS games`,
    day,
    day * 86_400_000,
  );
  const estimate =
    (row?.muts ?? 0) * ROWS_PER_MUTATION + (row?.games ?? 0) * ROWS_PER_GAME;
  writeBudgetCache = { day, at: now, estimate };
  return estimate;
}

/** Throws 429 `rate_limited` once the day's D1 writes near the free quota. */
export async function requireWriteBudget(
  db: D1Database,
  now: number = Date.now(),
): Promise<void> {
  const used = await d1WriteEstimate(db, now);
  if (used >= D1_DAILY_WRITE_LIMIT * D1_NONESSENTIAL_WRITE_SHARE) {
    throw new HttpError(429, ApiErrorCode.RateLimited);
  }
}

/**
 * Per-account mutation limit counted across isolates by the Workers Rate
 * Limiting binding (MUTATION_RATE_LIMITER, wrangler.toml), checked before
 * any D1 write. Fails open when the binding is missing or errors.
 */
export async function limitMutationRate(
  env: Pick<Env, "MUTATION_RATE_LIMITER">,
  userId: string,
): Promise<void> {
  const rl = env.MUTATION_RATE_LIMITER;
  if (!rl) return;
  let ok = true;
  try {
    ok = (await rl.limit({ key: "u:" + userId })).success;
  } catch {
    ok = true;
  }
  if (!ok) throw new HttpError(429, ApiErrorCode.RateLimited);
}

/**
 * Every /papi mutation's gate (audit #6): the cross-isolate rate limit, the
 * D1 write budget unless `essential`, then a bucket token and a daily-cap
 * slot (`kind` adds its per-endpoint cap). Throws 429 `rate_limited`.
 */
export async function takeMutation(
  env: Pick<Env, "DB" | "MUTATION_RATE_LIMITER">,
  userId: string,
  opts: { kind?: MutationKind; essential?: boolean } = {},
): Promise<void> {
  await limitMutationRate(env, userId);
  const now = Date.now();
  if (!opts.essential) await requireWriteBudget(env.DB, now);
  await consumeMutationToken(env.DB, userId, now, opts.kind);
}

/**
 * Best-effort per-isolate fixed-window limiter (per IP: /auth/* 20/min,
 * /api/create_game 10/min). Isolates are many and short-lived, so this only
 * slows a single abuser down; the D1 bucket is the real guard.
 */
export class IsolateRateLimiter {
  private readonly hits = new Map<string, { windowStart: number; n: number }>();
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly maxKeys = 10_000,
  ) {}

  /** True when the hit is allowed. */
  allow(key: string, now: number = Date.now()): boolean {
    const cur = this.hits.get(key);
    if (!cur || now - cur.windowStart >= this.windowMs) {
      if (this.hits.size >= this.maxKeys) this.hits.clear();
      this.hits.set(key, { windowStart: now, n: 1 });
      return true;
    }
    cur.n++;
    return cur.n <= this.limit;
  }
}

/** Throws 429 when the limiter refuses this request's IP. */
export function limitByIp(limiter: IsolateRateLimiter, req: Request): void {
  if (!limiter.allow(clientIp(req))) {
    throw new HttpError(429, ApiErrorCode.RateLimited);
  }
}

/**
 * Audit #6: the /papi/auth/* limit counted across isolates by the Workers
 * Rate Limiting binding, keyed by HMAC(IP) (IPv6 cut to its /56) and, when
 * given, by `extraKey` too (the session id on refresh). The cheap
 * per-isolate limiter runs first. Throws 429 `rate_limited`.
 */
export async function limitAuth(
  env: Pick<Env, "AUTH_RATE_LIMITER" | "IP_HASH_SALT">,
  limiter: IsolateRateLimiter,
  req: Request,
  extraKey?: string,
): Promise<void> {
  limitByIp(limiter, req);
  const rl = env.AUTH_RATE_LIMITER;
  if (!rl) return;
  const keys = ["ip:" + (await hashIp(env, clientIp(req)))];
  if (extraKey) keys.push(extraKey);
  for (const key of keys) {
    if (!(await rl.limit({ key })).success) {
      throw new HttpError(429, ApiErrorCode.RateLimited);
    }
  }
}
