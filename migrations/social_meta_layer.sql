-- Apex social layer, Phase 0 (2026-12-29). ADDITIVE ONLY: eight new columns on
-- social_connection. No table is created and no existing column is changed.
-- state and scopes already exist and are NOT added here.
--
-- SQLite has no ADD COLUMN IF NOT EXISTS, so this file is not safe to run twice
-- as a whole. To apply it: run only the lines scripts/social-meta-columns-check.mjs prints.
-- Apply command (needs Nicole's yes first, never run by a build):
--   CLOUDFLARE_ACCOUNT_ID=b52dcd8983e33e42355f98649193e20c npx wrangler d1 execute apex-command-center --remote --file migrations/social_meta_layer.sql
-- The Worker code checks the columns with columnsReady(), so it also works before this is applied.
ALTER TABLE social_connection ADD COLUMN page_id TEXT;
ALTER TABLE social_connection ADD COLUMN token_kind TEXT;
ALTER TABLE social_connection ADD COLUMN last_error_code TEXT;
ALTER TABLE social_connection ADD COLUMN webhook_subscribed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE social_connection ADD COLUMN webhook_last_event_at TEXT;
ALTER TABLE social_connection ADD COLUMN checked_at TEXT;
ALTER TABLE social_connection ADD COLUMN connected_by TEXT;
ALTER TABLE social_connection ADD COLUMN connected_at TEXT;
