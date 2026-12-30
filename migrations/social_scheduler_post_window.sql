-- Apex Post Scheduler, Phase 2 (the New post window, 2026-12-29). ADDITIVE ONLY: one new table.
-- Nothing existing is read, changed or removed, and every statement can be run again safely.
-- This is NOT applied by any build. Apply only after Nicole says yes:
--   CLOUDFLARE_ACCOUNT_ID=b52dcd8983e33e42355f98649193e20c npx wrangler d1 execute apex-command-center --remote --file migrations/social_scheduler_post_window.sql
-- Do not run wrangler login. There is no ALTER here, so no column check script is needed (the check script of
-- social_meta_layer.sql exists only because SQLite cannot add a column twice).
--
-- What the New post window stores where (checked against migrations/social_scheduler.sql):
--   per language files        sched_item.media_ids        (one item per account, so each language keeps its own files)
--   per channel words         sched_item.caption          (a channel with its own words just has its own caption)
--   the moved mark            sched_log                   (the 'edit' row "changed, approve again"; no column needed)
--   the YouTube title         NOT stored anywhere today   -> this table
-- A YouTube plan is only a saved plan. Nothing in the Worker reads this table to publish: posting to YouTube is
-- not built yet (design section 3.9), so a plan can never go out.
CREATE TABLE IF NOT EXISTS sched_youtube_plan (
    id               TEXT PRIMARY KEY,
    business_id      TEXT NOT NULL,
    group_id         TEXT NOT NULL,
    connection_id    TEXT NOT NULL,
    language         TEXT NOT NULL,
    title            TEXT NOT NULL,
    description      TEXT NOT NULL DEFAULT '',
    media_ids        TEXT NOT NULL DEFAULT '[]',
    scheduled_local  TEXT,
    tz               TEXT NOT NULL DEFAULT 'America/New_York',
    status           TEXT NOT NULL DEFAULT 'plan',
    created_by       TEXT NOT NULL,
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sched_youtube_plan_group ON sched_youtube_plan (business_id, group_id);
