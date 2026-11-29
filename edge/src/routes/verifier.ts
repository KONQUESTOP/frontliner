// Verifier routes (§5.6), for the GitHub Actions replay job (§1 F2). Auth:
// header `x-verifier-key` equal to VERIFIER_KEY.
//
// A pending game that can never be replayed must not hold a slot in the
// queue: /pending skips games older than the room keeps their turns, the cron
// settles those (cron.ts), a /game/:id whose record is gone settles that game
// at once, and POST /verifier/abandon lets the job give up on one (for
// example a gitCommit it cannot build).

import {
  ApiErrorCode,
  VerifierResultRequestSchema,
} from "@openfront/shared/FrontlinerApiSchemas";
import { z } from "zod";
import { gameRoomStub } from "../core/contracts";
import { all, first } from "../core/db";
import {
  abandonPending,
  applyVerdict,
  VERIFY_PENDING_TTL_MS,
} from "../core/economy/verify";
import {
  HttpError,
  json,
  readJson,
  requireVerifier,
  type RequestContext,
  type Router,
} from "../http";

/** Pending games handed out per poll. */
export const VERIFIER_BATCH = 5;

/** POST /papi/verifier/abandon body. */
const VerifierAbandonRequestSchema = z.object({
  gameId: z.string().min(1).max(64),
});

/** Drops the room's kept turns once nothing will ask for them again. */
function dropRecord(c: RequestContext, gameId: string): void {
  c.ctx.waitUntil(
    gameRoomStub(c.env, gameId)
      .dropVerifierRecord()
      .catch((e: unknown) => console.warn("dropVerifierRecord failed", e)),
  );
}

export function register(r: Router): void {
  r.get("/papi/verifier/pending", async (c) => {
    requireVerifier(c);
    const rows = await all<{ game_id: string; git_commit: string }>(
      c.env.DB,
      `SELECT game_id, git_commit FROM games
        WHERE verify_state = 'pending' AND ingested_at >= ?
        ORDER BY ingested_at, game_id LIMIT ?`,
      Date.now() - VERIFY_PENDING_TTL_MS,
      VERIFIER_BATCH,
    );
    return json(
      rows.map((g) => ({ gameId: g.game_id, gitCommit: g.git_commit })),
    );
  });

  // The gzip GameRecord JSON the room kept (application/gzip, not
  // Content-Encoding: the verifier gunzips it itself).
  r.get("/papi/verifier/game/:id", async (c) => {
    requireVerifier(c);
    const id = c.params.id;
    const g = await first<{ verify_state: string }>(
      c.env.DB,
      `SELECT verify_state FROM games WHERE game_id = ?`,
      id,
    );
    if (!g || g.verify_state !== "pending") {
      throw new HttpError(404, ApiErrorCode.NotFound);
    }
    const bytes = await gameRoomStub(c.env, id).verifierRecord();
    if (!bytes) {
      // Nothing left to replay: settle it so it leaves the queue.
      await abandonPending(c.env.DB, id);
      throw new HttpError(404, ApiErrorCode.NotFound, "record gone");
    }
    return new Response(bytes, {
      headers: {
        "content-type": "application/gzip",
        "cache-control": "no-store",
      },
    });
  });

  r.post("/papi/verifier/result", async (c) => {
    requireVerifier(c);
    const body = await readJson(c.req, VerifierResultRequestSchema);
    const res = await applyVerdict(
      c.env.DB,
      body.gameId,
      body.winner,
      body.statsDigest,
    );
    if (res.status === "unknown")
      throw new HttpError(404, ApiErrorCode.NotFound);
    if (res.status === "not_pending") {
      throw new HttpError(409, "not_pending", undefined, {
        verifyState: res.verifyState,
      });
    }
    // The kept turns are no longer needed.
    dropRecord(c, body.gameId);
    return json({ gameId: body.gameId, ...res });
  });

  // The job cannot replay this game (e.g. it cannot build its gitCommit):
  // rejected without credit or strikes, and its result voided.
  r.post("/papi/verifier/abandon", async (c) => {
    requireVerifier(c);
    const body = await readJson(c.req, VerifierAbandonRequestSchema);
    if (!(await abandonPending(c.env.DB, body.gameId))) {
      const g = await first<{ verify_state: string }>(
        c.env.DB,
        `SELECT verify_state FROM games WHERE game_id = ?`,
        body.gameId,
      );
      if (!g) throw new HttpError(404, ApiErrorCode.NotFound);
      throw new HttpError(409, "not_pending", undefined, {
        verifyState: g.verify_state,
      });
    }
    dropRecord(c, body.gameId);
    return json({ gameId: body.gameId, status: "rejected" });
  });
}
