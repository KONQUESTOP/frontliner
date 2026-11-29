-- Bot accounts (POST /papi/admin/bots): created by an admin, no OAuth
-- identity, tokens minted by the admin API only. Internal: never returned by
-- any public API. A bot is exempt from the per-IP seat cap and the
-- same-network credit rule (it counts as its own person) and records no
-- anti-alt signals, so it never links to a real player.
ALTER TABLE users ADD COLUMN is_bot INTEGER NOT NULL DEFAULT 0 CHECK (is_bot IN (0, 1));
CREATE INDEX users_bots ON users(created_at) WHERE is_bot = 1;
