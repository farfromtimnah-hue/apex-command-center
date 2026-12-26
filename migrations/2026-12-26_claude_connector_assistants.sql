-- Apex connector for Claude, assistants' own sign in (2026-12-26): two per person switches.
--   connect_ai  "Connect Claude"
--   ai_others   "See and disconnect other people's Claude connections"
-- NULL = the role's default (partner or executive assistant: on; staff and finance staff: off).
-- Add only: two new EMPTY columns. It writes no row.
-- Until it is applied, only the owner can connect.
-- NOT applied to any database by the build: apply by hand, BEFORE the deploy
-- (a role change writes every switch column).
-- BEFORE APPLYING, read only check on the live database (the table comes from
-- migrations/2026-12-16_client_files.sql; if it is not there, apply that first):
--   PRAGMA table_info(cf_person_perms);
-- The apply command, with the account id in front:
--   CLOUDFLARE_ACCOUNT_ID=b52dcd8983e33e42355f98649193e20c npx wrangler d1 execute apex-command-center --remote --file migrations/2026-12-26_claude_connector_assistants.sql
ALTER TABLE cf_person_perms ADD COLUMN connect_ai INTEGER;
ALTER TABLE cf_person_perms ADD COLUMN ai_others INTEGER;
