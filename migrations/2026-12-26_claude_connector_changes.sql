-- Apex connector for Claude, stage 1 (2026-12-26): what stage 2 (change history, the "Claude (AI)" badge, Undo)
-- needs, so the database is changed only once.
-- Add only: one new table of the connector and new EMPTY columns on five app tables that record nobody today.
-- Nothing reads or writes any of it in stage 1.
-- NOT applied to any database by the build: apply by hand, later, AFTER
-- 2026-12-07_claude_connector.sql and 2026-12-08_claude_connector_actions.sql.
-- BEFORE APPLYING, read only check on the live database, once per table (leave out a line whose column is there):
--   PRAGMA table_info(gm_jobs);  (and gm_finance, gm_partners, gm_roadmap, gm_base_ouro)
-- The apply command, with the account id in front:
--   CLOUDFLARE_ACCOUNT_ID=b52dcd8983e33e42355f98649193e20c npx wrangler d1 execute apex-command-center --remote --file migrations/2026-12-26_claude_connector_changes.sql

-- One row per changed field. old_value and new_value are what Undo and the badge are made from.
CREATE TABLE IF NOT EXISTS ai_changes (
  id            TEXT PRIMARY KEY,
  client_id     TEXT NOT NULL,
  connection_id TEXT,
  ai_user_id    TEXT,
  tool          TEXT NOT NULL,
  record_table  TEXT NOT NULL,
  record_id     TEXT NOT NULL,
  field         TEXT NOT NULL,
  old_value     TEXT,
  new_value     TEXT,
  changed_at    TEXT NOT NULL,
  undone_at     TEXT,
  undone_by     TEXT
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_ai_changes_client ON ai_changes (client_id, changed_at);
CREATE INDEX IF NOT EXISTS idx_ai_changes_record ON ai_changes (client_id, record_table, record_id);

ALTER TABLE gm_jobs ADD COLUMN created_by TEXT;
ALTER TABLE gm_jobs ADD COLUMN updated_by TEXT;
ALTER TABLE gm_finance ADD COLUMN created_by TEXT;
ALTER TABLE gm_finance ADD COLUMN updated_by TEXT;
ALTER TABLE gm_partners ADD COLUMN created_by TEXT;
ALTER TABLE gm_partners ADD COLUMN updated_by TEXT;
ALTER TABLE gm_roadmap ADD COLUMN created_by TEXT;
ALTER TABLE gm_roadmap ADD COLUMN updated_by TEXT;
ALTER TABLE gm_base_ouro ADD COLUMN created_by TEXT;
ALTER TABLE gm_base_ouro ADD COLUMN updated_by TEXT;
