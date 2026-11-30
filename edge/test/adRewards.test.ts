// POST /papi/ads/reward: an ad the player chose to watch on CrazyGames pays
// CAPS or battle pass XP, bounded per day and by a cooldown, and only for a
// CrazyGames session.

import {
  AD_REWARD_COOLDOWN_MS,
  AD_REWARDS,
} from "@openfront/shared/FrontlinerAdRewards";
import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { grantAdReward } from "../src/core/economy/adRewards";
import { authHeaders, createUser, tokenFor } from "./helpers";

const BASE = "http://localhost:8787";

async function reward(token: string, kind: "caps" | "bp") {
  return SELF.fetch(`${BASE}/papi/ads/reward`, {
    method: "POST",
    headers: { ...authHeaders(token), "content-type": "application/json" },
    body: JSON.stringify({ kind }),
  });
}

const caps = async (id: string) =>
  (
    await env.DB.prepare(`SELECT caps FROM wallets WHERE user_id = ?`)
      .bind(id)
      .first<{ caps: number }>()
  )?.caps ?? 0;

const xp = async (id: string) =>
  (
    await env.DB.prepare(
      `SELECT sum(xp) AS xp FROM bp_progress WHERE user_id = ?`,
    )
      .bind(id)
      .first<{ xp: number | null }>()
  )?.xp ?? 0;

describe("ad rewards", () => {
  it("pays CAPS to a CrazyGames session, then waits out the cooldown", async () => {
    const u = await createUser();
    const token = await tokenFor(u, "crazygames");
    const before = await caps(u.id);
    const res = await reward(token, "caps");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: true,
      kind: "caps",
      amount: AD_REWARDS.caps.amount,
      left: AD_REWARDS.caps.perDay - 1,
    });
    expect(await caps(u.id)).toBe(before + AD_REWARDS.caps.amount);
    // A second ad right away is refused and pays nothing.
    const again = await reward(token, "bp");
    expect(again.status).toBe(429);
    expect(await caps(u.id)).toBe(before + AD_REWARDS.caps.amount);
  });

  it("refuses a session that is not CrazyGames", async () => {
    const u = await createUser();
    const res = await reward(await tokenFor(u, "discord"), "caps");
    expect(res.status).toBe(403);
  });

  it("caps each kind per UTC day and pays battle pass XP", async () => {
    const u = await createUser();
    const day = Date.UTC(2026, 11, 1, 0, 0, 0);
    const step = AD_REWARD_COOLDOWN_MS + 1;
    for (let i = 0; i < AD_REWARDS.bp.perDay; i++) {
      const r = await grantAdReward(env.DB, u.id, "bp", day + i * step);
      expect(r.ok).toBe(true);
    }
    expect(await xp(u.id)).toBe(AD_REWARDS.bp.perDay * AD_REWARDS.bp.amount);
    const over = await grantAdReward(
      env.DB,
      u.id,
      "bp",
      day + AD_REWARDS.bp.perDay * step,
    );
    expect(over).toEqual({ ok: false, reason: "daily_limit" });
    // The next UTC day starts again.
    const next = await grantAdReward(env.DB, u.id, "bp", day + 86_400_000);
    expect(next.ok).toBe(true);
  });

  it("two racing requests for different kinds pay once (shared cooldown)", async () => {
    const u = await createUser();
    const now = Date.UTC(2026, 11, 3, 12);
    const [a, b] = await Promise.all([
      grantAdReward(env.DB, u.id, "caps", now),
      grantAdReward(env.DB, u.id, "bp", now),
    ]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
  });

  it("two racing requests for the same reward pay once", async () => {
    const u = await createUser();
    const now = Date.UTC(2026, 11, 2, 12);
    const [a, b] = await Promise.all([
      grantAdReward(env.DB, u.id, "caps", now),
      grantAdReward(env.DB, u.id, "caps", now),
    ]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    expect(await caps(u.id)).toBe(AD_REWARDS.caps.amount);
  });
});
