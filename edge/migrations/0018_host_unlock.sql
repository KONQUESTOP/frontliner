-- Host-panel password tries (core/hostSession.ts): failed unlocks per admin
-- account and client IP, keyed by HMAC(IP_HASH_SALT, account + IP /56), in a
-- fixed 15-minute window from the first counted try. 5 in a window locks
-- that key until the window ends; a correct password deletes the row.
CREATE TABLE IF NOT EXISTS host_unlock_attempts (
  key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  failures INTEGER NOT NULL
);
