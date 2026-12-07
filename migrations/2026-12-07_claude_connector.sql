-- Apex connector for Claude, connector run 1 of 3: the connector's own tables.
-- Add only: new tables, their two triggers and their own indexes. It changes
-- no existing table and writes no row.
-- NOT applied to any database by the build: apply by hand, later.
-- Changed by run 2 (still not applied): ai_connections gained code_challenge
-- and exchanged_at; the table ai_auth_codes and its index are gone (a code is
-- a signed credential and its single use is kept in the counter object of the
-- business); the index of ai_connections is now on (client_id, token_gen), and
-- two partial indexes were added (live connections, assistant rows not ended).
-- Changed by run 3 (still not applied): the delete trigger of ai_action_log
-- (ai_action_log_no_delete) now lets ONE kind of row go: a row older than 30
-- days whose business no longer exists (no clients row). Every other delete is
-- still refused. And the new table ai_alert_marks (one row per kind of urgent
-- alert, so an alert goes out at most once an hour).
--
-- BEFORE APPLYING, read only checks on the live database (each changes nothing):
--   PRAGMA table_info(ai_connections);
--   SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'ai_action_log_no_delete';
-- If ai_connections already exists and lacks a column, add it by hand first,
-- one line per missing column:
--   ALTER TABLE ai_connections ADD COLUMN code_challenge TEXT;
--   ALTER TABLE ai_connections ADD COLUMN exchanged_at TEXT;
-- If the trigger already exists and its text is not the text in this file,
-- replace it by hand (the file's CREATE TRIGGER IF NOT EXISTS would keep the
-- old one):
--   DROP TRIGGER ai_action_log_no_delete;   then run the CREATE TRIGGER of this file.
-- The apply command, with the account id in front:
--   CLOUDFLARE_ACCOUNT_ID=b52dcd8983e33e42355f98649193e20c npx wrangler d1 execute apex-command-center --remote --file migrations/2026-12-07_claude_connector.sql
-- Why the checks matter: every statement here is CREATE ... IF NOT EXISTS. A
-- table or trigger of an earlier apply is kept as it is and the apply reports
-- no error. A missing column then makes every revoke fail.
--
-- Rules of these tables:
--   * Every timestamp is written by the Worker as an ISO string in UTC. No
--     column default makes a timestamp.
--   * Until the tables exist the connector refuses every call.

-- The assistant's own identity: one row per connection. Never a login, a
-- person or a staff user. The six area switches are OFF unless the value is
-- exactly 1. finances_on is a switch only: no tool has finances as its area.
CREATE TABLE IF NOT EXISTS ai_users (
  id           TEXT PRIMARY KEY,
  client_id    TEXT NOT NULL,
  app          TEXT NOT NULL DEFAULT 'claude',
  display_name TEXT NOT NULL DEFAULT 'Claude',
  leads_on     INTEGER NOT NULL DEFAULT 0 CHECK (leads_on IN (0,1)),
  calendar_on  INTEGER NOT NULL DEFAULT 0 CHECK (calendar_on IN (0,1)),
  projects_on  INTEGER NOT NULL DEFAULT 0 CHECK (projects_on IN (0,1)),
  estimates_on INTEGER NOT NULL DEFAULT 0 CHECK (estimates_on IN (0,1)),
  prices_on    INTEGER NOT NULL DEFAULT 0 CHECK (prices_on IN (0,1)),
  finances_on  INTEGER NOT NULL DEFAULT 0 CHECK (finances_on IN (0,1)),
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'ended')),
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_ai_users_client ON ai_users (client_id);
CREATE INDEX IF NOT EXISTS idx_ai_users_live ON ai_users (client_id) WHERE status <> 'ended';

