-- Phone add-on phase 1: the seed for the TEST CLIENT ONLY (test-client-temp-001). NOT run by the build.
-- Nicole turns things on later, by hand: voice_enabled, addon_on and the test number list stay OFF / EMPTY here.
-- The number below is Apex's own Twilio number (the same one that sends the meeting texts); it is not a person's number.
INSERT OR IGNORE INTO phone_numbers (id, client_id, e164, label, role, voice_enabled, forward_mode)
  VALUES ('phone-num-test-001', 'test-client-temp-001', '+18134373318', 'Apex test line', 'test', 0, 'apex_number');
INSERT OR IGNORE INTO phone_settings (client_id, addon_on, allowlist_json)
  VALUES ('test-client-temp-001', 0, '[]');
