-- Owner decision (2026-11-29): ladders show players from 3 games (was 5/5/10)
-- while the player base is small. The partial index must use the same literal
-- as buildLadder's `s.wins + s.losses >= 3` (LADDER_INDEX_MIN_GAMES).
DROP INDEX IF EXISTS player_stats_ladder;
CREATE INDEX IF NOT EXISTS player_stats_ladder ON player_stats(mode, elo DESC) WHERE wins + losses >= 3;
