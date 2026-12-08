-- Apex billing, the iPhone subscribe screens (2026-12-07). NOT APPLIED by any script. Apply once, by hand, before or
-- after the Worker that reads it: until it is applied the app's card button answers "not ready" and nothing else changes.
--
-- A single use ticket that carries a signed in owner (or a verified new sign up) from the app to the card payment page
-- in Safari. Only hashes are stored. used_at is set by one guarded UPDATE, so a ticket works once.
CREATE TABLE IF NOT EXISTS billing_web_tickets (
  ticket_hash        TEXT PRIMARY KEY,
  client_id          TEXT NOT NULL,
  signup_id          TEXT,
  language           TEXT,
  expires_at         TEXT NOT NULL,
  used_at            TEXT,
  session_hash       TEXT UNIQUE,
  session_expires_at TEXT,
  created_at         TEXT NOT NULL
);
-- Settings rows (billing_settings, set by hand, never by a script):
--   apple_screen_style  web_first_with_link (the default) or two_equal_buttons
--   apple_bundle_id     com.resonatebusinesssystems.apexcommandcenter
