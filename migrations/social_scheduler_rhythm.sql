-- Apex Post Scheduler, Phase 3 (the rhythm, slots and the focus setting, 2026-12-29). ADDITIVE ONLY: two new tables.
-- Nothing existing is read, changed or removed, and every statement can be run again safely.
-- This is NOT applied by any build. Apply only after Nicole says yes:
--   CLOUDFLARE_ACCOUNT_ID=b52dcd8983e33e42355f98649193e20c npx wrangler d1 execute apex-command-center --remote --file migrations/social_scheduler_rhythm.sql
-- Do not run wrangler login. There is no ALTER here, so no column check script is needed.
--
-- A slot is only a place on the calendar: a day of the week, a time, a content type and who it is for. It never posts
-- anything and no code that publishes reads these tables. The stars on the calendar come from the stats tables that
-- already exist (social_post and social_post_metric), so nothing new is stored for them.

-- One row per slot. dow: 0 Sunday to 6 Saturday. time_local: Eastern wall clock "HH:MM", 24 hour.
-- content_type: any, reel, clip, tip, carousel. scope: all, en, pt, or the id of one Instagram or Facebook account.
CREATE TABLE IF NOT EXISTS sched_rhythm_slot (
    id           TEXT PRIMARY KEY,
    business_id  TEXT NOT NULL,
    dow          INTEGER NOT NULL,
    time_local   TEXT NOT NULL,
    content_type TEXT NOT NULL DEFAULT 'any',
    scope        TEXT NOT NULL DEFAULT 'all',
    position     INTEGER NOT NULL DEFAULT 0,
    updated_by   TEXT,
    updated_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_sched_rhythm_slot_business ON sched_rhythm_slot (business_id, dow, time_local);

-- Small settings of the scheduler, one row per business and key. Today: key 'focus', value 'instagram'
-- (both Instagram accounts, the default) or the id of one Instagram or Facebook account.
CREATE TABLE IF NOT EXISTS sched_setting (
    business_id TEXT NOT NULL,
    key         TEXT NOT NULL,
    value       TEXT NOT NULL,
    updated_by  TEXT,
    updated_at  TEXT,
    PRIMARY KEY (business_id, key)
);
