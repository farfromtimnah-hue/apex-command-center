-- Apex phone add-on, phase 1 (foundation). Written 2027-01-01, NOT applied to the live database by the build.
-- CREATE TABLE IF NOT EXISTS and indexes only. Every table has client_id and an index that starts with client_id,
-- so each business reads and writes only its own rows. Times are UTC text, "YYYY-MM-DD HH:MM:SS" (same as datetime('now')).
-- No secret and no phone number of a real person lives in this file.

CREATE TABLE IF NOT EXISTS phone_numbers (
  id                TEXT PRIMARY KEY,
  client_id         TEXT NOT NULL,
  e164              TEXT NOT NULL UNIQUE,
  label             TEXT,
  role              TEXT CHECK (role IN ('test','business')),
  twilio_number_sid TEXT,
  voice_enabled     INTEGER DEFAULT 0,
  forward_mode      TEXT CHECK (forward_mode IN ('apex_number','forward_all','forward_missed')),
  ring_cell_e164    TEXT,
  created_at        TEXT DEFAULT (datetime('now')),
  updated_at        TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_phone_numbers_client ON phone_numbers (client_id);

CREATE TABLE IF NOT EXISTS phone_settings (
  client_id             TEXT PRIMARY KEY,
  addon_on              INTEGER DEFAULT 0,
  answering_on          INTEGER DEFAULT 1,
  work_hours_json       TEXT,
  ring_outside_hours    INTEGER DEFAULT 0,
  rings_in_hours        INTEGER DEFAULT 2,
  rings_after_hours     INTEGER DEFAULT 1,
  languages_json        TEXT DEFAULT '["en","pt","es"]',
  ai_name               TEXT,
  greeting_friendly     TEXT,
  stage_questions_json  TEXT,
  do_not_say_json       TEXT,
  audio_keep_days       INTEGER DEFAULT 90,
  transcript_keep_days  INTEGER DEFAULT 365,
  monthly_minutes_cap   INTEGER DEFAULT 250,
  overage_limit_cents   INTEGER DEFAULT 0,
  daily_call_cap        INTEGER DEFAULT 40,
  per_caller_hourly     INTEGER DEFAULT 3,
  allowlist_json        TEXT,
  notice_ack_version    TEXT,
  notice_ack_at         TEXT,
  notice_ack_by         TEXT,
  followup_days_json    TEXT,
  show_number_badge     INTEGER DEFAULT 0,
  updated_at            TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS phone_user_prefs (
  user_email TEXT NOT NULL,
  client_id  TEXT NOT NULL,
  hand       TEXT DEFAULT 'right',
  PRIMARY KEY (user_email, client_id)
);
CREATE INDEX IF NOT EXISTS idx_phone_user_prefs_client ON phone_user_prefs (client_id);

CREATE TABLE IF NOT EXISTS phone_calls (
  id                    TEXT PRIMARY KEY,
  client_id             TEXT NOT NULL,
  call_sid              TEXT UNIQUE,
  source                TEXT DEFAULT 'live',
  direction             TEXT DEFAULT 'in',
  from_e164             TEXT,
  to_e164               TEXT,
  forwarded_from        TEXT,
  caller_key            TEXT,
  stir_verstat          TEXT,
  lead_id               TEXT,
  lead_match            TEXT,
  name_snap             TEXT,
  stage_snap            TEXT,
  town_snap             TEXT,
  language              TEXT,
  answered_by           TEXT,
  started_at            TEXT,
  answered_at           TEXT,
  ended_at              TEXT,
  duration_sec          INTEGER,
  billable_sec          INTEGER,
  status                TEXT,
  hops                  INTEGER DEFAULT 0,
  needs_you             INTEGER DEFAULT 0,
  needs_reason          TEXT,
  outcome               TEXT,
  their_words           TEXT,
  summary               TEXT,
  ai_flags_json         TEXT,
  callback_promised_for TEXT,
  callback_done_at      TEXT,
  spam                  INTEGER DEFAULT 0,
  not_customer          INTEGER DEFAULT 0,
  test                  INTEGER DEFAULT 0,
  el_conversation_id    TEXT,
  twilio_recording_sid  TEXT,
  audio_key             TEXT,
  audio_expires_at      TEXT,
  created_at            TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_phone_calls_client_started ON phone_calls (client_id, started_at);
CREATE INDEX IF NOT EXISTS idx_phone_calls_client_lead ON phone_calls (client_id, lead_id);

CREATE TABLE IF NOT EXISTS phone_call_events (
  id          TEXT PRIMARY KEY,
  client_id   TEXT NOT NULL,
  call_id     TEXT,
  at          TEXT DEFAULT (datetime('now')),
  kind        TEXT,
  detail_json TEXT,
  expires_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_phone_call_events_client_call ON phone_call_events (client_id, call_id);

CREATE TABLE IF NOT EXISTS phone_transcripts (
  call_id    TEXT PRIMARY KEY,
  client_id  TEXT NOT NULL,
  text       TEXT,
  expires_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_phone_transcripts_client ON phone_transcripts (client_id, expires_at);

CREATE TABLE IF NOT EXISTS phone_usage (
  client_id       TEXT NOT NULL,
  month           TEXT NOT NULL,
  calls           INTEGER DEFAULT 0,
  seconds_total   INTEGER DEFAULT 0,
  seconds_ai      INTEGER DEFAULT 0,
  overage_seconds INTEGER DEFAULT 0,
  alert80_sent    INTEGER DEFAULT 0,
  capalert_sent   INTEGER DEFAULT 0,
  PRIMARY KEY (client_id, month)
);

-- Rate buckets. caller_key is the last 10 digits of the caller, or 'anon' (every caller with no number shares it),
-- or a reserved word: '_refused' (one row a day per business that counts refused calls), '_minutes' (client_id '_all':
-- the seconds of every business that day). window_start is an hour ("YYYY-MM-DD HH") or a day ("YYYY-MM-DD").
CREATE TABLE IF NOT EXISTS phone_rate (
  client_id    TEXT NOT NULL,
  caller_key   TEXT NOT NULL,
  window_start TEXT NOT NULL,
  n            INTEGER DEFAULT 0,
  PRIMARY KEY (client_id, caller_key, window_start)
);

CREATE TABLE IF NOT EXISTS phone_blocks (
  client_id  TEXT NOT NULL,
  caller_key TEXT NOT NULL,
  reason     TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (client_id, caller_key)
);

-- Created now for phase 2 of the build; no phase 1 code writes to these two.
CREATE TABLE IF NOT EXISTS phone_tool_tokens (
  token_hash TEXT PRIMARY KEY,
  client_id  TEXT NOT NULL,
  call_id    TEXT,
  expires_at TEXT,
  uses       INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_phone_tool_tokens_client ON phone_tool_tokens (client_id);

CREATE TABLE IF NOT EXISTS phone_agent_versions (
  id          TEXT PRIMARY KEY,
  client_id   TEXT NOT NULL,
  kind        TEXT,
  text        TEXT,
  created_by  TEXT,
  live_at     TEXT,
  previous_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_phone_agent_versions_client ON phone_agent_versions (client_id);
