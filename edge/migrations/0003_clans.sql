-- Clans (§5.3). Tags are stored UPPERCASE.

CREATE TABLE clans (
  tag TEXT PRIMARY KEY CHECK (length(tag) BETWEEN 2 AND 5 AND tag = upper(tag)),
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  discord_url TEXT,
  is_open INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX clans_created_by ON clans(created_by, created_at);

CREATE TABLE clan_members (            -- one clan per player (primary key)
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  tag TEXT NOT NULL REFERENCES clans(tag) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('leader','officer','member')),
  joined_at INTEGER NOT NULL
);
CREATE INDEX clan_members_tag ON clan_members(tag, role);
CREATE UNIQUE INDEX clan_one_leader ON clan_members(tag) WHERE role = 'leader';

CREATE TABLE clan_requests (
  user_id TEXT NOT NULL,
  tag TEXT NOT NULL REFERENCES clans(tag) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, tag)
);
CREATE INDEX clan_requests_tag ON clan_requests(tag, created_at);

CREATE TABLE clan_bans (
  tag TEXT NOT NULL REFERENCES clans(tag) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  banned_by TEXT NOT NULL,
  reason TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (tag, user_id)
);
