-- Apex Social Inbox, Phase 1 (2026-12-29). ADDITIVE ONLY: new tables and indexes.
-- Nothing existing is read, changed or removed, and every statement can be run again safely.
-- It does NOT touch social_connection: Phase 0's migrations/social_meta_layer.sql adds
-- page_id, webhook_subscribed, webhook_last_event_at and the other columns.
--
-- NOT applied by any build. Apply only after Nicole says yes, and only after the Phase 0 column lines:
--   CLOUDFLARE_ACCOUNT_ID=b52dcd8983e33e42355f98649193e20c npx wrangler d1 execute apex-command-center --remote --file migrations/social_inbox.sql
-- Do not run wrangler login. The Worker feature detects these tables, so it keeps working before this is applied.
--
-- Every row carries business_id. Message text lives only in social_inbox_message (and in the raw
-- copy of an event, which the daily job clears after 30 days). The audit table never holds text.

-- One row per message event Meta sent. mid is unique: a second copy only counts up.
-- business_id and connection_id stay NULL when no connection matched (status 'ignored', raw NULL).
CREATE TABLE IF NOT EXISTS social_inbox_event (
    id            TEXT PRIMARY KEY,
    business_id   TEXT,
    connection_id TEXT,
    mid           TEXT NOT NULL UNIQUE,
    object        TEXT,
    raw           TEXT,
    status        TEXT NOT NULL DEFAULT 'received',
    attempts      INTEGER NOT NULL DEFAULT 0,
    duplicates    INTEGER NOT NULL DEFAULT 0,
    received_at   TEXT NOT NULL DEFAULT (datetime('now')),
    processed_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_social_inbox_event_status ON social_inbox_event (status, received_at);
CREATE INDEX IF NOT EXISTS idx_social_inbox_event_received ON social_inbox_event (received_at);

-- One row per person per account. last_push_at lets the Worker send at most one alert per
-- conversation in 5 minutes; push_pending_at marks a message saved during quiet hours.
CREATE TABLE IF NOT EXISTS social_inbox_conversation (
    id                TEXT PRIMARY KEY,
    business_id       TEXT NOT NULL,
    connection_id     TEXT NOT NULL,
    network           TEXT NOT NULL,
    language          TEXT,
    customer_key      TEXT NOT NULL,
    customer_name     TEXT,
    customer_handle   TEXT,
    status            TEXT NOT NULL DEFAULT 'open',
    unread_count      INTEGER NOT NULL DEFAULT 0,
    assigned_to       TEXT,
    last_inbound_at   TEXT,
    last_message_at   TEXT,
    last_preview      TEXT,
    window_expires_at TEXT,
    blocked           INTEGER NOT NULL DEFAULT 0,
    push_pending_at   TEXT,
    last_push_at      TEXT,
    created_at        TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (business_id, connection_id, customer_key)
);
CREATE INDEX IF NOT EXISTS idx_social_inbox_conv_list ON social_inbox_conversation (business_id, status, last_message_at);
CREATE INDEX IF NOT EXISTS idx_social_inbox_conv_unread ON social_inbox_conversation (business_id, unread_count);

-- direction: inbound, echo (sent by a person in Meta's own app) or out (sent from Apex).
-- A queued reply has a placeholder mid ("q:" plus its id) until Meta answers with the real one.
CREATE TABLE IF NOT EXISTS social_inbox_message (
    id              TEXT PRIMARY KEY,
    business_id     TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    mid             TEXT NOT NULL UNIQUE,
    direction       TEXT NOT NULL,
    text            TEXT,
    attachments     TEXT,
    sent_by         TEXT,
    status          TEXT NOT NULL DEFAULT 'received',
    error_code      TEXT,
    attempts        INTEGER NOT NULL DEFAULT 0,
    retry_at        TEXT,
    created_at      TEXT NOT NULL,
    stored_at       TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_social_inbox_msg_conv ON social_inbox_message (conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_social_inbox_msg_retry ON social_inbox_message (status, retry_at);

-- Reserved for a later phase (a person writes or approves a draft). No code writes it yet.
CREATE TABLE IF NOT EXISTS social_inbox_draft (
    id              TEXT PRIMARY KEY,
    business_id     TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    text            TEXT,
    source          TEXT,
    created_by      TEXT,
    created_at      TEXT NOT NULL DEFAULT (datetime('now')),
    used_at         TEXT
);

-- Who did what, when. NO message text, ever.
CREATE TABLE IF NOT EXISTS social_inbox_audit (
    id              TEXT PRIMARY KEY,
    business_id     TEXT NOT NULL,
    actor           TEXT,
    action          TEXT NOT NULL,
    conversation_id TEXT,
    at              TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_social_inbox_audit_conv ON social_inbox_audit (business_id, conversation_id);

-- Rows the inbox wrote today (UTC day, as D1 counts), kept apart from social_usage.
CREATE TABLE IF NOT EXISTS social_inbox_usage (
    business_id  TEXT NOT NULL,
    day          TEXT NOT NULL,
    rows_written INTEGER NOT NULL DEFAULT 0,
    alerted      INTEGER NOT NULL DEFAULT 0,
    cleaned      INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (business_id, day)
);

-- The status page for a Meta data deletion request.
CREATE TABLE IF NOT EXISTS social_inbox_deletion (
    code                TEXT PRIMARY KEY,
    connections_removed INTEGER NOT NULL DEFAULT 0,
    created_at          TEXT NOT NULL DEFAULT (datetime('now'))
);
