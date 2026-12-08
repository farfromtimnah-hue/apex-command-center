-- Proof Vault for affiliates, 2026-12-07. ADDITIVE ONLY: one new table.
-- NOT APPLIED by any script. Apply once, by hand. Until then the staff section
-- and the partner area say "Not available yet".
--
-- Real, named people only. It starts empty; nothing is seeded.
-- permission = 1 means "this person gave permission to be shown". Only those
-- rows are ever sent to an affiliate.
CREATE TABLE IF NOT EXISTS affiliate_proof (
  id             TEXT PRIMARY KEY,
  owner_name     TEXT NOT NULL,
  business_name  TEXT NOT NULL,
  quote          TEXT NOT NULL,
  before_text    TEXT,
  after_text     TEXT,
  permission     INTEGER NOT NULL DEFAULT 0 CHECK (permission IN (0, 1)),
  created_by     TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
