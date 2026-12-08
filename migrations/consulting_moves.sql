-- A consulting business that moves to the Business System: one clients row, one record of the move.
-- NOT applied by the build: apply by hand. Until it is applied the move is not open and every screen
-- behaves as before.
--   npx wrangler d1 execute apex-command-center --remote --file migrations/consulting_moves.sql
CREATE TABLE IF NOT EXISTS consulting_moves (
  client_id           TEXT PRIMARY KEY,
  state               TEXT NOT NULL CHECK (state IN ('checkout', 'paid', 'fulfilling', 'moved', 'failed')),
  source              TEXT NOT NULL CHECK (source IN ('move_page', 'staff')),
  plan_key            TEXT,
  livemode            INTEGER,
  checkout_session_id TEXT UNIQUE,
  checkout_attempt    INTEGER NOT NULL DEFAULT 0,
  fulfill_attempts    INTEGER NOT NULL DEFAULT 0,
  prior_status        TEXT,
  claimed_at          TEXT,
  terms_version       TEXT,
  agreed_at           TEXT,
  agreed_ip           TEXT,
  agreed_device       TEXT,
  agreed_text         TEXT,
  started_at          TEXT,
  paid_at             TEXT,
  moved_at            TEXT,
  moved_by            TEXT,
  last_error          TEXT
);
-- The owner's key to the move page. Only the hash is kept.
CREATE TABLE IF NOT EXISTS consulting_move_tokens (
  token_hash TEXT PRIMARY KEY,
  client_id  TEXT NOT NULL,
  login_key  TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
-- Which side an invoice is on. NULL follows the client's plan. Run once.
ALTER TABLE invoices ADD COLUMN side TEXT;
