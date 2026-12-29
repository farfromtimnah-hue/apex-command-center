-- Business System social numbers, stage 4: YouTube (2026-12-28). ADDITIVE ONLY:
-- four new tables. Nothing existing is read or changed. Safe to run again.

-- The one time code of a "Connect YouTube" press (10 minutes).
CREATE TABLE IF NOT EXISTS social_oauth_state (
    nonce         TEXT PRIMARY KEY,
    business_id   TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    started_by    TEXT,
    expires_at    INTEGER NOT NULL
);

-- When the permission of a connected channel was last confirmed with Google.
CREATE TABLE IF NOT EXISTS social_youtube_auth (
    connection_id   TEXT PRIMARY KEY,
    business_id     TEXT NOT NULL,
    connected_at    TEXT NOT NULL,
    connected_by    TEXT,
    auth_checked_at TEXT NOT NULL,
    tried_at        TEXT NOT NULL,
    refused_since   TEXT
);

-- The newest answer to each YouTube report, as YouTube sent it (splits,
-- period totals and the retention curve).
CREATE TABLE IF NOT EXISTS social_youtube_report (
    business_id   TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    scope         TEXT NOT NULL,
    report        TEXT NOT NULL,
    from_day      TEXT NOT NULL,
    to_day        TEXT NOT NULL,
    data          TEXT NOT NULL,
    fetched_at    TEXT NOT NULL,
    PRIMARY KEY (business_id, connection_id, scope, report)
) WITHOUT ROWID;

-- A sign in Google could not be told to revoke yet: tried again, gone in 7 days.
CREATE TABLE IF NOT EXISTS social_youtube_revoke (
    id            TEXT PRIMARY KEY,
    business_id   TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    sealed_token  TEXT NOT NULL,
    created_at    TEXT NOT NULL
);
