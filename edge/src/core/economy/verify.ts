// The offline verifier's verdict (§1 F2, §5.6 POST /verifier/result).
//
// A pending game is one whose ranked result no two IPs agreed on. GitHub
// Actions replays it with the unmodified engine and posts the winner and
// stats digest it computed:
//   match    (same winner as the stored record) -> verified, credit applied
//   mismatch                                    -> rejected, no credit; the
//                                                  replay's winner replaces the
//                                                  stored one (games.winner_json,
//                                                  game_players.won)
// Either way, every account whose winner vote differs from the replay gets a
// strike; at 3 strikes a plain user becomes 'flagged'.

import type { Winner } from "@openfront/engine-api/Schemas";
import { evaluateAfterGame } from "../verification";
import { BOARDS_DIRTY_KEY } from "./boards";
import type { GameFacts } from "./gameCredit";
import {
  creditStatements,
  factsFromDb,
  ineligibleReason,
  planCredit,
  winnerClientIds,
} from "./gameCredit";

/**
 * How long a game stays pending: the room deletes its kept turns this long
 * after archiving (GameRoom VERIFIER_KEEP_MS, asserted equal in
 * verifier.test.ts), so after that nothing can replay it.
 */
export const VERIFY_PENDING_TTL_MS = 14 * 86_400_000;

/** Strikes after which a 'user' account becomes 'flagged'. */
export const STRIKES_TO_FLAG = 3;

/**
 * The vote key, as the Node GameServer computes it (Consensus.voteKey):
 * JSON.stringify([winner ?? null, statsDigest]).
 */
export function voteKey(winner: Winner, statsDigest: string): string {
  return JSON.stringify([winner ?? null, statsDigest]);
}

/**
 * Whether a stored vote names this result. Accepts the Consensus.voteKey form
 * and the "winnerJson|statsDigest" form the contract comment describes.
 */
export function voteMatches(
  vote: string,
  winner: Winner,
  statsDigest: string,
): boolean {
  if (vote === voteKey(winner, statsDigest)) return true;
  const i = vote.lastIndexOf("|");
  if (i < 0) return false;
  return (
    vote.slice(0, i) === JSON.stringify(winner ?? null) &&
    vote.slice(i + 1) === statsDigest
  );
}

function sameWinner(stored: string | null, winner: Winner): boolean {
  const a = stored === null ? null : (JSON.parse(stored) as unknown);
  return JSON.stringify(a ?? null) === JSON.stringify(winner ?? null);
}

export type VerdictResult =
  | { status: "unknown" }
  | { status: "not_pending"; verifyState: string }
  | {
      status: "verified" | "rejected";
      credited: string[];
      struck: string[];
      reason?: string;
    };

