-- Business System social page: "Our notes" (2026-12-28). ADDITIVE ONLY: one new
-- table and its index. Safe to run again.
CREATE TABLE IF NOT EXISTS social_note (
    id            TEXT PRIMARY KEY,
    business_id   TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    body          TEXT NOT NULL,
    author        TEXT NOT NULL,
    created_at    TEXT NOT NULL,
    updated_at    TEXT,
    edited_by     TEXT
);
CREATE INDEX IF NOT EXISTS social_note_by_business ON social_note (business_id, created_at);
