-- Ranked ladder index (WP3, edge/src/core/economy/boards.ts buildLadder).
-- buildLadder writes `s.wins + s.losses >= 5` (the smallest LADDER_MIN_GAMES)
-- as a literal term, so SQLite can serve the ladder from this partial index:
-- it reads only players with enough games, already in elo order, instead of
-- scanning every player_stats row of the mode. Keep the 5 in step with
-- LADDER_INDEX_MIN_GAMES; a different literal makes SQLite ignore the index.

CREATE INDEX IF NOT EXISTS player_stats_ladder
  ON player_stats(mode, elo DESC)
  WHERE wins + losses >= 5;
