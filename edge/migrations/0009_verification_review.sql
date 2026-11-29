-- Account verification hardening (see edge/README.md "Verification data we
-- keep"). Still booleans, short codes and salted hashes only.

-- Why an account sits in needs_review, for admins (never sent to the player):
-- 'device' / 'network' (linked at evaluation), 'linked_later' (a verified
-- account that later shared a signal with an older verified one),
-- 'discord_block' (the Discord id belonged to a deleted account that was
-- revoked, banned, flagged or under review), 'network_risk' (every sign-in
-- came from a hosting / VPN network).
ALTER TABLE account_verification ADD COLUMN review_reason TEXT
  CHECK (review_reason IS NULL OR review_reason IN
    ('device', 'network', 'linked_later', 'discord_block', 'network_risk'));

-- 1 = every sign-in or refresh seen so far came from a hosting / VPN network
-- (Cloudflare's ASN), 0 = at least one did not, NULL = unknown.
ALTER TABLE account_verification ADD COLUMN network_risk INTEGER
  CHECK (network_risk IS NULL OR network_risk IN (0, 1));

-- What the deleted account was when it left: 'revoked', 'needs_review',
-- 'banned' or 'flagged'.
ALTER TABLE verification_blocks ADD COLUMN reason TEXT;
