-- Two views on one passkey, 2026-12-07. Apply ONCE, by hand, BEFORE the Worker
-- that reads it. Not safe to run twice (part 2 rebuilds a live table).
--
-- 1) Which passkey made a session (business or affiliate). The view switcher
--    needs that key to still be live. Without this table there is no switcher.
CREATE TABLE IF NOT EXISTS login_session_passkeys (
  token_hash               TEXT PRIMARY KEY,
  webauthn_registration_id TEXT NOT NULL,
  created_at               TEXT NOT NULL
);

-- 2) One passkey may sign in to more than one business (one row per person).
--    Count login_passkeys before and after: the numbers must match.
CREATE TABLE login_passkeys_new (
  id                       TEXT PRIMARY KEY,
  person_id                TEXT NOT NULL,
  webauthn_registration_id TEXT NOT NULL,
  created_at               TEXT,
  revoked_at               TEXT,
  label                    TEXT,
  user_agent               TEXT,
  UNIQUE (person_id, webauthn_registration_id)
);
INSERT INTO login_passkeys_new (id, person_id, webauthn_registration_id, created_at, revoked_at, label, user_agent)
SELECT id, person_id, webauthn_registration_id, created_at, revoked_at, label, user_agent FROM login_passkeys;
DROP TABLE login_passkeys;
ALTER TABLE login_passkeys_new RENAME TO login_passkeys;
CREATE INDEX IF NOT EXISTS idx_login_passkeys_person ON login_passkeys (person_id);
CREATE INDEX IF NOT EXISTS idx_login_passkeys_registration ON login_passkeys (webauthn_registration_id);
