-- REQUIRED publish step (Nicole, 2026-12-16: existing logins keep today's access).
-- The file keeps its first name; it is no longer optional.
-- Order: 2026-12-16_client_files.sql, then THIS, then the Worker, then the pages.
-- Run it ONCE. Running it again later would also mark people added since.
--
-- It marks every salesperson and staff login that exists now, so they keep what
-- they can do today: a salesperson's invoices on their own projects and costs as
-- the business set them, and staff costs. Owner, partner and finance logins need
-- nothing. People added later get the approved table. An owner can still switch
-- any of it off per person.
--   wrangler d1 execute apex-command-center --remote --file migrations/optional_cf_keep_todays_access.sql
INSERT INTO cf_person_perms (client_id, person_key, as_before, updated_by)
SELECT client_id, 'login:' || username, 1, 'keep todays access' FROM client_logins WHERE role IN ('seller', 'staff')
ON CONFLICT (client_id, person_key) DO UPDATE SET as_before = 1;

-- People invited but not signed in yet have no login row: they are marked by person.
INSERT INTO cf_person_perms (client_id, person_key, as_before, updated_by)
SELECT client_id, id, 1, 'keep todays access' FROM login_people WHERE role IN ('seller', 'staff') AND username IS NULL
ON CONFLICT (client_id, person_key) DO UPDATE SET as_before = 1;
