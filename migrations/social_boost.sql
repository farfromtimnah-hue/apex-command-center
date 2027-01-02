-- "Boost this post": a record of each paused ad made from a published Facebook post, and the login token for the ads permissions.
--
-- ADD ONLY and safe to run again, except the one ALTER (see below).
--  1. social_connection.ads_sealed_token: the connecting person's own login token, SEALED (tokenSeal, TOKEN_ENC_KEY), kept only
--     when the owner ticked "Ads" at Connect and Facebook granted an ads permission. It is never sent to a browser, an address or a log.
--     It is deleted with the connection (Disconnect and Meta's data deletion).
--  2. sched_boost: one row per boost. step_ledger_json holds, for each of the four Meta calls, the call name, the HTTP status, Meta's
--     error code and subcode, and the ids created (never a token). status is one of
--     'creating' (claimed, calls in progress), 'created_paused', 'failed', 'partial' (a later step failed after an earlier one worked).
--     The deletion registry (data/deletion-registry-v1.json) and worker/social-erase.mjs delete it by business_id.
--  (The "Boost on Instagram: coming soon" help row is in its own file, migrations/help_boost_instagram_soon.sql.)
--
-- ORDER: deploy the Worker BEFORE or AFTER this file. Before it, the Boost button says "Not available yet" (the Worker checks the table).
--
-- The ALTER fails with "duplicate column name" if it runs twice; that error is harmless. The CREATE and INSERT statements are guarded.
-- Apply (coordinator only, after Nicole's yes, never by a build): the database session applies this file.

ALTER TABLE social_connection ADD COLUMN ads_sealed_token TEXT;

CREATE TABLE IF NOT EXISTS sched_boost (
    id               TEXT PRIMARY KEY,
    business_id      TEXT NOT NULL,
    item_id          TEXT NOT NULL,
    ad_account_id    TEXT NOT NULL,
    campaign_id      TEXT,
    adset_id         TEXT,
    creative_id      TEXT,
    ad_id            TEXT,
    status           TEXT NOT NULL,
    budget_cents     INTEGER NOT NULL,
    currency         TEXT NOT NULL,
    days             INTEGER NOT NULL,
    audience_json    TEXT,
    step_ledger_json TEXT,
    created_by       TEXT NOT NULL,
    created_at       TEXT NOT NULL,
    created_ms       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sched_boost_item ON sched_boost (business_id, item_id, created_ms);
