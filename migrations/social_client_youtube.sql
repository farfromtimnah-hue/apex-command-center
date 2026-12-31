-- Apex social tools: a CLIENT business connects its OWN YouTube channel (2026-12-31). ADD ONLY: two new tables and one index.
-- No existing table or column is changed, no row is written (it seeds nothing), safe to run twice.
-- Apply (dry run and Time Travel bookmark first, write once):
--   CLOUDFLARE_ACCOUNT_ID=b52dcd8983e33e42355f98649193e20c npx wrangler d1 execute apex-command-center --remote --file migrations/social_client_youtube.sql
-- The Worker checks for these tables (youtubeClientReady, uploadBudgetReady), so it also works before this is applied:
-- the client YouTube routes and a client's uploads then answer "Not available yet", never a 500.

-- One row per "Connect YouTube" press, for 10 minutes. state_hash is the SHA-256 of the one time nonce in the signed state;
-- verifier_sealed is the PKCE code verifier, sealed with the existing token seal; sealed_channels holds the channel the person
-- may confirm and the refresh token, sealed the same way, until the person confirms or the row expires. Deleted once used.
-- An expired row is revoked at Google by the five minute timer before it is deleted.
CREATE TABLE IF NOT EXISTS social_youtube_pending (
    id              TEXT PRIMARY KEY,
    business_id     TEXT NOT NULL,
    user_ref        TEXT NOT NULL,
    state_hash      TEXT NOT NULL,
    verifier_sealed TEXT NOT NULL,
    sealed_channels TEXT,
    expires_at      TEXT NOT NULL,
    created_at      TEXT NOT NULL,
    used_at         TEXT
);
CREATE INDEX IF NOT EXISTS idx_social_youtube_pending_business ON social_youtube_pending (business_id, expires_at);

-- A client business's own daily count of uploaded bytes (pictures and videos for any network), so a client can never
-- use up Apex's storage. Apex's own uploads are not counted here.
CREATE TABLE IF NOT EXISTS social_usage_bytes (
    business_id TEXT NOT NULL,
    day         TEXT NOT NULL,
    bytes       INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (business_id, day)
);
