// Admin routes (§5.2 /admin/grant, §5.6): Bearer ADMIN_API_KEY or an account
// whose current D1 role is admin or root (requireAdmin).

import {
  AdminGrantRequestSchema,
  AdminSeasonRequestSchema,
  AdminVerificationActionSchema,
  AdminVerificationRevokeSchema,
} from "@openfront/shared/FrontlinerApiSchemas";
import { lobbyDirectoryStub } from "../core/contracts";
import { adminGrant, createSeason } from "../core/economy/admin";
import {
  adminDecide,
  adminLookup,
  adminRestore,
  listReview,
} from "../core/verification";
import { json, readJson, requireAdmin, type Router } from "../http";

/** Admin verification answers are never cached (they name accounts). */
function noStore(res: Response): Response {
  res.headers.set("cache-control", "no-store");
  return res;
}

export function register(r: Router): void {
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
