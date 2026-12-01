-- Friends and presence (round 2; edge/src/core/friends.ts, routes/friends.ts,
-- party/UserInbox.ts). Times are ms epoch. Every read joins users and skips
-- deleted accounts, so a soft-deleted account's rows simply stop showing.

-- Two rows per friendship (a->b and b->a): "my friends" is one index range.
CREATE TABLE IF NOT EXISTS friendships (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  friend_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, friend_id)
) WITHOUT ROWID;

-- A pending request from_id -> to_id (deleted on accept, decline, withdraw).
CREATE TABLE IF NOT EXISTS friend_requests (
  from_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (from_id, to_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS friend_requests_to ON friend_requests(to_id, created_at);

-- Mirrored by each account's UserInbox: row absent = offline. A row older
-- than PRESENCE_TTL_MS reads as offline too (a lost close, e.g. on a deploy).
CREATE TABLE IF NOT EXISTS presence (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('online','in_game')),
  at INTEGER NOT NULL
) WITHOUT ROWID;
