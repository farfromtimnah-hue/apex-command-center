-- Affiliate (partner) login, 2026-12-07. ADDITIVE ONLY: four new tables, nothing
-- existing is changed. NOT APPLIED by any script. Apply once, by hand, before
-- the Worker that reads it. Until it is applied every affiliate login route
-- answers "Not available yet" and the staff Affiliates tab shows no access column.
--
-- WHY SEPARATE TABLES (security first): an affiliate is an apex_partners row on
-- the Business System side. It belongs to no business, so it must never get a
-- client_logins row or a client_auth_tokens session (those are what every
-- client route accepts). The affiliate session lives only in affiliate_sessions
-- and its token starts with "afp_", which authenticate() never accepts, so an
-- affiliate token is refused (401) by every route except /api/affiliate-portal/*.
--
-- The way in is the same as for owners: an invite link made by staff, a one
-- time code to the stored mobile number (Stytch: SMS for +1, WhatsApp for +55),
-- then a passkey. Never a password.

-- One person per affiliate (apex_partners.id). phone_e164 is unique across
-- affiliates. A number that also signs in to a business (login_people) is one
-- Stytch user with one passkey: the same registration id is then listed in both
-- allow lists (TWO VIEWS in worker/index.js).
CREATE TABLE IF NOT EXISTS affiliate_people (
  id              TEXT PRIMARY KEY,
  partner_id      TEXT NOT NULL UNIQUE,
  display_name    TEXT NOT NULL,
  phone_e164      TEXT NOT NULL UNIQUE,
  stytch_user_id  TEXT,
  status          TEXT NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'active', 'disabled')),
  created_by      TEXT,
  created_at      TEXT NOT NULL,
  accepted_at     TEXT,
  last_login_at   TEXT
);

-- One row per invite link. Only the SHA-256 of the link token is stored. A new
-- invite replaces every older unused one of the same person.
CREATE TABLE IF NOT EXISTS affiliate_invites (
  id                   TEXT PRIMARY KEY,
  person_id            TEXT NOT NULL,
  token_hash           TEXT NOT NULL UNIQUE,
  expires_at           TEXT NOT NULL,
  used_at              TEXT,
  replaced_at          TEXT,
  code_verify_failures INTEGER NOT NULL DEFAULT 0,
  last_send_at         TEXT,
  stytch_method_id     TEXT,
  register_until       TEXT,
  created_at           TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_affiliate_invites_person ON affiliate_invites (person_id);

-- The affiliate passkey allow-list. A sign in counts only when its Stytch
-- registration id is here and not revoked.
CREATE TABLE IF NOT EXISTS affiliate_passkeys (
  id                       TEXT PRIMARY KEY,
  person_id                TEXT NOT NULL,
  webauthn_registration_id TEXT NOT NULL UNIQUE,
  created_at               TEXT NOT NULL,
  revoked_at               TEXT,
  label                    TEXT
);
CREATE INDEX IF NOT EXISTS idx_affiliate_passkeys_person ON affiliate_passkeys (person_id);

-- Affiliate sessions. Only the SHA-256 of the token is stored. 30 days.
CREATE TABLE IF NOT EXISTS affiliate_sessions (
  token_hash  TEXT PRIMARY KEY,
  person_id   TEXT NOT NULL,
  partner_id  TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_affiliate_sessions_person ON affiliate_sessions (person_id);
