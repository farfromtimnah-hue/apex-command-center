-- Who connected: the Facebook login's name and email, read once at Connect and shown to the owner (Social Connect and Lead Sync).
--
-- ADD ONLY. Six new nullable columns on two existing tables. No index, no other table, nothing changed or deleted.
-- social_connection: connected_email (lowercase, at most 254 characters, or NULL), connected_email_state ('shared' or
-- 'not_shared'), connected_by_name (the Facebook login's name).
-- gm_meta_connections (Lead Sync): connected_email, connected_email_state, and granted_scopes (a JSON list of the permission
-- names Facebook granted, so the ad numbers screen knows whether ads_read was granted without asking Meta first).
--
-- ORDER: deploy the Worker BEFORE or AFTER this file, either is safe. Before it, the Worker reads and shows nothing of these
-- (the connect still works, and the log says "columns_missing" once per connect). After it, new connects fill them.
--
-- SAFE TO RUN AGAIN: SQLite has no ADD COLUMN IF NOT EXISTS, so an ALTER fails with "duplicate column name" when the column is
-- already there. That error is harmless and changes nothing. To run only what is still missing, save the output of
--   PRAGMA table_info(social_connection)   and   PRAGMA table_info(gm_meta_connections)
-- as JSON and run  node scripts/migration-columns-check.mjs migrations/meta_connected_email.sql social_connection=a.json gm_meta_connections=b.json
-- It prints only the ALTER lines whose column is missing. It never connects to any database.
--
-- Apply (coordinator only, after Nicole's yes, never by a build): the database session applies this file.

ALTER TABLE social_connection ADD COLUMN connected_email TEXT;
ALTER TABLE social_connection ADD COLUMN connected_email_state TEXT;
ALTER TABLE social_connection ADD COLUMN connected_by_name TEXT;
ALTER TABLE gm_meta_connections ADD COLUMN connected_email TEXT;
ALTER TABLE gm_meta_connections ADD COLUMN connected_email_state TEXT;
ALTER TABLE gm_meta_connections ADD COLUMN granted_scopes TEXT;
