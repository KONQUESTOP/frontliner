-- Friend-request abuse limits (edge/src/core/friends.ts).

-- One row per request sent, kept after the request is accepted, declined or
-- withdrawn, so withdrawing and asking again still counts against
-- FRIEND_REQUESTS_PER_WINDOW and the per-pair cap. Rows older than a day are
-- pruned by the sender's next request.
CREATE TABLE IF NOT EXISTS friend_request_log (
  from_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS friend_request_log_from
  ON friend_request_log(from_id, created_at);

-- A declined request: the sender may not ask the same account again for
-- FRIEND_DECLINE_COOLDOWN_MS.
CREATE TABLE IF NOT EXISTS friend_declines (
  from_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  PRIMARY KEY (from_id, to_id)
) WITHOUT ROWID;

-- user_id blocked blocked_id: no friend requests and no party invites from
-- blocked_id reach user_id. Removed when user_id adds blocked_id again.
CREATE TABLE IF NOT EXISTS friend_blocks (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, blocked_id)
) WITHOUT ROWID;
