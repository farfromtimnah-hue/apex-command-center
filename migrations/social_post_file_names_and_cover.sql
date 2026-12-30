-- Apex Post calendar fixes (2026-12-30). ADDITIVE ONLY: two nullable columns. Nothing is read, changed or removed.
-- NOT applied by any build. Apply only after Nicole says yes. SQLite cannot add a column twice, so run it through the
-- check script, which prints only the lines whose column is still missing:
--   CLOUDFLARE_ACCOUNT_ID=b52dcd8983e33e42355f98649193e20c npx wrangler d1 execute apex-command-center --remote --json --command "PRAGMA table_info(social_media)" > /tmp/t1.json
--   CLOUDFLARE_ACCOUNT_ID=b52dcd8983e33e42355f98649193e20c npx wrangler d1 execute apex-command-center --remote --json --command "PRAGMA table_info(sched_item)" > /tmp/t2.json
--   node scripts/social-post-columns-check.mjs /tmp/t1.json /tmp/t2.json > /tmp/todo.sql   (then run /tmp/todo.sql with --file)
-- Do not run wrangler login. Until applied the Worker keeps working: no file names, no cover frame ("not available yet").
ALTER TABLE social_media ADD COLUMN filename TEXT;
ALTER TABLE sched_item ADD COLUMN cover_ms INTEGER;
