-- Apex Social Inbox: hand off to another staff person (2026-12-29). ADDITIVE ONLY: five new
-- columns on social_inbox_conversation. No table is created and no existing column is changed.
-- assigned_to (who it is for) already exists and is reused.
--
-- SQLite has no ADD COLUMN IF NOT EXISTS, so this file is not safe to run twice as a whole.
-- To apply it: run only the lines scripts/social-inbox-handoff-columns-check.mjs prints
-- (save PRAGMA table_info(social_inbox_conversation) as JSON first, see that script).
-- Apply command (needs Nicole's yes first, never run by a build):
--   CLOUDFLARE_ACCOUNT_ID=b52dcd8983e33e42355f98649193e20c npx wrangler d1 execute apex-command-center --remote --file migrations/social_inbox_handoff.sql
-- The Worker checks the columns (handoffReady), so everything else keeps working before this
-- is applied, and the hand off routes answer "Not available yet." until it is.
--
-- handoff_note   short staff text, at most 200 characters, plain text
-- handoff_label  needs_reply, needs_developer or fyi
-- handoff_by     email of the staff person who handed it on
-- handoff_at     when (ISO time)
-- handoff_seen   0 = the person it is for has not marked it Handled yet (this is the alert), 1 = cleared
ALTER TABLE social_inbox_conversation ADD COLUMN handoff_note TEXT;
ALTER TABLE social_inbox_conversation ADD COLUMN handoff_label TEXT;
ALTER TABLE social_inbox_conversation ADD COLUMN handoff_by TEXT;
ALTER TABLE social_inbox_conversation ADD COLUMN handoff_at TEXT;
ALTER TABLE social_inbox_conversation ADD COLUMN handoff_seen INTEGER NOT NULL DEFAULT 0;
