-- Games, players, stats, leaderboard cache (§3, §6.1).

CREATE TABLE games (
  game_id TEXT PRIMARY KEY,
  bucket TEXT NOT NULL
    CHECK (bucket IN ('1v1','2v2','ffa','team','hvn','clanwars','other')),
  ranked_type TEXT,
  map TEXT,
  private INTEGER NOT NULL,
  started_at INTEGER,
  duration_s INTEGER,
  human_count INTEGER NOT NULL,
  winner_json TEXT,
  stats_agreed INTEGER NOT NULL,
  git_commit TEXT NOT NULL,
  verify_state TEXT NOT NULL DEFAULT 'none'
    CHECK (verify_state IN ('none','pending','verified','rejected')),
  applied INTEGER NOT NULL DEFAULT 0,
  ingested_at INTEGER NOT NULL,
  matchmade INTEGER NOT NULL DEFAULT 0  -- 1 only for games the edge Matchmaking DO created
);
CREATE INDEX games_pending ON games(verify_state) WHERE verify_state = 'pending';
CREATE INDEX games_ingested ON games(ingested_at, game_id);

CREATE TABLE game_players (
  game_id TEXT NOT NULL REFERENCES games(game_id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  user_id TEXT,                        -- set only for authenticated clients
  username TEXT NOT NULL,
  clan_tag TEXT,
  team INTEGER,
  won INTEGER NOT NULL,
  ip_group TEXT,                       -- salted hash of /24, never returned
  vote TEXT,                           -- "winner|statsDigest" voted, for verifier strikes
  PRIMARY KEY (game_id, client_id)
);
CREATE INDEX game_players_user ON game_players(user_id, game_id);
CREATE INDEX game_players_clan ON game_players(clan_tag, game_id) WHERE clan_tag IS NOT NULL;

CREATE TABLE player_stats (
  user_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('1v1','2v2','ffa')),
  wins INTEGER NOT NULL DEFAULT 0,
  losses INTEGER NOT NULL DEFAULT 0,
  elo REAL NOT NULL DEFAULT 1000,
  peak_elo REAL NOT NULL DEFAULT 1000,
  last_game_at INTEGER,
  PRIMARY KEY (user_id, mode)
);
CREATE INDEX player_stats_board ON player_stats(mode, elo DESC);

CREATE TABLE clan_stats (
  tag TEXT NOT NULL,
  user_id TEXT NOT NULL,
  mode TEXT NOT NULL,
  wins INTEGER NOT NULL DEFAULT 0,
  games INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tag, user_id, mode)
);

CREATE TABLE board_cache (             -- filled by the */5 cron
  key TEXT PRIMARY KEY,
  json TEXT NOT NULL,
  at INTEGER NOT NULL
);
