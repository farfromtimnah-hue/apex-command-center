-- Lead card redesign, phase 1 (2026-12-20). Additive only: nothing is dropped,
-- renamed or rewritten. ALTER TABLE ADD COLUMN is not repeatable, so this file
-- is applied ONCE by hand:
--   CLOUDFLARE_ACCOUNT_ID=b52dcd8983e33e42355f98649193e20c npx wrangler d1 execute apex-command-center --remote --file=migrations/lead_card_redesign.sql
-- It was first proven on a throwaway SQLite copy of the live schema.

-- People on one lead: a couple is ONE lead with two people.
ALTER TABLE gm_leads ADD COLUMN is_couple INTEGER DEFAULT 0;
ALTER TABLE gm_leads ADD COLUMN spouse_name TEXT;
ALTER TABLE gm_leads ADD COLUMN spouse_phone TEXT;
ALTER TABLE gm_leads ADD COLUMN has_kids INTEGER DEFAULT 0;
ALTER TABLE gm_leads ADD COLUMN kids_names TEXT;
ALTER TABLE gm_leads ADD COLUMN decision_maker TEXT;        -- null, 'primary' or 'spouse'
ALTER TABLE gm_leads ADD COLUMN default_contact TEXT DEFAULT 'primary';
ALTER TABLE gm_leads ADD COLUMN pref_method_primary TEXT;   -- call, text, whatsapp or null
ALTER TABLE gm_leads ADD COLUMN pref_method_spouse TEXT;
ALTER TABLE gm_leads ADD COLUMN lang_primary TEXT;          -- en, pt, es or null
ALTER TABLE gm_leads ADD COLUMN lang_spouse TEXT;

-- Matching keys for duplicates (the display values stay as typed).
ALTER TABLE gm_leads ADD COLUMN phone_key TEXT;             -- digits only, last 10
ALTER TABLE gm_leads ADD COLUMN spouse_phone_key TEXT;
ALTER TABLE gm_leads ADD COLUMN email_key TEXT;             -- lowercased, trimmed

-- Sources as a list; origem stays and holds the first source.
ALTER TABLE gm_leads ADD COLUMN sources_json TEXT;

-- A merged copy stays in the table, hidden, so a merge can be undone.
ALTER TABLE gm_leads ADD COLUMN merged_into_lead_id TEXT;
ALTER TABLE gm_leads ADD COLUMN merged_at TEXT;

-- Thumbtack's own link for the customer to review the pro. Cleared on disconnect.
ALTER TABLE gm_leads ADD COLUMN thumbtack_review_link TEXT;

CREATE INDEX IF NOT EXISTS idx_gm_leads_phone_key ON gm_leads (client_id, phone_key);
CREATE INDEX IF NOT EXISTS idx_gm_leads_email_key ON gm_leads (client_id, email_key);

CREATE TABLE IF NOT EXISTS gm_lead_links (
  id            TEXT PRIMARY KEY,
  client_id     TEXT NOT NULL,
  lead_id       TEXT NOT NULL,
  other_lead_id TEXT NOT NULL,
  kind          TEXT NOT NULL,                -- same_customer | not_duplicate
  created_at    TEXT,
  created_by    TEXT
);
CREATE INDEX IF NOT EXISTS idx_gm_lead_links_lead ON gm_lead_links (client_id, lead_id);

-- One row per child row a merge moved, so an undo moves exactly those rows back.
CREATE TABLE IF NOT EXISTS gm_lead_merge_rows (
  id                TEXT PRIMARY KEY,
  client_id         TEXT NOT NULL,
  survivor_lead_id  TEXT NOT NULL,
  merged_lead_id    TEXT NOT NULL,
  table_name        TEXT NOT NULL,
  row_id            TEXT NOT NULL,
  created_at        TEXT
);
CREATE INDEX IF NOT EXISTS idx_gm_lead_merge_rows_survivor ON gm_lead_merge_rows (client_id, survivor_lead_id);

-- The business's own text templates. Separate from message_templates (Apex's own).
CREATE TABLE IF NOT EXISTS gm_text_templates (
  id            TEXT PRIMARY KEY,
  client_id     TEXT NOT NULL,
  group_name    TEXT,
  title         TEXT NOT NULL,
  body_en       TEXT,
  body_pt       TEXT,
  body_es       TEXT,
  objection_key TEXT,
  favorite      INTEGER DEFAULT 0,
  sort_order    INTEGER DEFAULT 0,
  archived      INTEGER DEFAULT 0,
  created_at    TEXT,
  updated_at    TEXT,
  updated_by    TEXT
);
CREATE INDEX IF NOT EXISTS idx_gm_text_templates_client ON gm_text_templates (client_id, archived);
