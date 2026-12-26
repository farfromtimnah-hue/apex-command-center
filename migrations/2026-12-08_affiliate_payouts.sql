-- Affiliate payouts (Nicole, 2026-12-07). Record only: Apex moves no money.
-- NOT APPLIED by any script. Apply once, by hand, after migrations/affiliates_core.sql
-- and before the Worker that reads it. Until then every payout read says
-- "not available yet" and nothing is saved.
--
-- An affiliate's own payout setting, like the commission columns: all three set,
-- or all NULL (then the default for everyone applies). The default is the
-- billing_settings rows affiliate_default_payout_schedule, _day and _delay,
-- never inserted by a script. weekly: day 1 Monday to 7 Sunday; monthly: day 1 to 28.
ALTER TABLE apex_partners ADD COLUMN payout_schedule TEXT CHECK (payout_schedule IN ('weekly','monthly'));
ALTER TABLE apex_partners ADD COLUMN payout_day INTEGER;
ALTER TABLE apex_partners ADD COLUMN payout_delay_days INTEGER;

-- One row per payout staff marked as paid. seq counts per affiliate, so two marks
-- sent together cannot both be saved.
CREATE TABLE IF NOT EXISTS affiliate_payouts (
  id           TEXT PRIMARY KEY,
  partner_id   TEXT NOT NULL,
  seq          INTEGER NOT NULL,
  amount_cents INTEGER NOT NULL,
  note         TEXT,
  paid_by      TEXT NOT NULL,
  role         TEXT NOT NULL,
  paid_at      TEXT NOT NULL,
  UNIQUE (partner_id, seq)
);
-- What each payout covered: event_id is the affiliate_events row of the payment.
-- cents is negative where a payout took back a refund of money paid before.
CREATE TABLE IF NOT EXISTS affiliate_payout_items (
  payout_id TEXT NOT NULL,
  event_id  TEXT NOT NULL,
  cents     INTEGER NOT NULL,
  PRIMARY KEY (payout_id, event_id)
);
