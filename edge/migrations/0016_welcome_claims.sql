-- The welcome bonus is once per sign-in identity, not only per account
-- (economy/welcome.ts). An account whose welcome bonus was decided (paid or
-- skipped) leaves, when it is deleted, a salted hash of each of its Discord /
-- Google identities here, so deleting the account and signing in again with
-- the same Discord or Google account cannot be paid a second time. Only the
-- HMAC (IP_HASH_SALT) is kept, never the provider id. Kept for good.
CREATE TABLE IF NOT EXISTS welcome_claims (
  identity_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,   -- the account that held it (deleted or live)
  at INTEGER NOT NULL
);
-- A deleted account that was paid also leaves its device / ip signal hashes
-- here ('dev:' / 'ip:' + the already-salted signal hash, `at` = the signal's
-- last_at), so a new alt on the same device or network is still linked to it;
-- the cron drops those after SIGNAL_RETENTION_MS like account_signals.
