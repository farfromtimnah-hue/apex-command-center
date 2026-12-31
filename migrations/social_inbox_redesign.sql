-- Apex Social Inbox redesign (2026-12-31): topics, skills, archive for comment and mention threads, saved reply
-- groups and Portuguese text, pay links per channel account, remembered choices, translation cache, customer
-- picture cache. ADDITIVE ONLY and SAFE TO RUN TWICE: nothing here is an ALTER; every statement is
-- CREATE TABLE IF NOT EXISTS, CREATE INDEX IF NOT EXISTS or INSERT OR IGNORE. Because no existing table gets a new column,
-- the PRAGMA table_info check that earlier inbox migrations needed is not needed here (nothing to compare).
-- Two choices that differ from the first plan, on purpose, so that no ALTER is needed:
--   * a topic on a direct message conversation lives in social_inbox_thread_state (kind 'dm', thread_key = conversation id),
--     not in a new column of social_inbox_conversation;
--   * the Portuguese text, group, quick flag, retired state and order of a saved reply live in social_inbox_template_ext
--     (one row per social_inbox_template row), not in new columns of social_inbox_template. The old routes and rows are untouched.
-- Apply command (after the diff review, never by a build before that):
--   CLOUDFLARE_ACCOUNT_ID=b52dcd8983e33e42355f98649193e20c npx wrangler d1 execute apex-command-center --remote --file migrations/social_inbox_redesign.sql
-- The Worker checks that the tables exist (redesignReady); before they do, every old route keeps working and the new
-- ones answer "Not available yet."
--
-- Every row carries business_id and every query of the Worker is scoped by it.
-- Tables that hold customer derived data: social_inbox_thread_state (a topic or an assignee on one customer's thread),
-- social_inbox_translation (translated customer text), social_inbox_person_pic (the address of a customer's picture on Meta).
-- They are erased by deletePerson, by the delete by author route, by Meta's deletion callback and with a connection.
-- The other tables hold no customer data (topics, skills, saved reply text, pay links, a staff person's own choices).

-- Staff managed list of topics. Retire hides a topic from pickers; it never deletes and old labels keep showing.
CREATE TABLE IF NOT EXISTS social_inbox_topic (
    id          TEXT PRIMARY KEY,
    business_id TEXT NOT NULL,
    name        TEXT NOT NULL,
    sort        INTEGER NOT NULL DEFAULT 0,
    retired_at  TEXT,
    created_by  TEXT,
    created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_social_inbox_topic_biz ON social_inbox_topic (business_id, sort);
INSERT OR IGNORE INTO social_inbox_topic (id, business_id, name, sort, created_by, created_at) VALUES
    ('topic-tech-support', 'apex', 'Tech support', 1, 'seed', '2026-12-31T00:00:00.000Z'),
    ('topic-sales-help', 'apex', 'Sales help', 2, 'seed', '2026-12-31T00:00:00.000Z'),
    ('topic-consulting-help', 'apex', 'Consulting help', 3, 'seed', '2026-12-31T00:00:00.000Z');

-- Skills: which topics a staff person handles. A filter and a routing aid, never a security boundary.
CREATE TABLE IF NOT EXISTS social_inbox_person_topic (
    business_id TEXT NOT NULL,
    email       TEXT NOT NULL,
    topic_id    TEXT NOT NULL,
    PRIMARY KEY (business_id, email, topic_id)
);

-- One row per item that can carry a topic, an assignee or an archived mark but has no column for it:
--   kind 'dm'      thread_key = social_inbox_conversation.id   (topic only; assign and archive use the conversation columns)
--   kind 'comment' thread_key = id of the OLDEST comment row of one commenter on one post (author_key plus media_id)
--   kind 'mention' thread_key = social_inbox_mention.id
-- A new comment on an archived comment thread clears archived_at (in the ingest code), the same way a message reopens a done conversation.
CREATE TABLE IF NOT EXISTS social_inbox_thread_state (
    business_id TEXT NOT NULL,
    kind        TEXT NOT NULL,
    thread_key  TEXT NOT NULL,
    topic_id    TEXT,
    assigned_to TEXT,
    archived_at TEXT,
    updated_at  TEXT NOT NULL,
    PRIMARY KEY (business_id, kind, thread_key)
);

-- Saved replies: extra fields of a social_inbox_template row (the old table and routes stay as they are).
CREATE TABLE IF NOT EXISTS social_inbox_template_ext (
    template_id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL,
    group_name  TEXT NOT NULL DEFAULT 'Support',
    text_pt     TEXT,
    quick       INTEGER NOT NULL DEFAULT 0,
    retired_at  TEXT,
    sort        INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_social_inbox_template_ext_biz ON social_inbox_template_ext (business_id, group_name);

-- The pay link of one channel account (https only). Blank until staff set it: the Worker then offers the direct pay page default.
CREATE TABLE IF NOT EXISTS social_inbox_channel_link (
    business_id   TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    pay_link      TEXT,
    updated_by    TEXT,
    updated_at    TEXT NOT NULL,
    PRIMARY KEY (business_id, connection_id)
);

-- A staff person's own remembered choices (view, organize switch, own language, skills filter). Written only when the person changes one.
CREATE TABLE IF NOT EXISTS social_inbox_pref (
    business_id TEXT NOT NULL,
    email       TEXT NOT NULL,
    key         TEXT NOT NULL,
    value       TEXT NOT NULL,
    PRIMARY KEY (business_id, email, key)
);

-- Translation cache: one row per message, target language and model. The same message is never translated twice.
-- message_ref is the id of a social_inbox_message or social_inbox_comment row. The text is customer derived: it is erased with the person.
CREATE TABLE IF NOT EXISTS social_inbox_translation (
    business_id TEXT NOT NULL,
    message_ref TEXT NOT NULL,
    lang        TEXT NOT NULL,
    model       TEXT NOT NULL,
    text        TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    PRIMARY KEY (business_id, message_ref, lang, model)
);

-- Address of a customer's profile picture on Meta, and when it was read. NO copy of the picture is stored. Meta addresses expire,
-- so the page falls back to initials. Erased with the person.
CREATE TABLE IF NOT EXISTS social_inbox_person_pic (
    business_id     TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    url             TEXT,
    fetched_at      TEXT NOT NULL,
    PRIMARY KEY (business_id, conversation_id)
);

-- One starting saved reply, the "Send pay link" quick button (English and Brazilian Portuguese). {pay_link} is the pay link of the
-- channel account of the conversation. Staff can edit, retire or replace it. INSERT OR IGNORE: running this twice adds nothing.
INSERT OR IGNORE INTO social_inbox_template (id, business_id, title, text, created_by, created_at, updated_at) VALUES
    ('tpl-pay-link', 'apex', 'Send the pay link', 'Hi {name}! Here is the link to subscribe: {pay_link}', 'seed', '2026-12-31T00:00:00.000Z', '2026-12-31T00:00:00.000Z');
INSERT OR IGNORE INTO social_inbox_template_ext (template_id, business_id, group_name, text_pt, quick, sort) VALUES
    ('tpl-pay-link', 'apex', 'Pricing and signup', 'Oi {name}! Aqui está o link para assinar: {pay_link}', 1, 1);
