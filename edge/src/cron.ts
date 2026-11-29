// The */5 cron (§2): leaderboard and clan-skill cache refresh (only when
// something changed, see boards.ts), the observed crate counters, expiry of
// pending games nothing can verify any more, plus cleanup of rows nobody needs
// any more. Each step is isolated so one failure does not skip the rest.

import { refreshBoards } from "./core/economy/boards";
import { refreshCrateOdds } from "./core/economy/crates";
import { expirePending, VERIFY_PENDING_TTL_MS } from "./core/economy/verify";
import type { Env } from "./env";

/** Per-game XP records (board_cache 'gxp:*') kept this long for /users/@me/xp/:gameId. */
export const GAME_XP_RECORD_TTL_MS = 30 * 86_400_000;

export async function cleanup(db: D1Database, now: number): Promise<void> {
  await db.batch([
    db.prepare(`DELETE FROM sessions WHERE expires_at < ?`).bind(now),
    db.prepare(`DELETE FROM join_passes WHERE expires_at < ?`).bind(now),
    // 'gxp:' .. 'gxp;' is the key prefix range (';' follows ':').
    db
      .prepare(
        `DELETE FROM board_cache WHERE key >= 'gxp:' AND key < 'gxp;' AND at < ?`,
      )
      .bind(now - GAME_XP_RECORD_TTL_MS),
  ]);
}

export async function runCron(
  controller: ScheduledController,
  env: Env,
  _ctx: ExecutionContext,
): Promise<void> {
  const now = controller.scheduledTime || Date.now();
  for (const [name, step] of [
    ["boards", () => refreshBoards(env.DB, now)],
    ["crateodds", () => refreshCrateOdds(env.DB, now)],
    ["verifier", () => expirePending(env.DB, now - VERIFY_PENDING_TTL_MS)],
    ["cleanup", () => cleanup(env.DB, now)],
  ] as const) {
    try {
      await step();
    } catch (e) {
      console.error(`cron ${name} failed`, e);
    }
  }
}
