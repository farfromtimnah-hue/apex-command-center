-- Apex billing, phase S1. Tables only. NO seed rows: no plan, no price, no
-- setting, no text is inserted here (rows are added by hand later).
-- Not applied by any script. Apply once, by hand, before the Worker that reads it.
--
-- A column inside a UNIQUE rule is NOT NULL, except billing_signups.checkout_session_id
-- (NULL until Stripe gives one; an empty string is never stored there).
-- livemode is 0 for sandbox (Stripe test mode) rows, 1 for live rows.

CREATE TABLE IF NOT EXISTS billing_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT,
  updated_by TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS billing_plans (
  plan_key         TEXT NOT NULL,
  livemode         INTEGER NOT NULL,
  trade            TEXT NOT NULL CHECK (trade IN ('cleaning','construction')),
  size             INTEGER,
  interval         TEXT NOT NULL CHECK (interval IN ('month','year')),
  stripe_price_id  TEXT NOT NULL UNIQUE,
  apple_product_id TEXT,
  included_seats   INTEGER NOT NULL,
  active           INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (plan_key, livemode)
);

CREATE TABLE IF NOT EXISTS billing_signups (
  id                  TEXT PRIMARY KEY,
  kind                TEXT NOT NULL CHECK (kind IN ('signup','link','restart')),
  client_id           TEXT NOT NULL,
  person_id           TEXT NOT NULL,
  livemode            INTEGER NOT NULL,
  state               TEXT NOT NULL CHECK (state IN ('started','verified','checkout','paid','fulfilling','done','expired','failed')),
  plan_key            TEXT NOT NULL,
  business_name       TEXT,
  owner_name          TEXT,
  phone_e164          TEXT NOT NULL,
  email               TEXT,
  language            TEXT,
  claim_token         TEXT,
  claim_expires_at    TEXT,
  phone_verified_at   TEXT,
  stytch_method_id    TEXT,
  stytch_user_id      TEXT,
  code_sends          INTEGER NOT NULL DEFAULT 0,
  code_failures       INTEGER NOT NULL DEFAULT 0,
  last_send_at        TEXT,
  checkout_session_id TEXT UNIQUE,
  checkout_attempt    INTEGER NOT NULL DEFAULT 0,
  fulfill_attempts    INTEGER NOT NULL DEFAULT 0,
  claimed_at          TEXT,
  affiliate_ref       TEXT,
  affiliate_via       TEXT,
  terms_version       TEXT,
  agreed_at           TEXT,
  agreed_ip           TEXT,
  agreed_device       TEXT,
  agreed_text         TEXT,
  last_error          TEXT,
  created_at          TEXT,
  updated_at          TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_billing_signups_phone_live
  ON billing_signups (phone_e164, livemode) WHERE state IN ('checkout','paid','fulfilling');
CREATE UNIQUE INDEX IF NOT EXISTS idx_billing_signups_client_signup
  ON billing_signups (client_id, livemode) WHERE kind = 'signup';
CREATE INDEX IF NOT EXISTS idx_billing_signups_token ON billing_signups (claim_token);
CREATE INDEX IF NOT EXISTS idx_billing_signups_state ON billing_signups (state, updated_at);

CREATE TABLE IF NOT EXISTS billing_accounts (
  client_id             TEXT PRIMARY KEY,
  plan_key              TEXT,
  source                TEXT CHECK (source IN ('stripe','apple','none')),
  livemode              INTEGER,
  status                TEXT,
  past_due_since        TEXT,
  hold_past_due_since   TEXT,
  locked_since          TEXT,
  ended_at              TEXT,
  records_erase_after   TEXT,
  pictures_erase_after  TEXT,
  cancel_at             TEXT,
  current_period_end    TEXT,
  override              TEXT CHECK (override IS NULL OR override IN ('comp','lock')),
  override_by           TEXT,
  override_until        TEXT,
  override_note         TEXT,
  synced_at             TEXT,
  created_at            TEXT
);
CREATE INDEX IF NOT EXISTS idx_billing_accounts_status ON billing_accounts (status, past_due_since);
CREATE INDEX IF NOT EXISTS idx_billing_accounts_override ON billing_accounts (override_until);

CREATE TABLE IF NOT EXISTS billing_stripe (
  client_id              TEXT PRIMARY KEY,
  stripe_customer_id     TEXT NOT NULL UNIQUE,
  stripe_subscription_id TEXT NOT NULL UNIQUE,
  price_id               TEXT,
  status                 TEXT,
  cancel_reason          TEXT
);

CREATE TABLE IF NOT EXISTS billing_events (
  event_id     TEXT PRIMARY KEY,
  source       TEXT,
  type         TEXT,
  object_id    TEXT,
  livemode     INTEGER,
  received_at  TEXT,
  processed_at TEXT,
  attempts     INTEGER NOT NULL DEFAULT 0,
  last_error   TEXT
);
CREATE INDEX IF NOT EXISTS idx_billing_events_open ON billing_events (processed_at, received_at);

CREATE TABLE IF NOT EXISTS billing_alerts (
  id           TEXT PRIMARY KEY,
  subject_id   TEXT NOT NULL,
  kind         TEXT NOT NULL,
  ref          TEXT NOT NULL,
  client_id    TEXT,
  signup_id    TEXT,
  created_at   TEXT,
  pushed_at    TEXT,
  contacted_by TEXT,
  contacted_at TEXT,
  resolved_at  TEXT,
  note         TEXT,
  UNIQUE (subject_id, kind, ref)
);

CREATE TABLE IF NOT EXISTS billing_cancel_intents (
  id         TEXT PRIMARY KEY,
  client_id  TEXT,
  person_id  TEXT,
  clicked_at TEXT,
  outcome    TEXT,
  outcome_at TEXT
);

CREATE TABLE IF NOT EXISTS billing_tokens (
  token_hash TEXT PRIMARY KEY,
  login_key  TEXT,
  client_id  TEXT,
  expires_at TEXT,
  created_at TEXT
);

-- The sign up code sends count a phone, not only a person.
ALTER TABLE login_code_sends ADD COLUMN phone_hash TEXT;
CREATE INDEX IF NOT EXISTS idx_login_code_sends_phone ON login_code_sends (phone_hash, created_at);
