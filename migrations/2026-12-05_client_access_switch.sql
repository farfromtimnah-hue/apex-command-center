-- Run B phase 11: a switch that turns off a business's access.
-- Add only. NOT applied to the live database by the build: apply by hand.
-- Until it is applied every business stays ON (a failed read means on).
--   npx wrangler d1 execute apex-command-center --remote --file migrations/2026-12-05_client_access_switch.sql

-- A row means the business is OFF. No row means ON.
CREATE TABLE IF NOT EXISTS client_access_off (
  client_id   TEXT PRIMARY KEY,
  off_at      TEXT NOT NULL,
  off_by      TEXT NOT NULL,
  off_by_role TEXT,
  source      TEXT NOT NULL
);

-- One row for every turn off and every turn on.
CREATE TABLE IF NOT EXISTS client_access_history (
  id        TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  action    TEXT NOT NULL CHECK (action IN ('off', 'on')),
  at        TEXT NOT NULL,
  by        TEXT NOT NULL,
  source    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_client_access_history ON client_access_history (client_id, action, at);

-- One time tokens that let a locked out Business System person ask for
-- deletion. Only the SHA-256 of a token is stored.
CREATE TABLE IF NOT EXISTS client_access_delete_tokens (
  token_hash TEXT PRIMARY KEY,
  client_id  TEXT NOT NULL,
  login_name TEXT NOT NULL,
  login_role TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at    TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_client_access_delete_tokens ON client_access_delete_tokens (client_id, login_name, created_at);
