-- Client files (2026-12-16). Six new tables. No existing table or row is touched,
-- BUT the Worker starts applying the approved default switches as soon as these
-- tables exist, and that changes what existing logins can do (salespeople lose
-- invoices and costs, staff without finance lose costs).
-- Nicole's ruling: existing logins keep today's access. So ALWAYS run
-- optional_cf_keep_todays_access.sql right after this one and BEFORE the Worker.
--   wrangler d1 execute apex-command-center --remote --file migrations/2026-12-16_client_files.sql

-- A person's own Advanced switches. NULL = the role's default.
-- person_key: login_people.id, or 'login:<username>' for an old style login.
CREATE TABLE IF NOT EXISTS cf_person_perms (
  client_id     TEXT NOT NULL,
  person_key    TEXT NOT NULL,
  files_own     INTEGER,
  files_all     INTEGER,
  files_private INTEGER,
  money         INTEGER,
  see_costs     INTEGER,
  prices        INTEGER,
  as_before     INTEGER,
  updated_by    TEXT,
  updated_at    TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (client_id, person_key)
);

-- What lies over a file that already has its own row somewhere.
-- source: lead, job, condition, sub_coi, sub_wc, apex (client_documents), own (cf_files).
CREATE TABLE IF NOT EXISTS cf_file_meta (
  client_id      TEXT NOT NULL,
  source         TEXT NOT NULL,
  source_id      TEXT NOT NULL,
  type_key       TEXT,
  staff_type_key TEXT,
  folder_id      TEXT,
  title          TEXT,
  expires_on     TEXT,
  expiry_skipped INTEGER NOT NULL DEFAULT 0,
  private        INTEGER NOT NULL DEFAULT 0,
  text_index     TEXT,
  set_by_login   TEXT,
  updated_by     TEXT,
  updated_at     TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (client_id, source, source_id)
);
CREATE INDEX IF NOT EXISTS idx_cf_file_meta_expires ON cf_file_meta (expires_on);

-- Files of the business that belong to no customer and no project.
CREATE TABLE IF NOT EXISTS cf_files (
  id                TEXT PRIMARY KEY,
  client_id         TEXT NOT NULL,
  r2_key            TEXT NOT NULL,
  file_name         TEXT,
  content_type      TEXT NOT NULL,
  size_bytes        INTEGER,
  uploaded_by       TEXT,
  uploaded_by_login TEXT,
  created_at        TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_cf_files_client ON cf_files (client_id);

-- job_id NULL: a folder of the standard setup, shown for every project.
CREATE TABLE IF NOT EXISTS cf_folders (
  id         TEXT PRIMARY KEY,
  client_id  TEXT NOT NULL,
  job_id     TEXT,
  parent_id  TEXT,
  name       TEXT NOT NULL,
  private    INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  removed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_cf_folders_client ON cf_folders (client_id);

-- Job slots (side 'business') and Apex's own extra slots (side 'staff', client_id '*').
-- No rows for a business = the default set of its trade.
CREATE TABLE IF NOT EXISTS cf_slots (
  id         TEXT PRIMARY KEY,
  client_id  TEXT NOT NULL,
  side       TEXT NOT NULL DEFAULT 'business',
  type_key   TEXT NOT NULL,
  label_en   TEXT NOT NULL,
  label_pt   TEXT NOT NULL,
  sort       INTEGER NOT NULL DEFAULT 0,
  removed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_cf_slots_client ON cf_slots (client_id, side);

CREATE TABLE IF NOT EXISTS cf_settings (
  client_id  TEXT PRIMARY KEY,
  same_setup INTEGER
);
