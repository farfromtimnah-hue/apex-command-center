-- Apex Social Inbox: Instagram collab requests (2026-12-30). ADDITIVE ONLY: new tables and indexes.
-- Nothing existing is read, changed or removed, and every statement can be run again safely.
-- It does NOT touch social_connection or any social_inbox_* table.
--
-- Apply only after the tests pass:
--   CLOUDFLARE_ACCOUNT_ID=b52dcd8983e33e42355f98649193e20c npx wrangler d1 execute apex-command-center --remote --file migrations/social_collab.sql
-- Do not run wrangler login. The Worker feature detects these tables, so it keeps working before this is applied.
--
-- Every row carries business_id. No token, no message text and no sender address is kept in the log table.

-- One row per collab request (an invitation to be a collaborator on someone else's post).
-- state: waiting, answering (one person pressed a button, Meta not answered yet), accepted, declined, closed.
-- An accepted row with no answered_by was accepted in Instagram itself.
CREATE TABLE IF NOT EXISTS social_collab_invite (
    id              TEXT PRIMARY KEY,
    business_id     TEXT NOT NULL,
    connection_id   TEXT NOT NULL,
    media_id        TEXT NOT NULL,
    owner_username  TEXT,
    caption         TEXT,
    media_url       TEXT,
    media_kind      TEXT,
    permalink       TEXT,
    state           TEXT NOT NULL DEFAULT 'waiting',
    answer          TEXT,
    answered_by     TEXT,
    answered_at     TEXT,
    claimed_at      TEXT,
    error_code      TEXT,
    conversation_id TEXT,
    message_id      TEXT,
    first_seen_at   TEXT NOT NULL,
    last_seen_at    TEXT NOT NULL,
    alerted_at      TEXT,
    UNIQUE (business_id, connection_id, media_id)
);
CREATE INDEX IF NOT EXISTS idx_social_collab_invite_state ON social_collab_invite (business_id, state, answered_at);
CREATE INDEX IF NOT EXISTS idx_social_collab_invite_msg ON social_collab_invite (business_id, message_id);

-- One row per Instagram account: how many reads and answers today (UTC day) and how the last read went.
CREATE TABLE IF NOT EXISTS social_collab_check (
    business_id       TEXT NOT NULL,
    connection_id     TEXT NOT NULL,
    day               TEXT,
    reads             INTEGER NOT NULL DEFAULT 0,
    answers           INTEGER NOT NULL DEFAULT 0,
    last_ok_at        TEXT,
    last_error_code   TEXT,
    last_error_text   TEXT,
    last_error_at     TEXT,
    last_read_at      TEXT,
    first_read_done   INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (business_id, connection_id)
);

-- Every failure and every change of state. The text passes through scrub(). No token, no caption, no message text.
CREATE TABLE IF NOT EXISTS social_collab_log (
    id            TEXT PRIMARY KEY,
    business_id   TEXT NOT NULL,
    connection_id TEXT,
    invite_id     TEXT,
    at            TEXT NOT NULL,
    actor         TEXT,
    event         TEXT NOT NULL,
    code          TEXT,
    detail        TEXT
);
CREATE INDEX IF NOT EXISTS idx_social_collab_log_at ON social_collab_log (business_id, at);
