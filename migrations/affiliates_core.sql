-- Apex affiliates, phase S9. Record and calculate only: nothing is ever paid out.
-- NOT APPLIED by any script. Apply once, by hand, before the Worker that reads it.
-- Until it is applied every code path that reads these columns or tables reads
-- nothing and changes nothing (a failed read never locks anyone out).
--
-- An affiliate IS a Business System row of apex_partners (plan = 'business_system',
-- with a referral_slug). There is no second affiliate list and no second code system.
--
-- No rate is written here or anywhere in code. Staff types the numbers on the
-- Apex Partner screen. A partner's own terms win over the defaults, which are
-- billing_settings rows (affiliates_enabled, affiliate_default_mode,
-- affiliate_default_value, affiliate_default_months), never inserted by a script.

-- percent: basis points (2000 means 20 percent). flat: cents per paid invoice.
ALTER TABLE apex_partners ADD COLUMN commission_mode TEXT CHECK (commission_mode IN ('percent','flat'));
ALTER TABLE apex_partners ADD COLUMN commission_value INTEGER;
-- NULL means no limit; otherwise only the first N paid invoices of a business earn it.
ALTER TABLE apex_partners ADD COLUMN commission_months INTEGER;

-- One row per Stripe event that matters. The terms used are copied onto the row
-- at the moment it is written, so a later change of the rate never rewrites history.
-- commission_cents is negative for a refund and NULL when no terms were set.
CREATE TABLE IF NOT EXISTS affiliate_events (
  id                TEXT PRIMARY KEY,
  client_id         TEXT NOT NULL,
  partner_id        TEXT NOT NULL,
  kind              TEXT NOT NULL CHECK (kind IN ('paid','refunded','disputed','dispute_closed')),
  stripe_invoice_id TEXT,
  stripe_charge_id  TEXT,
  amount_cents      INTEGER,
  currency          TEXT,
  rate_mode         TEXT,
  rate_value        INTEGER,
  rate_months       INTEGER,
  commission_cents  INTEGER,
  livemode          INTEGER NOT NULL,
  occurred_at       TEXT NOT NULL,
  stripe_event_id   TEXT NOT NULL UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_affiliate_events_partner ON affiliate_events (partner_id, occurred_at);
CREATE INDEX IF NOT EXISTS idx_affiliate_events_client ON affiliate_events (client_id, kind);
CREATE INDEX IF NOT EXISTS idx_affiliate_events_invoice ON affiliate_events (stripe_invoice_id);

-- Who changed which terms, and from what to what. scope is a partner id, or the
-- word 'defaults' for the default for everyone. old_terms and new_terms are
-- small JSON texts: {"mode":..,"value":..,"months":..}.
CREATE TABLE IF NOT EXISTS affiliate_audit (
  id         TEXT PRIMARY KEY,
  scope      TEXT NOT NULL,
  changed_by TEXT NOT NULL,
  role       TEXT NOT NULL,
  old_terms  TEXT,
  new_terms  TEXT,
  changed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_affiliate_audit_scope ON affiliate_audit (scope, changed_at);
