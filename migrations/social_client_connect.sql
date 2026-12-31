-- Apex social tools for CLIENT businesses (2026-12-31). ADD ONLY: three new tables and their indexes.
-- No existing table or column is changed, no row is written (it seeds nothing), safe to run twice.
-- Apply (dry run and Time Travel bookmark first, write once):
--   CLOUDFLARE_ACCOUNT_ID=b52dcd8983e33e42355f98649193e20c npx wrangler d1 execute apex-command-center --remote --file migrations/social_client_connect.sql
-- The Worker checks for these tables (connectReady, businessBudgetReady), so it also works before this is applied:
-- the client routes then answer "Not available yet".

-- One row per Connect attempt, for 10 minutes. state_hash is the SHA-256 of the one time nonce in the signed state;
-- sealed_pages holds the Pages the person may choose from, sealed with the existing token seal. Deleted once used.
CREATE TABLE IF NOT EXISTS social_connect_pending (
    id           TEXT PRIMARY KEY,
    business_id  TEXT NOT NULL,
    user_ref     TEXT NOT NULL,
    state_hash   TEXT NOT NULL,
    sealed_pages TEXT,
    expires_at   TEXT NOT NULL,
    created_at   TEXT NOT NULL,
    used_at      TEXT
);
CREATE INDEX IF NOT EXISTS idx_social_connect_pending_business ON social_connect_pending (business_id, expires_at);

-- Which Facebook user granted each connection, so Meta's data deletion request (it names a Facebook user id)
-- finds the business whose data must be erased.
CREATE TABLE IF NOT EXISTS social_connect_grant (
    id            TEXT PRIMARY KEY,
    business_id   TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    fb_user_id    TEXT NOT NULL,
    created_at    TEXT NOT NULL,
    revoked_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_social_connect_grant_business ON social_connect_grant (business_id);
CREATE INDEX IF NOT EXISTS idx_social_connect_grant_user ON social_connect_grant (fb_user_id);

-- A client business's own daily count of rows written by the numbers and insights jobs (its own share:
-- it never adds to, and never uses up, Apex's own count in social_usage).
CREATE TABLE IF NOT EXISTS social_usage_business (
    business_id  TEXT NOT NULL,
    day          TEXT NOT NULL,
    rows_written INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (business_id, day)
);
