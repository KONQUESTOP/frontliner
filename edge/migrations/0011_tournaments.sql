-- In-game tournament sign-ups (edge/src/core/tournaments.ts). Separate from
-- clans and leaderboards on purpose: a tournament team is its own roster.
-- Times are INTEGER milliseconds since the epoch.

CREATE TABLE tournaments (
  id TEXT PRIMARY KEY,                         -- 10-char base62
  name TEXT NOT NULL CHECK (length(name) BETWEEN 3 AND 80),
  format TEXT NOT NULL CHECK (format IN ('solo', 'duos', 'trios', 'squads')),
  team_size INTEGER NOT NULL CHECK (team_size BETWEEN 1 AND 4),
  subs_allowed INTEGER NOT NULL DEFAULT 0 CHECK (subs_allowed BETWEEN 0 AND 4),
  max_teams INTEGER NOT NULL CHECK (max_teams BETWEEN 2 AND 512),
  reg_opens_at INTEGER,                        -- NULL = as soon as status is open
  reg_closes_at INTEGER NOT NULL,
  starts_at INTEGER,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'open', 'closed', 'live', 'finished')),
  rules TEXT CHECK (rules IS NULL OR length(rules) <= 4000),
  prize TEXT CHECK (prize IS NULL OR length(prize) <= 500),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX tournaments_status ON tournaments (status, reg_closes_at);

CREATE TABLE tournament_teams (
  id TEXT PRIMARY KEY,
  tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 3 AND 32),
  tag TEXT NOT NULL CHECK (length(tag) BETWEEN 2 AND 5),  -- upper case
  captain_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
-- Tag and name are unique among the teams still in the running, so a
-- withdrawn or rejected team frees them.
CREATE UNIQUE INDEX tournament_teams_tag ON tournament_teams (tournament_id, tag)
  WHERE status IN ('pending', 'approved');
CREATE UNIQUE INDEX tournament_teams_name ON tournament_teams (tournament_id, lower(name))
  WHERE status IN ('pending', 'approved');
CREATE INDEX tournament_teams_captain ON tournament_teams (captain_id);

CREATE TABLE tournament_members (
  team_id TEXT NOT NULL REFERENCES tournament_teams(id) ON DELETE CASCADE,
  tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('player', 'sub')),
  state TEXT NOT NULL CHECK (state IN ('invited', 'accepted', 'declined')),
  invited_at INTEGER NOT NULL,
  responded_at INTEGER,
  PRIMARY KEY (team_id, user_id)
);
CREATE INDEX tournament_members_user ON tournament_members (user_id, state);
CREATE INDEX tournament_members_tournament ON tournament_members (tournament_id, user_id);
