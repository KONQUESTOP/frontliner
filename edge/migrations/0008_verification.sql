-- Account verification (Guest / Member / Verified ✓), see edge/README.md
-- "Verification data we keep". Stores booleans, counts, dates and salted
-- hashes only: never an email address, an IP or the raw device id.

CREATE TABLE account_verification (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'none'
    CHECK (status IN ('none', 'verified', 'needs_review', 'revoked')),
  -- Who set 'verified': the automatic checks or an admin.
  source TEXT CHECK (source IN ('auto', 'admin')),
  -- Discord's `verified` flag at the last Discord sign-in: 1/0, NULL = never read.
  email_verified INTEGER CHECK (email_verified IN (0, 1)),
  -- Credited games (games.applied = 1), capped at the requirement.
  games INTEGER NOT NULL DEFAULT 0,
  evaluated_at INTEGER,
  verified_at INTEGER,
  -- When it went to needs_review.
  review_since INTEGER,
  -- The last admin decision: when, who (users.id or 'api_key') and why.
  decided_at INTEGER,
  decided_by TEXT,
  reason TEXT CHECK (reason IS NULL OR length(reason) <= 500)
);
CREATE INDEX account_verification_review
  ON account_verification (review_since) WHERE status = 'needs_review';

-- Anti-alt signals, kept 90 days (cron). kind 'ip': the same salted hash as
-- game_players.ip_group (IPv4 /24, IPv6 /48); kind 'dev': the salted hash of
-- the random first-party fl_did cookie.
CREATE TABLE account_signals (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('ip', 'dev')),
  hash TEXT NOT NULL,
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, kind, hash)
);
CREATE INDEX account_signals_hash ON account_signals (kind, hash, last_at);
CREATE INDEX account_signals_last ON account_signals (last_at);

-- A revoked or banned account that was deleted: the salted hash of its
-- Discord id, so re-creating the account goes to review instead of
-- auto-verifying.
CREATE TABLE verification_blocks (
  discord_hash TEXT PRIMARY KEY,
  at INTEGER NOT NULL
);
