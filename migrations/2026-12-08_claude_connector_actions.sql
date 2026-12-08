-- Apex connector for Claude, actions build (branch connector-actions).
-- Add only: new columns on ai_users and one new table of the connector. It
-- changes no app table and writes no row.
-- NOT applied to any database by the build: apply by hand, later, AFTER
-- migrations/2026-12-07_claude_connector.sql.
--
-- What it adds:
--   * Two new LOOK switches: invoices_on and documents_on.
--   * One DRAFT switch per area that has draft or change actions:
--     leads_draft, calendar_draft, projects_draft, estimates_draft,
--     invoices_draft, documents_draft. A draft switch works only together with
--     the look switch of its area (the Worker checks both, and the owner's save
--     turns the look switch on with it and the draft switch off with it).
--   * ai_estimate_drafts: an estimate the assistant is building WITH the owner,
--     field by field, before it is complete enough to become a real draft
--     estimate in Apex. It is the assistant's working copy only: nothing in it
--     is shown to a customer. When it is placed into Apex it becomes an
--     ordinary draft estimate (status draft) made by the app's own code.
-- Every switch is OFF unless its value is exactly 1. Default 0.
--
-- BEFORE APPLYING, read only check on the live database:
--   PRAGMA table_info(ai_users);
-- If a column of this file is already there, leave its line out (ALTER TABLE
-- ADD COLUMN refuses a column that exists).
-- The apply command, with the account id in front:
--   CLOUDFLARE_ACCOUNT_ID=b52dcd8983e33e42355f98649193e20c npx wrangler d1 execute apex-command-center --remote --file migrations/2026-12-08_claude_connector_actions.sql

ALTER TABLE ai_users ADD COLUMN invoices_on     INTEGER NOT NULL DEFAULT 0 CHECK (invoices_on IN (0,1));
ALTER TABLE ai_users ADD COLUMN documents_on    INTEGER NOT NULL DEFAULT 0 CHECK (documents_on IN (0,1));
ALTER TABLE ai_users ADD COLUMN leads_draft     INTEGER NOT NULL DEFAULT 0 CHECK (leads_draft IN (0,1));
ALTER TABLE ai_users ADD COLUMN calendar_draft  INTEGER NOT NULL DEFAULT 0 CHECK (calendar_draft IN (0,1));
ALTER TABLE ai_users ADD COLUMN projects_draft  INTEGER NOT NULL DEFAULT 0 CHECK (projects_draft IN (0,1));
ALTER TABLE ai_users ADD COLUMN estimates_draft INTEGER NOT NULL DEFAULT 0 CHECK (estimates_draft IN (0,1));
ALTER TABLE ai_users ADD COLUMN invoices_draft  INTEGER NOT NULL DEFAULT 0 CHECK (invoices_draft IN (0,1));
ALTER TABLE ai_users ADD COLUMN documents_draft INTEGER NOT NULL DEFAULT 0 CHECK (documents_draft IN (0,1));

-- One estimate being built with the owner. body is the JSON of the fields so
-- far (validated by the Worker before every save, at most 60 KB). sources is
-- the JSON list of where filled values came from (field, source), as the
-- assistant reported them. placed_estimate_id is set once, when the draft
-- became a real draft estimate in Apex; a placed draft is never changed again.
CREATE TABLE IF NOT EXISTS ai_estimate_drafts (
  id                 TEXT PRIMARY KEY,
  client_id          TEXT NOT NULL,
  lead_id            TEXT,
  body               TEXT NOT NULL,
  sources            TEXT NOT NULL DEFAULT '[]',
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL,
  placed_estimate_id TEXT,
  placed_at          TEXT
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_ai_estimate_drafts_client ON ai_estimate_drafts (client_id, updated_at);
