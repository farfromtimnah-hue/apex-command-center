-- Apex Social Inbox: comments, mentions and tags (2026-12-31). ADDITIVE ONLY: new tables, new indexes and
-- two new columns with defaults on social_inbox_usage. Nothing existing is read, changed or removed.
-- ONE migration file for the whole inbox build; phase 7 appends social_inbox_template to this same file
-- (this file is not applied to live D1 before Nicole's yes at STOP 2).
--
-- SQLite has no ADD COLUMN IF NOT EXISTS, so the two ALTER lines at the bottom are not safe to run twice.
-- Everything above them can be run again safely. To apply (needs Nicole's yes, never run by a build):
--   CLOUDFLARE_ACCOUNT_ID=b52dcd8983e33e42355f98649193e20c npx wrangler d1 execute apex-command-center --remote --file migrations/social_inbox_comments_mentions.sql
-- The Worker checks these tables and columns (commentsReady). Before it is applied the direct message inbox keeps
-- working exactly as before and the comment routes answer "Not available yet."
--
-- Every row carries business_id. Comment text, names and handles are personal data stored in plain text:
-- they are erased by deletePerson, by the delete by author route, by Meta's deletion callback and with a connection.

-- One row per comment (Instagram or Facebook). status: new, seen, hidden, deleted (a tombstone: text cleared), replied.
-- private_replied_at is set BEFORE the Meta call, so a lost answer can never send a second private reply.
-- our_reply_id holds "q:<id>" while a public reply is being sent (so a lost answer is never sent twice), then Meta's id.
CREATE TABLE IF NOT EXISTS social_inbox_comment (
    id                TEXT PRIMARY KEY,
    business_id       TEXT NOT NULL,
    connection_id     TEXT NOT NULL,
    network           TEXT NOT NULL,
    language          TEXT,
    comment_id        TEXT NOT NULL UNIQUE,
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
CREATE INDEX IF NOT EXISTS idx_social_inbox_comment_list ON social_inbox_comment (business_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_social_inbox_comment_media ON social_inbox_comment (media_id);
CREATE INDEX IF NOT EXISTS idx_social_inbox_comment_author ON social_inbox_comment (business_id, author_key);

-- One row per mention or tag. kind: caption, comment, tag. media_id and comment_id are NOT NULL DEFAULT '' because
-- SQLite treats NULLs in a UNIQUE index as all different, and a repeat must really be ignored.
-- status: new, seen, replied, ignored.
CREATE TABLE IF NOT EXISTS social_inbox_mention (
    id             TEXT PRIMARY KEY,
    business_id    TEXT NOT NULL,
    connection_id  TEXT NOT NULL,
    kind           TEXT NOT NULL,
    media_id       TEXT NOT NULL DEFAULT '',
    comment_id     TEXT NOT NULL DEFAULT '',
    author_name    TEXT,
    author_handle  TEXT,
    text           TEXT,
    permalink      TEXT,
    media_type     TEXT,
    author_key     TEXT,
    created_at     TEXT NOT NULL,
    stored_at      TEXT NOT NULL DEFAULT (datetime('now')),
    status         TEXT NOT NULL DEFAULT 'new',
    our_reply_id   TEXT,
    handled_by     TEXT,
    handled_at     TEXT,
    last_polled_at TEXT,
    UNIQUE (business_id, connection_id, kind, media_id, comment_id)
);
CREATE INDEX IF NOT EXISTS idx_social_inbox_mention_list ON social_inbox_mention (business_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_social_inbox_mention_author ON social_inbox_mention (business_id, author_key);

-- Saved replies (message templates) a person writes. Business level text, no customer data. Picking one only fills the composer.
CREATE TABLE IF NOT EXISTS social_inbox_template (
    id          TEXT PRIMARY KEY,
    business_id TEXT NOT NULL,
    title       TEXT NOT NULL,
    text        TEXT NOT NULL,
    created_by  TEXT,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_social_inbox_template_list ON social_inbox_template (business_id, title);

-- HOW TO APPLY THE TWO ALTER LINES SAFELY ONCE: SQLite cannot add a column twice, so before applying run
--   PRAGMA table_info(social_inbox_usage);
-- and only apply this whole file when neither comment_rows nor comment_alerted is listed. If a previous attempt stopped half way and one
-- of them is already there, apply the file with that one ALTER line removed. Everything above the two lines is safe to run again.
-- The two lines below are the only statements that cannot be run twice.
-- comment_rows: rows the comment and mention intake wrote today (their own cap, so a busy post never stops DM storage).
-- comment_alerted: 1 once the one "comment cap reached" alert of the day has gone out.
ALTER TABLE social_inbox_usage ADD COLUMN comment_rows INTEGER NOT NULL DEFAULT 0;
ALTER TABLE social_inbox_usage ADD COLUMN comment_alerted INTEGER NOT NULL DEFAULT 0;
