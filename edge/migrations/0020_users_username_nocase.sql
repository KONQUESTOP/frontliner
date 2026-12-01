-- Party invites look a player up by username, any case (edge/src/party/PartyRoom.ts).
CREATE INDEX IF NOT EXISTS users_username_nocase ON users(username COLLATE NOCASE) WHERE deleted_at IS NULL;
