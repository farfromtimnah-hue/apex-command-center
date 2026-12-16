-- Security bug S3 (2026-12-16): the sign-in return of ABC Supply, Thumbtack and
-- Facebook no longer writes the connection by itself. What the provider gave is
-- held here, sealed, for 15 minutes, and is written only when a browser that is
-- signed in to the SAME business sends the one-time finish code it was handed.
-- Only the hash of that code is stored. A row is deleted the moment it is used,
-- refused or found expired.
--
-- Adds one table and changes nothing else. While this table does not exist the
-- Worker keeps writing the connection at the return, as before, so a deploy
-- ahead of this migration cannot stop anyone from connecting.
CREATE TABLE IF NOT EXISTS gm_connect_finish (
  finish_hash    TEXT PRIMARY KEY,
  provider       TEXT NOT NULL,
  client_id      TEXT NOT NULL,
  payload_sealed TEXT NOT NULL,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_gm_connect_finish_client ON gm_connect_finish (provider, client_id);