-- One approved connection. Its id is the id of the request that made it.
-- token_gen is the generation of the business: it is raised when a connection
-- becomes live (the code exchange) and when one is revoked, never on a refresh
-- rotation. Every credential of an older generation stops working at once.
CREATE TABLE IF NOT EXISTS ai_connections (
  id                 TEXT PRIMARY KEY,
  ai_user_id         TEXT NOT NULL,
  client_id          TEXT NOT NULL,
  approver_kind      TEXT NOT NULL CHECK (approver_kind IN ('login', 'google')),
  approver_key       TEXT,
  approver_person_id TEXT,
  approver_role      TEXT,
  client_identity    TEXT,
  redirect_uri       TEXT,
  resource           TEXT NOT NULL,
  approved_at        TEXT,
  last_used_at       TEXT,
  revoked_at         TEXT,
  revoked_reason     TEXT,
  token_gen          INTEGER NOT NULL DEFAULT 0,
  rotated_at         TEXT,
  code_challenge     TEXT,
  exchanged_at       TEXT
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_ai_connections_client_gen ON ai_connections (client_id, token_gen);
CREATE INDEX IF NOT EXISTS idx_ai_connections_live ON ai_connections (client_id) WHERE revoked_at IS NULL;

-- A request to connect, waiting for the owner's answer. client_identity is
-- the app's own client id; client_id always means the business. Only SHA-256
-- hashes of the cookie value and of the ticket are stored.
CREATE TABLE IF NOT EXISTS ai_auth_requests (
  id                 TEXT PRIMARY KEY,
  client_identity    TEXT,
  redirect_uri       TEXT,
  state              TEXT,
  code_challenge     TEXT,
  resource           TEXT,
  scope              TEXT,
  cookie_hash        TEXT,
  ticket_hash        TEXT,
  client_id          TEXT,
  created_at         TEXT NOT NULL,
  expires_at         TEXT NOT NULL,
  decided_at         TEXT,
  decision           TEXT,
  approver_kind      TEXT,
  approver_key       TEXT,
  approver_person_id TEXT,
  approver_role      TEXT,
  approved_at        TEXT,
  used_at            TEXT
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_ai_auth_requests_expires ON ai_auth_requests (expires_at);

-- What the assistant did, one row per tool call. Add only: the two triggers
-- refuse every change and every removal. Run 1 writes no row to it.
CREATE TABLE IF NOT EXISTS ai_action_log (
  client_id     TEXT NOT NULL,
  seq           INTEGER NOT NULL,
  at            TEXT NOT NULL,
  connection_id TEXT,
  ai_user_id    TEXT,
  oauth_client  TEXT,
  tool          TEXT NOT NULL,
  arg_names     TEXT,
  record_ids    TEXT,
  result        TEXT NOT NULL,
  error_code    TEXT,
  result_bytes  INTEGER,
  rows_read     INTEGER,
  rows_written  INTEGER,
  PRIMARY KEY (client_id, seq)
) WITHOUT ROWID;

CREATE TRIGGER IF NOT EXISTS ai_action_log_no_update
BEFORE UPDATE ON ai_action_log
BEGIN
  SELECT RAISE(ABORT, 'ai_action_log is add only');
END;

-- The log is add only. A delete is refused, except for a row older than 30
-- days whose business no longer exists: the scheduled purge of the Worker
-- removes those in small batches. This is the ONE place that compares with the
-- clock of the database (every other time is written by the Worker).
CREATE TRIGGER IF NOT EXISTS ai_action_log_no_delete
BEFORE DELETE ON ai_action_log
WHEN EXISTS (SELECT 1 FROM clients WHERE id = OLD.client_id LIMIT 1) OR OLD.at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-30 days')
BEGIN
  SELECT RAISE(ABORT, 'ai_action_log is add only');
END;

-- The time each kind of urgent alert was last sent. One row per kind: the
-- table never grows. The Worker writes it with one statement that changes the
-- row only when the last alert of that kind is more than an hour old.
CREATE TABLE IF NOT EXISTS ai_alert_marks (
  kind    TEXT PRIMARY KEY,
  sent_at TEXT NOT NULL
) WITHOUT ROWID;
