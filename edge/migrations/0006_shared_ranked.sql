-- One shared ranked progression for 1v1 and 2v2 (owner request): both ranked
-- modes feed one 1..100 track. Ratings stay per mode in player_stats.
--
-- Existing per-mode XP is summed into the shared track, and a level claimed in
-- either mode counts as claimed (ranked.ts claimRanked checks ranked_claims,
-- so no level pays twice). Ledger rows keep their old per-mode refs.

CREATE TABLE ranked_progress_shared (
  user_id TEXT PRIMARY KEY,
  xp INTEGER NOT NULL DEFAULT 0 CHECK (xp >= 0)
);
INSERT INTO ranked_progress_shared (user_id, xp)
  SELECT user_id, sum(xp) FROM ranked_progress GROUP BY user_id;

CREATE TABLE ranked_claims_shared (
  user_id TEXT NOT NULL,
  level INTEGER NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (user_id, level)
);
INSERT INTO ranked_claims_shared (user_id, level, at)
  SELECT user_id, level, min(at) FROM ranked_claims GROUP BY user_id, level;

DROP TABLE ranked_progress;
DROP TABLE ranked_claims;
ALTER TABLE ranked_progress_shared RENAME TO ranked_progress;
ALTER TABLE ranked_claims_shared RENAME TO ranked_claims;
