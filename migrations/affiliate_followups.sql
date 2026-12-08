-- Affiliate follow up (the partner area CRM). ADDITIVE ONLY: two new tables.
-- NOT APPLIED by any script. Apply once, by hand. Until it is applied the
-- partner area still lists the people with Call and WhatsApp, and the
-- Contacted mark and the notes say "Not available yet".
--
-- These are the affiliate's own marks. They never touch clients, a lead stage,
-- client_notes or any staff record.
CREATE TABLE IF NOT EXISTS affiliate_contacted (
  partner_id   TEXT NOT NULL,
  client_id    TEXT NOT NULL,
  contacted_at TEXT NOT NULL,
  PRIMARY KEY (partner_id, client_id)
);
CREATE TABLE IF NOT EXISTS affiliate_notes (
  id         TEXT PRIMARY KEY,
  partner_id TEXT NOT NULL,
  client_id  TEXT NOT NULL,
  content    TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_affiliate_notes_person ON affiliate_notes (partner_id, client_id, created_at);
