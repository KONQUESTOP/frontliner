// The host-panel lock (core/hostSession.ts). Cookie routes: the Origin must be
// PUBLIC_ORIGIN (checkOrigin), and unlock and status need an admin ACCOUNT
// (the ADMIN_API_KEY needs no session, so it has nothing to unlock).
//
//   POST /papi/admin/host-unlock {password}  -> {unlocked, expiresAt} + fl_host
//   POST /papi/admin/host-lock               -> {unlocked: false}, clears fl_host
//   GET  /papi/admin/host-status             -> {unlocked, expiresAt, configured}

import { z } from "zod";
import {
  clearHostCookie,
  hostCookie,
  hostPasswordConfigured,
  hostSessionExpiry,
  requireAdminAccount,
  unlockHost,
} from "../core/hostSession";
import { checkOrigin, json, readJson, type Router } from "../http";

const UnlockSchema = z.object({ password: z.string().min(1).max(1024) });

export function register(r: Router): void {
  r.post("/papi/admin/host-unlock", async (c) => {
    checkOrigin(c);
    const userId = await requireAdminAccount(c);
    const { password } = await readJson(c.req, UnlockSchema);
    const { token, expiresAt } = await unlockHost(
      c.env,
      c.req,
      userId,
      password,
    );
    return json({ unlocked: true, expiresAt }, 200, {
      "set-cookie": hostCookie(c.env, token),
    });
  });

  // No auth needed to drop one's own cookie.
  r.post("/papi/admin/host-lock", async (c) => {
    checkOrigin(c);
    return json({ unlocked: false, expiresAt: null }, 200, {
      "set-cookie": clearHostCookie(c.env),
    });
  });

  r.get("/papi/admin/host-status", async (c) => {
    const userId = await requireAdminAccount(c);
    const expiresAt = await hostSessionExpiry(c.env, c.req, userId);
    return json({
      unlocked: expiresAt !== null,
      expiresAt,
      configured: hostPasswordConfigured(c.env),
    });
  });
}
