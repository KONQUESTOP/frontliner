-- Accounts, identities, sessions (docs/Frontliner-Cloudflare.md §3, §4).
-- Never edit a migration after it has been applied: add a new one.
-- Ids are TEXT, times are INTEGER milliseconds since the epoch.

CREATE TABLE users (
  id TEXT PRIMARY KEY,                 -- dashed UUID = JWT sub (base64url of bytes) = GameRecord persistentID
  public_id TEXT NOT NULL UNIQUE,      -- 10-char base62, the only public id
  username TEXT,
  role TEXT NOT NULL DEFAULT 'user'
    CHECK (role IN ('user','mod','admin','root','flagged','banned')),
  created_at INTEGER NOT NULL,
  last_login_at INTEGER,
  deleted_at INTEGER,
  strikes INTEGER NOT NULL DEFAULT 0,  -- wrong-vote strikes from the verifier
  rl_tokens REAL NOT NULL DEFAULT 30,  -- mutation token bucket (burst 30, 1 per 2 s)
  rl_at INTEGER NOT NULL DEFAULT 0,
  created_ip_hash TEXT                 -- salted IP hash at sign-up (max 3 new users per IP per day)
);
CREATE INDEX users_created_ip ON users(created_ip_hash, created_at) WHERE created_ip_hash IS NOT NULL;

CREATE TABLE identities (
  provider TEXT NOT NULL CHECK (provider IN ('discord','google')),
  provider_user_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT,                          -- never public
  display_name TEXT,
  avatar TEXT,
  discriminator TEXT,
  linked_at INTEGER NOT NULL,
  PRIMARY KEY (provider, provider_user_id)
);
CREATE INDEX identities_user ON identities(user_id);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,                 -- random 16B b64url (public half of the fl_rt cookie)
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  secret_hash TEXT NOT NULL,           -- sha256(secret)
  prev_secret_hash TEXT,
  rotated_at INTEGER,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  user_agent TEXT
);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE INDEX sessions_expiry ON sessions(expires_at);

CREATE TABLE join_passes (             -- 6 h Turnstile pass
  user_id TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, ip_hash)
);