export async function applyVerdict(
  db: D1Database,
  gameId: string,
  winner: Winner,
  statsDigest: string,
  now: number = Date.now(),
): Promise<VerdictResult> {
  const stored = await factsFromDb(db, gameId);
  if (!stored) return { status: "unknown" };
  if (stored.verifyState !== "pending") {
    return { status: "not_pending", verifyState: stored.verifyState };
  }
  const match = sameWinner(stored.facts.winnerJson, winner);
  const struck = [
    ...new Set(
      stored.facts.players.flatMap((p) =>
        p.userId !== null &&
        p.vote !== null &&
        !voteMatches(p.vote, winner, statsDigest)
          ? [p.userId]
          : [],
      ),
    ),
  ];

  const PENDING = `EXISTS (SELECT 1 FROM games WHERE game_id = ?1 AND verify_state = 'pending')`;
  const stmts: D1PreparedStatement[] = [];
  let creditedIdx = -1;
  let reason: string | undefined;
  let eligible = false;
  if (match) {
    // The replay agrees with the record: judge it as an agreed game.
    const facts: GameFacts = { ...stored.facts, statsAgreed: true };
    const r = ineligibleReason(facts);
    eligible = r === null;
    if (r !== null) reason = r;
    if (eligible) {
      const rows = await planCredit(db, facts, now);
      const credit = await creditStatements(db, facts, rows, "pending", now);
      creditedIdx = stmts.length;
      stmts.push(credit.creditedQuery, ...credit.writes);
      // Stats changed without a new games row: tell the board cron.
      stmts.push(
        db
          .prepare(
            `INSERT INTO board_cache (key, json, at) VALUES (?, '{}', ?)
             ON CONFLICT (key) DO UPDATE SET at = excluded.at`,
          )
          .bind(BOARDS_DIRTY_KEY, now),
      );
    }
  } else {
    // The replay overturns the record: its winner replaces the voted one, so
    // the history, /game/:id and clan lists show the real result.
    stmts.push(
      db
        .prepare(
          `UPDATE game_players
              SET won = client_id IN (SELECT value FROM json_each(?2))
            WHERE game_id = ?1 AND ${PENDING}`,
        )
        .bind(gameId, JSON.stringify([...winnerClientIds(winner)])),
    );
  }
  if (struck.length > 0) {
    stmts.push(
      db
        .prepare(
          `UPDATE users SET strikes = strikes + 1,
                  role = CASE WHEN strikes + 1 >= ${STRIKES_TO_FLAG} AND role = 'user'
                              THEN 'flagged' ELSE role END
            WHERE id IN (SELECT value FROM json_each(?2)) AND ${PENDING}`,
        )
        .bind(gameId, JSON.stringify(struck)),
    );
  }
  // Last: flip the gate.
  const finalIdx = stmts.length;
  stmts.push(
    db
      .prepare(
        `UPDATE games SET verify_state = ?2, applied = ?3, stats_agreed = ?4,
                winner_json = CASE WHEN ?4 = 1 THEN winner_json ELSE ?5 END
          WHERE game_id = ?1 AND verify_state = 'pending'`,
      )
      .bind(
        gameId,
        match ? "verified" : "rejected",
        eligible ? 1 : 0,
        match ? 1 : 0,
        winner === undefined || winner === null ? null : JSON.stringify(winner),
      ),
  );
  const results = await db.batch(stmts);
  if ((results[finalIdx].meta?.changes ?? 0) === 0) {
    // A racing verdict got there first.
    const again = await factsFromDb(db, gameId);
    return {
      status: "not_pending",
      verifyState: again?.verifyState ?? "unknown",
    };
  }
  const credited =
    creditedIdx >= 0
      ? ((results[creditedIdx].results ?? []) as { u: string }[]).map(
          (r) => r.u,
        )
      : [];
  // A verified game is a credited game for account verification.
  await evaluateAfterGame(db, credited, now);
  return {
    status: match ? "verified" : "rejected",
    credited,
    struck,
    ...(reason ? { reason } : {}),
  };
}

/**
 * Settles a pending game the verifier can never replay (its kept turns are
 * gone, or the job cannot build its gitCommit): rejected, no credit, no
 * strikes. The disputed result is voided (no winner, nobody won), so the
 * history shows it as incomplete. False when it was not pending.
 */
export async function abandonPending(
  db: D1Database,
  gameId: string,
): Promise<boolean> {
  const res = await db.batch([
    db
      .prepare(
        `UPDATE game_players SET won = 0 WHERE game_id = ?1 AND EXISTS
           (SELECT 1 FROM games WHERE game_id = ?1 AND verify_state = 'pending')`,
      )
      .bind(gameId),
    db
      .prepare(
        `UPDATE games SET verify_state = 'rejected', applied = 0, winner_json = NULL
          WHERE game_id = ? AND verify_state = 'pending'`,
      )
      .bind(gameId),
  ]);
  return (res[1].meta?.changes ?? 0) > 0;
}

/**
 * The cron step: abandons every pending game ingested before `cutoff` (the
 * room has deleted its kept turns by then), so they stop occupying the
 * verifier's queue. Returns how many it settled.
 */
export async function expirePending(
  db: D1Database,
  cutoff: number,
): Promise<number> {
  const res = await db.batch([
    db
      .prepare(
        `UPDATE game_players SET won = 0 WHERE game_id IN
           (SELECT game_id FROM games WHERE verify_state = 'pending' AND ingested_at < ?)`,
      )
      .bind(cutoff),
    db
      .prepare(
        `UPDATE games SET verify_state = 'rejected', applied = 0, winner_json = NULL
          WHERE verify_state = 'pending' AND ingested_at < ?`,
      )
      .bind(cutoff),
  ]);
  return res[1].meta?.changes ?? 0;
}
