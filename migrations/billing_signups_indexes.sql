-- Indexes for the public sign up (2026-12-06). NOT applied by any script: apply once, by hand, after a dry run.
-- Every sign up query is served by one of these: the 24 hour row count (created_at), the open row of a phone (phone_e164, state),
-- the cleanup of old 'started' rows (the created_at index), and the affiliate sums (partner_id, client_id, occurred_at).
CREATE INDEX IF NOT EXISTS idx_billing_signups_created ON billing_signups (created_at);
CREATE INDEX IF NOT EXISTS idx_billing_signups_phone_state ON billing_signups (phone_e164, state, kind, livemode, claim_expires_at);
CREATE INDEX IF NOT EXISTS idx_affiliate_events_partner_client_time ON affiliate_events (partner_id, client_id, occurred_at);
