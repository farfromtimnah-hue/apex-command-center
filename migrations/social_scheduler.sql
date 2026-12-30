-- Apex Post Scheduler, Phase 1 (2026-12-29). ADDITIVE ONLY: new tables and indexes.
-- Nothing existing is read, changed or removed, and every statement can be run again safely.
-- There is NO token table: tokens stay on the existing social_connection row. The extra
-- social_connection columns come from Phase 0's migrations/social_meta_layer.sql (run that first).
--
-- NOT applied by any build. Apply only after Nicole says yes:
--   CLOUDFLARE_ACCOUNT_ID=b52dcd8983e33e42355f98649193e20c npx wrangler d1 execute apex-command-center --remote --file migrations/social_scheduler.sql
-- Do not run wrangler login.
--
-- Every row carries business_id, and every query in the Worker filters by it.
-- The Worker answers "not available yet" until these tables exist.

-- One row per uploaded picture or video. The file lives in R2 (binding ASSETS) at r2_key.
-- sha256 is a fingerprint of the file: SHA-256 over the list of per part SHA-256 values.
-- upload_id is the R2 multipart upload id while the file is still arriving.
CREATE TABLE IF NOT EXISTS social_media (
    id          TEXT PRIMARY KEY,
    business_id TEXT NOT NULL,
    r2_key      TEXT NOT NULL,
    mime        TEXT,
    bytes       INTEGER NOT NULL DEFAULT 0,
    width       INTEGER,
    height      INTEGER,
    duration_ms INTEGER,
    sha256      TEXT,
    kind        TEXT,
    alt_text    TEXT,
    created_by  TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    check_state TEXT NOT NULL DEFAULT 'uploading',
    check_note  TEXT,
    upload_id   TEXT,
    part_hashes TEXT
);
CREATE INDEX IF NOT EXISTS idx_social_media_business ON social_media (business_id, created_at);

-- One row per post a person wrote. It can hold one item per account.
CREATE TABLE IF NOT EXISTS sched_group (
    id          TEXT PRIMARY KEY,
    business_id TEXT NOT NULL,
    title       TEXT,
    notes       TEXT,
    source      TEXT NOT NULL DEFAULT 'person',
    created_by  TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    deleted_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_sched_group_business ON sched_group (business_id, created_at);

-- One row per account and post. status: draft, scheduled, preparing, publishing, published,
-- retry, failed, unknown, held, canceled. scheduled_for_ms is UTC; scheduled_local is the
-- Eastern wall clock text the person typed ("YYYY-MM-DD HH:MM", 24 hour) and tz its zone.
CREATE TABLE IF NOT EXISTS sched_item (
    id               TEXT PRIMARY KEY,
    business_id      TEXT NOT NULL,
    group_id         TEXT,
    connection_id    TEXT NOT NULL,
    format           TEXT NOT NULL,
    caption          TEXT NOT NULL DEFAULT '',
    media_ids        TEXT NOT NULL DEFAULT '[]',
    alt_texts        TEXT NOT NULL DEFAULT '[]',
    scheduled_for_ms INTEGER,
    scheduled_local  TEXT,
    tz               TEXT NOT NULL DEFAULT 'America/New_York',
    status           TEXT NOT NULL DEFAULT 'draft',
    approved_by      TEXT,
    approved_at      TEXT,
    approved_hash    TEXT,
    attempts         INTEGER NOT NULL DEFAULT 0,
    next_attempt_at  INTEGER,
    lock_until       INTEGER,
    container_id     TEXT,
    platform_post_id TEXT,
    post_url         TEXT,
    published_at     TEXT,
    error_code       TEXT,
    error_text       TEXT,
    unknown_outcome  INTEGER NOT NULL DEFAULT 0,
    source           TEXT NOT NULL DEFAULT 'person',
    created_by       TEXT NOT NULL,
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sched_item_status ON sched_item (status, scheduled_for_ms);
CREATE INDEX IF NOT EXISTS idx_sched_item_business ON sched_item (business_id, scheduled_for_ms);

-- Append only. The Worker has no route that updates or deletes a row here.
-- caption_hash is the approval hash, never the caption text.
CREATE TABLE IF NOT EXISTS sched_log (
    id           TEXT PRIMARY KEY,
    business_id  TEXT NOT NULL,
    item_id      TEXT,
    at           TEXT NOT NULL,
    actor        TEXT NOT NULL,
    event        TEXT NOT NULL,
    detail       TEXT,
    caption_hash TEXT
);
CREATE INDEX IF NOT EXISTS idx_sched_log_item ON sched_log (item_id, at);
CREATE INDEX IF NOT EXISTS idx_sched_log_business ON sched_log (business_id, at);

-- The account's own posting switch and daily cap. Off by default: nothing posts to an
-- account until a person turns it on. (Not in the brief's table list: the brief names the
-- switch but gives it no place to live, and social_connection must not be changed.)
CREATE TABLE IF NOT EXISTS sched_account (
    connection_id   TEXT PRIMARY KEY,
    business_id     TEXT NOT NULL,
    posting_enabled INTEGER NOT NULL DEFAULT 0,
    daily_cap       INTEGER NOT NULL DEFAULT 10,
    updated_by      TEXT,
    updated_at      TEXT
);
CREATE INDEX IF NOT EXISTS idx_sched_account_business ON sched_account (business_id);
