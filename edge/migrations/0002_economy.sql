-- Skins, wallets, battle pass, ranked progression, crates, ledger (§3, §6).

CREATE TABLE skins (
  id TEXT PRIMARY KEY,
  rarity TEXT NOT NULL CHECK (rarity IN ('common','rare','epic','legendary')),
  url TEXT NOT NULL,
  tiled INTEGER NOT NULL DEFAULT 1,
  ranked_only INTEGER NOT NULL DEFAULT 0,
  crate_pool TEXT CHECK (crate_pool IN ('common','rare') OR crate_pool IS NULL),
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE wallets (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  caps INTEGER NOT NULL DEFAULT 0 CHECK (caps >= 0),
  common_tickets INTEGER NOT NULL DEFAULT 0 CHECK (common_tickets >= 0),
  rare_tickets INTEGER NOT NULL DEFAULT 0 CHECK (rare_tickets >= 0)
);

CREATE TABLE owned_skins (
  user_id TEXT NOT NULL,
  skin_id TEXT NOT NULL REFERENCES skins(id),
  count INTEGER NOT NULL DEFAULT 1 CHECK (count >= 1),
  source TEXT NOT NULL,                -- crate | pass | ranked | admin
  first_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, skin_id)
);

CREATE TABLE equipped (
  user_id TEXT NOT NULL,
  slot TEXT NOT NULL,                  -- skin | pattern
  item TEXT NOT NULL,
  PRIMARY KEY (user_id, slot)
);

CREATE TABLE seasons (
  id INTEGER PRIMARY KEY,
  starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL,
  max_level INTEGER NOT NULL DEFAULT 50,
  xp_per_level INTEGER NOT NULL DEFAULT 1000,
  premium_price_caps INTEGER           -- NULL = premium not for sale
);

CREATE TABLE bp_progress (             -- level = levelForXp(xp) (packages/shared/src/FrontlinerRewards.ts)
  user_id TEXT NOT NULL,
  season_id INTEGER NOT NULL,
  xp INTEGER NOT NULL DEFAULT 0 CHECK (xp >= 0),
  premium INTEGER NOT NULL DEFAULT 0,
  xp_day INTEGER NOT NULL DEFAULT 0,   -- UTC day number of xp_today
  xp_today INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, season_id)
);

CREATE TABLE bp_claims (
  user_id TEXT NOT NULL,
  season_id INTEGER NOT NULL,
  track TEXT NOT NULL CHECK (track IN ('free','premium')),
  level INTEGER NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (user_id, season_id, track, level)
);

CREATE TABLE ranked_progress (
  user_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('1v1','2v2')),
  xp INTEGER NOT NULL DEFAULT 0 CHECK (xp >= 0),
  PRIMARY KEY (user_id, mode)
);

CREATE TABLE ranked_claims (
  user_id TEXT NOT NULL,
  mode TEXT NOT NULL,
  level INTEGER NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (user_id, mode, level)
);

CREATE TABLE crate_opens (
  id TEXT PRIMARY KEY,                 -- client requestId (uuid) = idempotency key
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('common','rare')),
  roll_ppm INTEGER NOT NULL,
  pick INTEGER,
  result_skin TEXT,
  duplicate INTEGER NOT NULL DEFAULT 0,
  at INTEGER NOT NULL
);
CREATE INDEX crate_opens_user ON crate_opens(user_id, at);

CREATE TABLE ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  d_caps INTEGER NOT NULL DEFAULT 0,
  d_common INTEGER NOT NULL DEFAULT 0,
  d_rare INTEGER NOT NULL DEFAULT 0,
  reason TEXT NOT NULL,
  ref TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE UNIQUE INDEX ledger_once ON ledger(user_id, reason, ref);   -- every credit idempotent
