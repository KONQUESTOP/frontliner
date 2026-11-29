-- Plutonium and the daily store (edge/src/core/economy/store.ts,
-- packages/shared/src/FrontlinerStore.ts).
--
-- Plutonium is an earn-only currency: a few battle-pass levels, every 25th
-- ranked level and admin grants (tournament prizes) pay it; it has no
-- real-money source. Like CAPS it lives in the wallet, and every change to it
-- is a ledger row, so sum(ledger.d_plutonium) = wallets.plutonium.
ALTER TABLE wallets ADD COLUMN plutonium INTEGER NOT NULL DEFAULT 0 CHECK (plutonium >= 0);
ALTER TABLE ledger ADD COLUMN d_plutonium INTEGER NOT NULL DEFAULT 0;

-- One row per store purchase. `id` is the client's requestId (the idempotency
-- key, as for crate_opens); the ledger row (reason 'store', ref = id) is the
-- gate the purchase batch writes first. `day` is the UTC day of the rotation
-- the skin was bought from, which the daily purchase cap counts.
CREATE TABLE store_purchases (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  day INTEGER NOT NULL,
  skin_id TEXT NOT NULL REFERENCES skins(id),
  currency TEXT NOT NULL CHECK (currency IN ('plutonium', 'caps')),
  price INTEGER NOT NULL CHECK (price > 0),
  at INTEGER NOT NULL
);
CREATE INDEX store_purchases_user_day ON store_purchases(user_id, day);
