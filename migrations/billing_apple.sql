-- Apex billing, phase S7: the Apple subscription, server side only.
-- NOT APPLIED by any script. Apply once, by hand, before the Worker that reads it.
-- Until it is applied every Apple route answers "not ready" (409) and nothing else changes.
--
-- billing_plans.apple_product_id ALREADY EXISTS in migrations/billing_core.sql (applied), so it is
-- not added here: adding it again would fail.
-- Apple notice ids (notificationUUID) go in billing_events with source 'apple' (that table exists).
--
-- One row per business that asked Apple for a purchase token. status uses the same words as
-- billing_accounts: active, past_due, unpaid, canceled. last_signed_date is the signed time of the
-- newest Apple message used, as an ISO time: an older message is ignored.
-- Settings rows (billing_settings, never inserted by a script): apple_bundle_id, apple_sandbox_clients
-- (a JSON list of business ids, the test and App Review accounts).
CREATE TABLE IF NOT EXISTS billing_apple (
  client_id               TEXT PRIMARY KEY,
  app_account_token       TEXT NOT NULL UNIQUE,
  original_transaction_id TEXT UNIQUE,
  environment             TEXT,
  product_id              TEXT,
  status                  TEXT,
  expires_at              TEXT,
  grace_until             TEXT,
  auto_renew              INTEGER,
  last_signed_date        TEXT,
  updated_at              TEXT
);
