// Admin routes (§5.2 /admin/grant, §5.6): Bearer ADMIN_API_KEY or an account
// whose current D1 role is admin or root (requireAdmin).

import {
  AdminGrantRequestSchema,
  AdminSeasonRequestSchema,
} from "@openfront/shared/FrontlinerApiSchemas";
import { lobbyDirectoryStub } from "../core/contracts";
import { adminGrant, createSeason } from "../core/economy/admin";
import { json, readJson, requireAdmin, type Router } from "../http";

export function register(r: Router): void {
  r.post("/papi/admin/grant", async (c) => {
    await requireAdmin(c);
    const body = await readJson(c.req, AdminGrantRequestSchema);
    return json(await adminGrant(c.env.DB, body));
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
}
