-- CrazyGames accounts: a player signed in to CrazyGames gets an account keyed
-- by their CrazyGames userId (POST /papi/auth/crazygames). SQLite cannot
-- alter a CHECK constraint, so the identities table is rebuilt with the same
-- columns, rows and index. Nothing references identities.
CREATE TABLE identities_new (
  provider TEXT NOT NULL CHECK (provider IN ('discord','google','crazygames')),
  provider_user_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT,
  display_name TEXT,
  avatar TEXT,
  discriminator TEXT,
  linked_at INTEGER NOT NULL,
  PRIMARY KEY (provider, provider_user_id)
);
INSERT INTO identities_new (provider, provider_user_id, user_id, email, display_name, avatar, discriminator, linked_at)
  SELECT provider, provider_user_id, user_id, email, display_name, avatar, discriminator, linked_at FROM identities;
DROP TABLE identities;
ALTER TABLE identities_new RENAME TO identities;
CREATE INDEX identities_user ON identities(user_id);
