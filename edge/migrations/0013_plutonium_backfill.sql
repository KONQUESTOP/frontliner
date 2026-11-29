-- Back-pays the Plutonium of levels claimed before Plutonium existed.
--
-- Season 1 started before migration 0012, so players had already claimed
-- Free/Frontliner Pass and ranked levels that now pay Plutonium. A level's
-- Plutonium is ledgered under its own reason ('bp_pu' / 'ranked_pu', with the
-- level's usual ref: battlepass.ts, ranked.ts) instead of riding on the
-- claim's 'bp' / 'ranked' row. This credits it for every claim already in
-- bp_claims / ranked_claims, each with its ledger row, so
-- sum(ledger.d_plutonium) still equals wallets.plutonium. Refs already
-- ledgered are skipped, so the file can run again
-- (edge/test/plutoniumBackfill.test.ts does), and the claim paths pay any
-- level claimed after it ran.
--
-- The amounts are FrontlinerRewards.passPlutonium / rankedPlutonium as of
-- this migration; the test checks them against those functions.

DROP TABLE IF EXISTS _pu_owed;

CREATE TABLE _pu_owed (
  user_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  ref TEXT NOT NULL,
  amount INTEGER NOT NULL
);

-- Battle pass: (track, level, Plutonium).
INSERT INTO _pu_owed (user_id, reason, ref, amount)
WITH pu(track, level, amount) AS (VALUES
  ('free', 5, 5),
  ('free', 15, 5),
  ('free', 35, 5),
  ('free', 45, 10),
  ('free', 55, 5),
  ('free', 65, 5),
  ('free', 85, 5),
  ('free', 95, 10),
  ('premium', 5, 25),
  ('premium', 8, 20),
  ('premium', 15, 25),
  ('premium', 18, 20),
  ('premium', 28, 20),
  ('premium', 35, 25),
  ('premium', 38, 20),
  ('premium', 45, 25),
  ('premium', 48, 20),
  ('premium', 55, 25),
  ('premium', 58, 20),
  ('premium', 65, 25),
  ('premium', 68, 20),
  ('premium', 78, 20),
  ('premium', 85, 25),
  ('premium', 88, 20),
  ('premium', 95, 25),
  ('premium', 98, 20)
)
SELECT c.user_id, 'bp_pu', 's' || c.season_id || ':' || c.track || ':' || c.level, pu.amount
  FROM bp_claims c
  JOIN pu ON pu.track = c.track AND pu.level = c.level
  JOIN wallets w ON w.user_id = c.user_id;

-- Ranked: 25 on every 25th level.
INSERT INTO _pu_owed (user_id, reason, ref, amount)
SELECT c.user_id, 'ranked_pu', 'shared:' || c.level, 25
  FROM ranked_claims c
  JOIN wallets w ON w.user_id = c.user_id
 WHERE c.level IN (25, 50, 75, 100);

DELETE FROM _pu_owed
 WHERE EXISTS (SELECT 1 FROM ledger l
                WHERE l.user_id = _pu_owed.user_id AND l.reason = _pu_owed.reason
                  AND l.ref = _pu_owed.ref);

UPDATE wallets
   SET plutonium = plutonium + (SELECT sum(amount) FROM _pu_owed o WHERE o.user_id = wallets.user_id)
 WHERE user_id IN (SELECT user_id FROM _pu_owed);

INSERT INTO ledger (user_id, d_plutonium, reason, ref, at)
SELECT user_id, amount, reason, ref, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) FROM _pu_owed;

DROP TABLE _pu_owed;
