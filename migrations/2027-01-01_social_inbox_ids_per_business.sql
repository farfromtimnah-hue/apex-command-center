-- Apex Social Inbox: message ids, event ids and comment ids become unique PER BUSINESS (2027-01-01).
-- NOT add only: SQLite cannot drop a UNIQUE, so three tables are rebuilt (new table, copy every row, drop old, rename, recreate indexes).
-- Nicole's yes, 2027-01-01: "Yes, we need to change that so that everybody can have the feature. So do what you need to do, add that per business thing."
--
-- WHY: one Meta Page or Instagram account can be held by two businesses (Apex and a client). The same comment id or message id then arrives
-- for both. Until now each id could exist once across ALL businesses, so the second business could not store its own copy.
--
-- WHAT CHANGES (each table keeps every column, every default and every row; only the uniqueness moves):
--   social_inbox_event    mid UNIQUE             ->  unique on (COALESCE(business_id, ''), mid)   (business_id can be NULL for an ignored event; NULL counts as one group)
--   social_inbox_message  mid UNIQUE             ->  unique on (business_id, mid)
--   social_inbox_comment  comment_id UNIQUE      ->  unique on (business_id, comment_id)
-- LEFT AS THEY ARE: social_inbox_mention (already unique per business), social_inbox_conversation (already per business), social_inbox_draft,
--   social_inbox_audit, social_inbox_usage, social_inbox_deletion and every redesign table.
-- The Worker code uses "ON CONFLICT DO NOTHING / DO UPDATE" with no target, so it works on the old and on the new shape:
-- the deploy and this migration can come in either order.
--
-- TO APPLY (needs Nicole's yes, ONCE; never wrangler login). Before: record the Time Travel bookmark and the row counts of the three tables:
--   CLOUDFLARE_ACCOUNT_ID=b52dcd8983e33e42355f98649193e20c npx wrangler d1 time-travel info apex-command-center
--   CLOUDFLARE_ACCOUNT_ID=b52dcd8983e33e42355f98649193e20c npx wrangler d1 execute apex-command-center --remote --file migrations/2027-01-01_social_inbox_ids_per_business.sql
-- After: the row counts must be the same, and PRAGMA index_list on each table must show the ux_ index named below.
-- If it stops half way, do NOT run it again (the old table may already be dropped): restore the bookmark first.
-- Undo (only if it fails): wrangler d1 time-travel restore apex-command-center --bookmark <the one recorded before>.

DROP TABLE IF EXISTS social_inbox_event_new;
DROP TABLE IF EXISTS social_inbox_message_new;
DROP TABLE IF EXISTS social_inbox_comment_new;

CREATE TABLE social_inbox_event_new (
    id            TEXT PRIMARY KEY,
    business_id   TEXT,
    connection_id TEXT,
    mid           TEXT NOT NULL,
    object        TEXT,
    raw           TEXT,
    status        TEXT NOT NULL DEFAULT 'received',
    attempts      INTEGER NOT NULL DEFAULT 0,
    duplicates    INTEGER NOT NULL DEFAULT 0,
    received_at   TEXT NOT NULL DEFAULT (datetime('now')),
    processed_at  TEXT
);
INSERT INTO social_inbox_event_new (id, business_id, connection_id, mid, object, raw, status, attempts, duplicates, received_at, processed_at)
    SELECT id, business_id, connection_id, mid, object, raw, status, attempts, duplicates, received_at, processed_at FROM social_inbox_event;
DROP TABLE social_inbox_event;
ALTER TABLE social_inbox_event_new RENAME TO social_inbox_event;
CREATE UNIQUE INDEX ux_social_inbox_event_biz_mid ON social_inbox_event (COALESCE(business_id, ''), mid);
CREATE INDEX idx_social_inbox_event_status ON social_inbox_event (status, received_at);
CREATE INDEX idx_social_inbox_event_received ON social_inbox_event (received_at);

CREATE TABLE social_inbox_message_new (
    id              TEXT PRIMARY KEY,
    business_id     TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    mid             TEXT NOT NULL,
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
INSERT INTO social_inbox_message_new (id, business_id, conversation_id, mid, direction, text, attachments, sent_by, status, error_code, attempts, retry_at, created_at, stored_at)
    SELECT id, business_id, conversation_id, mid, direction, text, attachments, sent_by, status, error_code, attempts, retry_at, created_at, stored_at FROM social_inbox_message;
DROP TABLE social_inbox_message;
ALTER TABLE social_inbox_message_new RENAME TO social_inbox_message;
CREATE UNIQUE INDEX ux_social_inbox_message_biz_mid ON social_inbox_message (business_id, mid);
CREATE INDEX idx_social_inbox_msg_conv ON social_inbox_message (conversation_id, created_at);
CREATE INDEX idx_social_inbox_msg_retry ON social_inbox_message (status, retry_at);

CREATE TABLE social_inbox_comment_new (
    id                TEXT PRIMARY KEY,
    business_id       TEXT NOT NULL,
    connection_id     TEXT NOT NULL,
    network           TEXT NOT NULL,
    language          TEXT,
    comment_id        TEXT NOT NULL,
    media_id          TEXT,
    parent_comment_id TEXT,
    author_key        TEXT,
    author_name       TEXT,
    author_handle     TEXT,
    text              TEXT,
    created_at        TEXT NOT NULL,
    stored_at         TEXT NOT NULL DEFAULT (datetime('now')),
    status            TEXT NOT NULL DEFAULT 'new',
    our_reply_id      TEXT,
    handled_by        TEXT,
    handled_at        TEXT,
    private_replied_at TEXT,
    post_title        TEXT,
    post_link         TEXT,
    post_checked_at   TEXT
);
INSERT INTO social_inbox_comment_new (id, business_id, connection_id, network, language, comment_id, media_id, parent_comment_id, author_key, author_name, author_handle, text, created_at, stored_at, status, our_reply_id, handled_by, handled_at, private_replied_at, post_title, post_link, post_checked_at)
    SELECT id, business_id, connection_id, network, language, comment_id, media_id, parent_comment_id, author_key, author_name, author_handle, text, created_at, stored_at, status, our_reply_id, handled_by, handled_at, private_replied_at, post_title, post_link, post_checked_at FROM social_inbox_comment;
DROP TABLE social_inbox_comment;
ALTER TABLE social_inbox_comment_new RENAME TO social_inbox_comment;
CREATE UNIQUE INDEX ux_social_inbox_comment_biz_comment ON social_inbox_comment (business_id, comment_id);
CREATE INDEX idx_social_inbox_comment_list ON social_inbox_comment (business_id, status, created_at);
CREATE INDEX idx_social_inbox_comment_media ON social_inbox_comment (media_id);
CREATE INDEX idx_social_inbox_comment_author ON social_inbox_comment (business_id, author_key);
