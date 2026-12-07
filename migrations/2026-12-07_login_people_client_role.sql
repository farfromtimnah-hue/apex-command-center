-- Apex connector for Claude: one more index on login_people.
-- Add only: one index. No column, no row and no other index of login_people is
-- changed, and no other table is touched.
-- NOT applied to any database by the build: apply by hand, later, after
-- migrations/2026-12-07_login_people_client_username.sql.
--
-- What the index serves: the owner read of a Google sign in
-- (client_id = ? AND role = 'client'). Without it that read costs one row for
-- each person of the business, and a business with 28 or more person rows could
-- not connect through a Google sign in.
--
-- BEFORE APPLYING, a read only check on the live database (it changes nothing):
--   PRAGMA index_list(login_people);
-- The apply command, with the account id in front:
--   CLOUDFLARE_ACCOUNT_ID=b52dcd8983e33e42355f98649193e20c npx wrangler d1 execute apex-command-center --remote --file migrations/2026-12-07_login_people_client_role.sql

CREATE INDEX IF NOT EXISTS idx_login_people_client_role ON login_people (client_id, role);
