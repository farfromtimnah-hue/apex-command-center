-- Apex Post Scheduler: YouTube posting (2026-12-30). ADDITIVE ONLY: one new table and its index.
-- Nothing existing is read, changed or removed, and every statement can be run again safely
-- (CREATE TABLE IF NOT EXISTS: there is no ALTER, so no column check script is needed).
--
-- NOT applied by any build. Apply only after Nicole says yes:
--   CLOUDFLARE_ACCOUNT_ID=b52dcd8983e33e42355f98649193e20c npx wrangler d1 execute apex-command-center --remote --file migrations/social_youtube_posting.sql
-- Do not run wrangler login. Run migrations/social_scheduler.sql first (it makes sched_item).
--
-- A YouTube video is an ordinary sched_item row (format 'yt_short', connection_id = the YouTube channel, caption = the
-- description, media_ids = the one video file). The same approve, schedule, hold, retry and log rules apply to it.
-- These columns of sched_item already hold what a posted video needs, so no column is added there:
--   platform_post_id  the YouTube video id (kept after a success)
--   post_url          the watch address https://www.youtube.com/watch?v=<id> (kept after a success)
-- What sched_item has no place for lives here, one row per YouTube item:
--   title        the YouTube title (up to 100 characters; the Worker checks it)
--   privacy      who can see the video: unlisted (the default, safe for a first test), private or public
--   synthetic    1 when the video has AI generated people or scenes (sent to YouTube as containsSyntheticMedia)
--   put_started  the "sending" mark: set to 1 BEFORE the video bytes leave. While it is 1 the Worker never uploads
--                again by itself; only a person who checked the channel clears it (Retry now with confirmation).
--   attempt_id, attempt_at  which try wrote the mark, and when (used to look for the video if the answer is lost).
-- No token, upload address or Google answer is stored anywhere.
CREATE TABLE IF NOT EXISTS sched_youtube_post (
    item_id      TEXT PRIMARY KEY,
    business_id  TEXT NOT NULL,
    title        TEXT NOT NULL,
    privacy      TEXT NOT NULL DEFAULT 'unlisted',
    synthetic    INTEGER NOT NULL DEFAULT 0,
    put_started  INTEGER NOT NULL DEFAULT 0,
    attempt_id   TEXT,
    attempt_at   TEXT,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sched_youtube_post_business ON sched_youtube_post (business_id);
