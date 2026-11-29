-- Economy caps (docs/Frontliner-Security-Audit-1.md #4, #6, #17).
--
-- users.mut_*: the per-user daily mutation counters (edge/src/http.ts
-- mutationTokenStatement), kept in the users row the token bucket already
-- writes, so a capped mutation costs no extra row write. mut_day is the UTC day
-- number the counters belong to; a new day starts them at 0.
ALTER TABLE users ADD COLUMN mut_day INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN mut_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN mut_equip INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN mut_claim INTEGER NOT NULL DEFAULT 0;

-- ranked_progress.rx_*: the daily ranked-XP cap, the same way bp_progress
-- caps battle-pass XP (edge/src/core/economy/gameCredit.ts).
ALTER TABLE ranked_progress ADD COLUMN rx_day INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ranked_progress ADD COLUMN rx_today INTEGER NOT NULL DEFAULT 0;
