-- Tournament matches (edge/src/core/tournamentMatches.ts): games the host
-- creates inside a tournament. Each open match is a private GameRoom lobby
-- listed only on its tournament page. `tournament_ref` is a static
-- tournament's slug (src/client/tournaments/Tournaments.ts) or a tournaments
-- row id. Separate from clans and leaderboards on purpose.
-- Times are INTEGER milliseconds since the epoch.

CREATE TABLE tournament_matches (
  id TEXT PRIMARY KEY,                         -- 10-char base62
  tournament_ref TEXT NOT NULL CHECK (length(tournament_ref) BETWEEN 1 AND 64),
  label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 80),
  bracket TEXT CHECK (bracket IS NULL OR length(bracket) <= 32),
  status TEXT NOT NULL DEFAULT 'scheduled'
    CHECK (status IN ('scheduled', 'lobby', 'live', 'finished', 'cancelled')),
  entry TEXT NOT NULL DEFAULT 'open' CHECK (entry IN ('open', 'registered')),
  -- JSON array of tournament_teams ids (entry = 'registered').
  teams_json TEXT,
  -- JSON of the validated match config (map, mode, teams, modifiers).
  config_json TEXT NOT NULL,
  scheduled_at INTEGER,                        -- NULL = the host presses Start
  game_id TEXT,                                -- the open room, if any
  winner_json TEXT,                            -- {kind, name, players, teamTag?}
  created_by TEXT NOT NULL,                    -- users.id or 'api_key' (never sent)
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER
);
CREATE INDEX tournament_matches_ref ON tournament_matches (tournament_ref, created_at);
CREATE INDEX tournament_matches_status ON tournament_matches (status, scheduled_at);
CREATE INDEX tournament_matches_game ON tournament_matches (game_id);
