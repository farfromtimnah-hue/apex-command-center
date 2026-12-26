-- Security pass 2026-12-07. NOT APPLIED. Apply once, before the Worker deploy
-- or after (the Worker code refuses the duplicate by itself; this makes the
-- database refuse it too).
--
-- One commission per Stripe invoice: two DIFFERENT Stripe events for the same
-- invoice could each write a 'paid' row (only stripe_event_id was unique).
-- One take back per charge and refunded total: two refund events for the same
-- charge arriving together could each subtract.
--
-- Check first (must return no rows; the live table had 0 rows on 2026-12-07):
--   SELECT stripe_invoice_id, COUNT(*) FROM affiliate_events WHERE kind = 'paid' AND stripe_invoice_id IS NOT NULL GROUP BY 1 HAVING COUNT(*) > 1;
--   SELECT stripe_charge_id, amount_cents, COUNT(*) FROM affiliate_events WHERE kind = 'refunded' AND stripe_charge_id IS NOT NULL GROUP BY 1, 2 HAVING COUNT(*) > 1;
CREATE UNIQUE INDEX IF NOT EXISTS uq_affiliate_events_paid_invoice
  ON affiliate_events (stripe_invoice_id) WHERE kind = 'paid' AND stripe_invoice_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_affiliate_events_refund_charge_amount
  ON affiliate_events (stripe_charge_id, amount_cents) WHERE kind = 'refunded' AND stripe_charge_id IS NOT NULL AND amount_cents IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_affiliate_events_dispute_lost_charge
  ON affiliate_events (stripe_charge_id) WHERE kind = 'dispute_closed' AND commission_cents IS NOT NULL AND stripe_charge_id IS NOT NULL;
