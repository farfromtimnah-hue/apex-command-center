-- Business System social numbers, stage 3 (2026-12-28). ADDITIVE ONLY: three new
-- tables and two indexes. Safe to run again.

-- What the platform answered for each name: ok, refused ("not available yet"),
-- held (shows after 100 followers) or empty. Never a number.
CREATE TABLE IF NOT EXISTS social_metric_status (
    business_id   TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    scope         TEXT NOT NULL,
    metric        TEXT NOT NULL,
    status        TEXT NOT NULL CHECK (status IN ('ok', 'refused', 'held', 'empty')),
    code          TEXT,
    checked_at    TEXT NOT NULL,
    PRIMARY KEY (business_id, connection_id, scope, metric)
) WITHOUT ROWID;

-- When each post's numbers were last read.
CREATE TABLE IF NOT EXISTS social_post_state (
    business_id TEXT NOT NULL,
    post_id     TEXT NOT NULL,
    metrics_at  TEXT NOT NULL,
    PRIMARY KEY (business_id, post_id)
) WITHOUT ROWID;

-- A post's first hours, one reading every 15 minutes.
CREATE TABLE IF NOT EXISTS social_post_sample (
    business_id TEXT NOT NULL,
    post_id     TEXT NOT NULL,
    at          TEXT NOT NULL,
    metric      TEXT NOT NULL,
    value       REAL NOT NULL,
    PRIMARY KEY (business_id, post_id, at, metric)
) WITHOUT ROWID;

-- The screen reads a channel's newest posts without reading all of them.
CREATE INDEX IF NOT EXISTS social_post_metric_by_day ON social_post_metric (business_id, post_id, day);
CREATE INDEX IF NOT EXISTS social_post_recent ON social_post (business_id, connection_id, published_at);
