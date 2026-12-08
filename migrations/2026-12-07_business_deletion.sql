-- Business deletion and closure (launch fixes runs C and D, phases 24, 17, 20 and 21).
-- NOT APPLIED. Apply once with a dry run first, BEFORE the Worker that reads it.
-- Every table here is in data/deletion-registry-v1.json. A missing table makes every
-- deletion route answer "This is not available yet." and change nothing.
-- Nothing in this file deletes or rewrites an existing row.

-- One row per REQUEST (cancel or delete). Never reused, never deleted: it ends with a state.
CREATE TABLE IF NOT EXISTS business_closures (
    id TEXT PRIMARY KEY,
    client_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('cancel', 'delete')),
    sub_source TEXT NOT NULL DEFAULT 'none' CHECK (sub_source IN ('none', 'web', 'apple')),
    paid_end TEXT,                         -- YYYY-MM-DD (America/New_York) or NULL
    requested_at TEXT NOT NULL,
    requested_by TEXT NOT NULL,
    owner_login TEXT,                      -- the owner's login the banner proof belongs to
    pictures_date TEXT,                    -- YYYY-MM-DD, cancel only
    records_date TEXT,                     -- YYYY-MM-DD, cancel only
    all_date TEXT,                         -- YYYY-MM-DD, delete only
    state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'replaced', 'kept', 'restarted', 'done')),
    replaces_id TEXT,
    pictures_done_at TEXT,
    ended_at TEXT,
    ended_by TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_business_closures_one_open ON business_closures (client_id) WHERE state = 'open';
CREATE INDEX IF NOT EXISTS idx_business_closures_state ON business_closures (state);

-- Proof of warning, one row per push, per banner shown and per alert. No message body, no device token.
CREATE TABLE IF NOT EXISTS closure_notices (
    id TEXT PRIMARY KEY,
    closure_id TEXT NOT NULL,
    stage TEXT NOT NULL CHECK (stage IN ('pictures', 'records', 'all')),
    kind TEXT NOT NULL,                    -- '30' or '7' for warnings; the reason for an alert
    erase_date TEXT NOT NULL,
    channel TEXT NOT NULL CHECK (channel IN ('push', 'banner', 'approval_alert', 'blocked_alert', 'done_push', 'tick_alert')),
    ref TEXT,                              -- 'login:<username>', an email, or a session hash prefix
    result TEXT,                           -- accepted, refused: <reason>, no device, blocked by the switch, shown
    day TEXT NOT NULL,                     -- YYYY-MM-DD (America/New_York)
    created_at TEXT NOT NULL,
    UNIQUE (closure_id, stage, kind, erase_date, channel, day)
);
CREATE INDEX IF NOT EXISTS idx_closure_notices_closure ON closure_notices (closure_id);

-- Nicole's approval for one closure, stage and erase date. A changed date needs a new one.
CREATE TABLE IF NOT EXISTS closure_approvals (
    id TEXT PRIMARY KEY,
    closure_id TEXT NOT NULL,
    stage TEXT NOT NULL,
    erase_date TEXT NOT NULL,
    approved_by TEXT NOT NULL,
    approved_at TEXT NOT NULL,
    UNIQUE (closure_id, stage, erase_date)
);

-- Legal hold per BUSINESS, apart from closures: no restart or new request removes it.
CREATE TABLE IF NOT EXISTS business_legal_holds (
    client_id TEXT PRIMARY KEY,
    set_by TEXT NOT NULL,
    set_at TEXT NOT NULL,
    removed_by TEXT,
    removed_at TEXT,
    active INTEGER NOT NULL DEFAULT 1
);

-- The deletion work of one business, one stage. One live job per business.
CREATE TABLE IF NOT EXISTS deletion_jobs (
    id TEXT PRIMARY KEY,
    client_id TEXT NOT NULL,
    closure_id TEXT NOT NULL,
    stage TEXT NOT NULL CHECK (stage IN ('pictures', 'records', 'all')),
    erase_date TEXT NOT NULL,
    requested_by TEXT,
    requested_at TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'done', 'cancelled')),
    step TEXT NOT NULL DEFAULT 'lock',
    cursor TEXT,
    lease_until TEXT,
    destructive_at TEXT,
    rows_written INTEGER NOT NULL DEFAULT 0,
    file_keys_json TEXT,
    legal_hold INTEGER NOT NULL DEFAULT 0,
    finished_at TEXT,
    cancelled_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_deletion_jobs_one_live ON deletion_jobs (client_id) WHERE state IN ('queued', 'running');

-- Outside removals still waiting for the outside side (Stytch, Meta, ABC Supply, Thumbtack).
-- The sealed token stays here until the outside side confirmed. Retried by the scheduled job.
CREATE TABLE IF NOT EXISTS deletion_pending_calls (
    id TEXT PRIMARY KEY,
    client_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    ref TEXT NOT NULL,
    sealed TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    created_at TEXT NOT NULL,
    done_at TEXT,
    alerted_at TEXT,
    UNIQUE (kind, ref)
);

-- Rows written by deletions per day, all businesses together (cap 10,000).
CREATE TABLE IF NOT EXISTS deletion_write_days (
    day TEXT PRIMARY KEY,
    rows_written INTEGER NOT NULL DEFAULT 0
);

-- Hashes of the public document link tokens of a deleted business, so the link says
-- "This document is no longer available." in its language after the rows are gone.
CREATE TABLE IF NOT EXISTS deleted_doc_tokens (
    token_hash TEXT PRIMARY KEY,
    language TEXT,
    deleted_at TEXT NOT NULL
);

-- A removed person (phase 17) is never enabled or invited again.
ALTER TABLE login_people ADD COLUMN removed_at TEXT;

-- The file keys of a running deletion job, filled page by page so a business of any size
-- finishes. Emptied when the job is done.
CREATE TABLE IF NOT EXISTS deletion_file_keys (
    job_id TEXT NOT NULL,
    bucket TEXT NOT NULL,
    key TEXT NOT NULL,
    picture INTEGER NOT NULL DEFAULT 0,
    done INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (job_id, bucket, key)
);
