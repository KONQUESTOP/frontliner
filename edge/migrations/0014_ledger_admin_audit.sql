-- Who made an admin grant, and why (edge/src/core/economy/admin.ts).
--
-- `actor`: 'api_key' or 'user:<users.id>' (the requireAdmin principal).
-- `note`: the grant's note, e.g. "tournament:spring-cup:1st". Grants before
-- this migration kept the note as the prefix of their ref instead.
-- Both are NULL on every other ledger row.
ALTER TABLE ledger ADD COLUMN actor TEXT;
ALTER TABLE ledger ADD COLUMN note TEXT;
