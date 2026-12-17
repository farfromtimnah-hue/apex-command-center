-- OPTIONAL. NOT part of the publish steps unless Nicole says so.
--
-- The approved default table takes three things away from logins that exist today:
--   salespeople lose invoices on their own jobs, salespeople lose costs and margins
--   (only where the business never chose), and staff without finance access lose
--   costs and margins.
-- Running this ONCE, right after 2026-12-16_client_files.sql, marks every salesperson
-- and staff login that exists now so those keep what they can do today. People added
-- later get the table. An owner can still switch any of it off per person.
--   wrangler d1 execute apex-command-center --remote --file migrations/optional_cf_keep_todays_access.sql
INSERT INTO cf_person_perms (client_id, person_key, as_before, updated_by)
SELECT client_id, 'login:' || username, 1, 'keep todays access' FROM client_logins WHERE role IN ('seller', 'staff')
ON CONFLICT (client_id, person_key) DO UPDATE SET as_before = 1;

-- People invited but not signed in yet have no login row: they are marked by person.
INSERT INTO cf_person_perms (client_id, person_key, as_before, updated_by)
SELECT client_id, id, 1, 'keep todays access' FROM login_people WHERE role IN ('seller', 'staff') AND username IS NULL
ON CONFLICT (client_id, person_key) DO UPDATE SET as_before = 1;
