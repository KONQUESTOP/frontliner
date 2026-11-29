// Admin routes (§5.2 /admin/grant, §5.6): Bearer ADMIN_API_KEY or an account
// whose current D1 role is admin or root (requireAdmin).

import {
  AdminGrantRequestSchema,
  AdminSeasonRequestSchema,
  AdminVerificationActionSchema,
  AdminVerificationRevokeSchema,
} from "@openfront/shared/FrontlinerApiSchemas";
import { z } from "zod";
import { createBot, listBots, mintBotToken } from "../core/bots";
import { lobbyDirectoryStub } from "../core/contracts";
import { all } from "../core/db";
import { adminGrant, createSeason } from "../core/economy/admin";
import {
  adminDecide,
  adminLookup,
  adminRestore,
  listReview,
} from "../core/verification";
import { HttpError, json, readJson, requireAdmin, type Router } from "../http";
import { register as registerHostSession } from "./hostSession";

/** Admin verification answers are never cached (they name accounts). */
function noStore(res: Response): Response {
  res.headers.set("cache-control", "no-store");
  return res;
}

const BotCreateSchema = z.object({ name: z.string().min(1).max(64) });
/** The bot runner's BOT_TOKEN_URL body (scripts/frontliner/bots/identities.ts). */
const BotTokenSchema = z
  .object({
    publicId: z.string().min(1).max(32).optional(),
    username: z.string().min(1).max(64).optional(),
    botKey: z.string().max(64).optional(),
  })
  .refine((b) => b.publicId !== undefined || b.username !== undefined, {
    message: "publicId or username required",
  });

/** scripts/frontliner/makeAdmin.ts: give (or take back) the admin role. */
const RoleSchema = z
  .object({
    publicId: z.string().min(1).max(32).optional(),
    username: z.string().min(1).max(64).optional(),
    role: z.enum(["admin", "user"]),
  })
  .refine((b) => b.publicId !== undefined || b.username !== undefined, {
    message: "publicId or username required",
  });

export function register(r: Router): void {
  // The host-panel lock: /papi/admin/host-unlock, host-lock, host-status.
  registerHostSession(r);

  // Only the ADMIN_API_KEY sets roles (so no host session applies here): an admin account cannot make admins.
  r.post("/papi/admin/role", async (c) => {
    const actor = await requireAdmin(c);
    if (actor.kind !== "api_key") throw new HttpError(403, "api_key_only");
    const body = await readJson(c.req, RoleSchema);
    const rows = await all<{
      id: string;
      public_id: string;
      username: string | null;
      role: string;
    }>(
      c.env.DB,
      `SELECT id, public_id, username, role FROM users
        WHERE deleted_at IS NULL AND is_bot = 0
          AND (public_id = ?1 OR (?2 IS NOT NULL AND lower(username) = lower(?2)))
        LIMIT 3`,
      body.publicId ?? "",
      body.username ?? null,
    );
    if (rows.length === 0) throw new HttpError(404, "player_not_found");
    if (rows.length > 1) throw new HttpError(409, "ambiguous_name");
    const u = rows[0];
    // root stays root; a banned or flagged account is not promoted.
    if (!["user", "admin", "mod"].includes(u.role)) {
      throw new HttpError(409, "role_locked");
    }
    await c.env.DB.prepare(`UPDATE users SET role = ? WHERE id = ?`)
      .bind(body.role, u.id)
      .run();
    return noStore(
      json({ publicId: u.public_id, username: u.username, role: body.role }),
    );
  });

  // Bot accounts (core/bots.ts): ADMIN_API_KEY or an admin account only.
  r.get("/papi/admin/bots", async (c) => {
    await requireAdmin(c);
    return noStore(json({ bots: await listBots(c.env.DB) }));
  });

  r.post("/papi/admin/bots", async (c) => {
    await requireAdmin(c);
    const body = await readJson(c.req, BotCreateSchema);
    const { bot, created } = await createBot(c.env.DB, body.name, Date.now());
    return noStore(json({ ...bot, created }, created ? 201 : 200));
  });

  r.post("/papi/admin/bots/token", async (c) => {
    await requireAdmin(c);
    const body = await readJson(c.req, BotTokenSchema);
    return noStore(json(await mintBotToken(c.env, body, Date.now())));
  });

  r.post("/papi/admin/bots/:publicId/token", async (c) => {
    await requireAdmin(c);
    return noStore(
      json(
        await mintBotToken(
          c.env,
          { publicId: c.params.publicId ?? "" },
          Date.now(),
        ),
      ),
    );
  });

  r.post("/papi/admin/grant", async (c) => {
    const actor = await requireAdmin(c);
    const body = await readJson(c.req, AdminGrantRequestSchema);
    return json(await adminGrant(c.env.DB, body, actor));
  });

  // The deploy gate reads `count` (§9).
  r.get("/papi/admin/live", async (c) => {
    await requireAdmin(c);
    return json(await lobbyDirectoryStub(c.env).live());
  });

  r.get("/papi/admin/budget", async (c) => {
    await requireAdmin(c);
    return json(await lobbyDirectoryStub(c.env).budget());
  });

  r.post("/papi/admin/season", async (c) => {
    await requireAdmin(c);
    const body = await readJson(c.req, AdminSeasonRequestSchema);
    return json(await createSeason(c.env.DB, body), 201);
  });

  // Account verification (core/verification.ts). Responses carry no hashes,
  // emails or IPs: a link is reported only as its kind (device / network).
  r.get("/papi/admin/verification/review", async (c) => {
    await requireAdmin(c);
    return noStore(
      json(
        await listReview(
          c.env.DB,
          c.url.searchParams.get("cursor"),
          Date.now(),
        ),
      ),
    );
  });

  r.post("/papi/admin/verification/verify", async (c) => {
    const actor = await requireAdmin(c);
    const body = await readJson(c.req, AdminVerificationActionSchema);
    return noStore(
      json(
        await adminDecide(
          c.env.DB,
          body.publicId,
          "verified",
          actor,
          body.reason ?? null,
          Date.now(),
        ),
      ),
    );
  });

  r.post("/papi/admin/verification/revoke", async (c) => {
    const actor = await requireAdmin(c);
    const body = await readJson(c.req, AdminVerificationRevokeSchema);
    return noStore(
      json(
        await adminDecide(
          c.env.DB,
          body.publicId,
          "revoked",
          actor,
          body.reason,
          Date.now(),
        ),
      ),
    );
  });

  r.post("/papi/admin/verification/restore", async (c) => {
    const actor = await requireAdmin(c);
    const body = await readJson(c.req, AdminVerificationActionSchema);
    return noStore(
      json(
        await adminRestore(
          c.env.DB,
          body.publicId,
          actor,
          body.reason ?? null,
          Date.now(),
        ),
      ),
    );
  });

  r.get("/papi/admin/verification/:publicId", async (c) => {
    await requireAdmin(c);
    return noStore(
      json(await adminLookup(c.env.DB, c.params.publicId ?? "", Date.now())),
    );
  });
}
